'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { makeRunner, makeTempDir, removeDir, createApp, dataPaths } = require('./helpers');
const { SecureStore } = require('../utils/secureStore');

const { test, run } = makeRunner('Official account authentication');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function httpRequest(url, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const headers = Object.assign({}, options.headers || {});
    let body = null;
    if (options.json !== undefined) {
      body = Buffer.from(JSON.stringify(options.json));
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = body.length;
    } else if (options.rawBody !== undefined) {
      body = Buffer.from(options.rawBody);
      headers['Content-Length'] = body.length;
    }
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: options.method || 'GET', headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload
  };
}

function writeAuthConfig(tmp, port) {
  const file = path.join(tmp, 'auth-config.json');
  fs.writeFileSync(file, JSON.stringify({
    facebook: {
      appId: '123456789012345',
      appSecret: 'test-secret-0123456789abcdef',
      redirectUri: 'http://127.0.0.1:' + port + '/auth/facebook/callback',
      graphVersion: 'v23.0'
    }
  }, null, 2));
  return file;
}

test('unconfigured official sign-in reports honestly, validates input, and the HTTP route returns AUTH_NOT_CONFIGURED', async () => {
  const tmp = makeTempDir('hj-auth-unconf-');
  let app = null;
  let server = null;
  try {
    let opened = 0;
    app = createApp(tmp, {
      autoBackupOnStart: false,
      projectRoot: tmp,
      authEnv: {},
      openExternal: () => { opened += 1; return Promise.resolve(); }
    });
    const st = await app.operations.invoke('auth.status', {});
    assert.equal(st.provider, 'facebook');
    assert.equal(st.configured, false);
    assert.deepEqual(st.scopes, ['public_profile']);
    assert.ok(st.missing.includes('appId'));
    assert.ok(st.missing.includes('appSecret'));
    assert.equal(Object.prototype.hasOwnProperty.call(st, 'appSecret'), false);
    assert.equal('appSecret' in st, false);

    await assert.rejects(app.auth.start({ accountId: 'ACC-1001', accountName: 'My Account' }), err => {
      assert.equal(err.code, 'AUTH_NOT_CONFIGURED');
      assert.equal(err.statusCode, 503);
      assert.match(err.message, /not configured/i);
      return true;
    });
    assert.equal(opened, 0, 'browser must not be opened when sign-in is not configured');
    await assert.rejects(app.auth.start({ accountId: 'bad id!' }), err => err.code === 'VALIDATION_ERROR');
    await assert.rejects(app.auth.start({ accountId: 'ACC-1001', username: 'a=b' }), err => err.code === 'VALIDATION_ERROR');

    // Invalid configuration file: reported as not configured with specific missing fields and issues.
    fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({
      facebook: { appId: 'abc', appSecret: 'short', redirectUri: 'https://example.com/cb', graphVersion: '20' }
    }));
    const bad = app.auth.status();
    assert.equal(bad.configured, false);
    for (const key of ['appId', 'appSecret', 'redirectUri', 'graphVersion']) assert.ok(bad.missing.includes(key), 'missing should include ' + key);
    assert.ok(bad.issues.some(i => /Redirect URI/.test(i)));

    // HTTP routes mirror the operations layer.
    const { createHttpServer } = require('../backend/server');
    const { logsDir } = dataPaths(tmp);
    fs.mkdirSync(logsDir, { recursive: true });
    server = createHttpServer(app, { projectRoot: tmp });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const statusRes = await httpRequest(base + '/api/auth/status');
    assert.equal(statusRes.status, 200);
    const statusJson = JSON.parse(statusRes.body);
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.configured, false);
    assert.equal(statusJson.appSecret, undefined);
    const startRes = await httpRequest(base + '/api/auth/start', { method: 'POST', json: { accountId: 'ACC-1001' } });
    assert.equal(startRes.status, 503);
    const startJson = JSON.parse(startRes.body);
    assert.equal(startJson.ok, false);
    assert.equal(startJson.code, 'AUTH_NOT_CONFIGURED');
    const noContentType = await httpRequest(base + '/api/auth/start', { method: 'POST', rawBody: '{}' });
    assert.equal(noContentType.status, 415);
    const pollBad = await httpRequest(base + '/api/auth/poll', { method: 'POST', json: { sessionId: 'not-a-session' } });
    assert.equal(pollBad.status, 400);
    assert.equal(JSON.parse(pollBad.body).code, 'VALIDATION_ERROR');

    // auth.* channels are on the fixed allow-list.
    for (const ch of ['auth.status', 'auth.start', 'auth.poll', 'auth.cancel', 'auth.disconnect']) {
      assert.equal(app.operations.hasChannel(ch), true, ch + ' should be allowed');
    }
    try { server.closeAllConnections(); } catch (e) {}
    await new Promise(resolve => server.close(resolve));
    server = null;
  } finally {
    if (server) { try { server.closeAllConnections(); } catch (e) {} try { server.close(); } catch (e) {} }
    if (app) { try { await app.auth.close(); } catch (e) {} app.close(); }
    removeDir(tmp);
  }
});

test('official OAuth flow: browser opener, state check, server-side code exchange, encrypted token vault, poll and disconnect', async () => {
  const tmp = makeTempDir('hj-auth-flow-');
  let app = null;
  try {
    const port = await freePort();
    const configFile = writeAuthConfig(tmp, port);
    const opened = [];
    const calls = [];
    const fetchImpl = async (url, opts = {}) => {
      const target = String(url);
      const body = String(opts.body || '');
      calls.push({ url: target, method: opts.method || 'GET', headers: opts.headers || {}, body });
      if (target.includes('/oauth/access_token')) {
        if (body.includes('grant_type=fb_exchange_token')) {
          return jsonResponse(200, { access_token: 'LONG_LIVED_TOKEN_SECRET_123', token_type: 'bearer', expires_in: 5184000 });
        }
        return jsonResponse(200, { access_token: 'SHORT_LIVED_TOKEN_SECRET_456', token_type: 'bearer', expires_in: 3600 });
      }
      if (target.includes('/me?')) return jsonResponse(200, { id: '9988776655', name: 'Test User' });
      return jsonResponse(404, { error: { message: 'unexpected request' } });
    };
    app = createApp(tmp, {
      autoBackupOnStart: false,
      projectRoot: tmp,
      authEnv: {},
      authConfigFile: configFile,
      openExternal: url => { opened.push(url); return Promise.resolve(); },
      fetchImpl
    });

    const st = await app.operations.invoke('auth.status', {});
    assert.equal(st.configured, true);
    assert.equal(st.redirectUri, 'http://127.0.0.1:' + port + '/auth/facebook/callback');
    assert.equal(st.graphVersion, 'v23.0');
    assert.equal(st.configSource, 'auth-config.json');
    assert.equal(st.appSecret, undefined);
    assert.ok(!JSON.stringify(st).includes('test-secret-0123456789abcdef'));

    const started = await app.operations.invoke('auth.start', { accountId: 'ACC-1001', accountName: 'My Account', username: 'my.user' });
    assert.match(started.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(started.opened, true);
    assert.equal(opened.length, 1);
    assert.equal(opened[0], started.authUrl);
    assert.ok(!started.authUrl.includes('test-secret-0123456789abcdef'), 'app secret must never be part of the browser URL');
    const authUrl = new URL(started.authUrl);
    assert.equal(authUrl.origin + authUrl.pathname, 'https://www.facebook.com/v23.0/dialog/oauth');
    assert.equal(authUrl.searchParams.get('client_id'), '123456789012345');
    assert.equal(authUrl.searchParams.get('redirect_uri'), 'http://127.0.0.1:' + port + '/auth/facebook/callback');
    assert.equal(authUrl.searchParams.get('response_type'), 'code');
    assert.equal(authUrl.searchParams.get('scope'), 'public_profile');
    const state = authUrl.searchParams.get('state');
    assert.match(state, /^[0-9a-f]{48}$/);

    const pending = await app.operations.invoke('auth.poll', { sessionId: started.sessionId });
    assert.equal(pending.session.status, 'pending');
    assert.equal(calls.length, 0, 'no provider call before the callback');

    // Wrong state is rejected and leaves the session pending.
    const wrongState = await httpRequest('http://127.0.0.1:' + port + '/auth/facebook/callback?code=EVIL&state=deadbeef');
    assert.equal(wrongState.status, 400);
    assert.match(wrongState.body, /invalid or expired/i);
    assert.equal((await app.operations.invoke('auth.poll', { sessionId: started.sessionId })).session.status, 'pending');
    assert.equal(calls.length, 0);

    // Correct state + code completes the server-side exchange.
    const callback = await httpRequest('http://127.0.0.1:' + port + '/auth/facebook/callback?code=AUTH_CODE_XYZ&state=' + state);
    assert.equal(callback.status, 200);
    assert.match(callback.body, /Account connected/);
    assert.ok(!callback.body.includes('LONG_LIVED_TOKEN_SECRET_123'));
    assert.ok(!callback.body.includes('SHORT_LIVED_TOKEN_SECRET_456'));

    assert.equal(calls.length, 3, 'expected token exchange, long-lived exchange and profile request');
    assert.ok(calls[0].url.startsWith('https://graph.facebook.com/v23.0/oauth/access_token'));
    assert.ok(!calls[0].url.includes('client_secret') && !calls[0].url.includes('test-secret'), 'client secret must not be placed in the URL');
    const firstBody = new URLSearchParams(calls[0].body);
    assert.equal(firstBody.get('client_id'), '123456789012345');
    assert.equal(firstBody.get('client_secret'), 'test-secret-0123456789abcdef');
    assert.equal(firstBody.get('code'), 'AUTH_CODE_XYZ');
    assert.equal(firstBody.get('redirect_uri'), 'http://127.0.0.1:' + port + '/auth/facebook/callback');
    assert.equal(new URLSearchParams(calls[1].body).get('grant_type'), 'fb_exchange_token');
    assert.ok(calls[2].url.includes('/me?fields=') && calls[2].url.includes('appsecret_proof='));
    assert.equal(calls[2].headers.Authorization, 'Bearer LONG_LIVED_TOKEN_SECRET_123');
    assert.ok(!calls[2].url.includes('LONG_LIVED_TOKEN_SECRET_123'), 'access token must not be placed in a URL');

    const done = await app.operations.invoke('auth.poll', { sessionId: started.sessionId });
    assert.equal(done.session.status, 'completed');
    assert.equal(done.session.accountId, 'ACC-1001');
    assert.equal(done.session.profile.name, 'Test User');
    assert.equal(done.session.profile.providerUserId, '9988776655');
    assert.ok(done.session.tokenExpiresAt);
    const doneJson = JSON.stringify(done);
    assert.ok(!doneJson.includes('TOKEN_SECRET'), 'poll response must never contain tokens');

    const afterStatus = await app.operations.invoke('auth.status', {});
    assert.equal(afterStatus.accounts.length, 1);
    assert.equal(afterStatus.accounts[0].accountId, 'ACC-1001');
    assert.equal(afterStatus.accounts[0].status, 'Authenticated');
    assert.equal(afterStatus.accounts[0].name, 'Test User');
    assert.equal(afterStatus.accounts[0].username, 'my.user');
    assert.equal(afterStatus.accounts[0].accessToken, undefined);
    assert.ok(!JSON.stringify(afterStatus).includes('TOKEN_SECRET'));

    // Token at rest is AES-256-GCM encrypted: ciphertext on disk contains no plaintext token.
    const vaultDir = path.join(dataPaths(tmp).dataDir, 'auth', 'vault');
    const keyFile = path.join(vaultDir, '.vault-key');
    assert.equal(fs.statSync(keyFile).size, 32);
    const vaultFiles = fs.readdirSync(vaultDir).filter(n => n !== '.vault-key');
    assert.equal(vaultFiles.length, 1);
    const storedRaw = fs.readFileSync(path.join(vaultDir, vaultFiles[0]), 'utf8');
    const storedBlob = JSON.parse(storedRaw);
    assert.equal(storedBlob.alg, 'aes-256-gcm');
    assert.ok(!storedRaw.includes('LONG_LIVED_TOKEN_SECRET_123'));
    assert.ok(!storedRaw.includes('test-secret-0123456789abcdef'));
    const decrypted = app.auth.vault.readRecord(app.auth._tokenFileName('ACC-1001'));
    assert.equal(decrypted.accessToken, 'LONG_LIVED_TOKEN_SECRET_123');
    assert.equal(decrypted.provider, 'facebook');

    // Activity logs and error reports never contain the token or app secret.
    const acts = await app.operations.invoke('reports.activity', { category: 'auth', limit: 50 });
    const actions = acts.items.map(i => i.action);
    assert.ok(actions.includes('official_login_started'));
    assert.ok(actions.includes('official_login_completed'));
    const allReports = await app.operations.invoke('reports.errors', { limit: 50 });
    const combinedLogs = JSON.stringify(acts) + JSON.stringify(allReports);
    assert.ok(!combinedLogs.includes('LONG_LIVED_TOKEN_SECRET_123'));
    assert.ok(!combinedLogs.includes('SHORT_LIVED_TOKEN_SECRET_456'));
    assert.ok(!combinedLogs.includes('test-secret-0123456789abcdef'));

    // Disconnect removes the encrypted token and the account metadata.
    const disc = await app.operations.invoke('auth.disconnect', { accountId: 'ACC-1001' });
    assert.equal(disc.disconnected, true);
    assert.equal(app.auth.vault.readRecord(app.auth._tokenFileName('ACC-1001')), null);
    assert.equal((await app.operations.invoke('auth.status', {})).accounts.length, 0);
    const disc2 = await app.operations.invoke('auth.disconnect', { accountId: 'ACC-1001' });
    assert.equal(disc2.disconnected, false);
    const acts2 = await app.operations.invoke('reports.activity', { category: 'auth', limit: 50 });
    assert.ok(acts2.items.some(i => i.action === 'official_login_disconnected'));

    // Expired/unknown session ids fail honestly.
    await assert.rejects(app.operations.invoke('auth.poll', { sessionId: '11111111-1111-1111-1111-111111111111' }), err => {
      assert.equal(err.code, 'AUTH_SESSION_NOT_FOUND');
      assert.equal(err.statusCode, 404);
      return true;
    });
  } finally {
    if (app) { try { await app.auth.close(); } catch (e) {} app.close(); }
    removeDir(tmp);
  }
});

test('denied sign-in, cancellation, provider error redaction and callback port conflicts are handled safely', async () => {
  const tmp = makeTempDir('hj-auth-edge-');
  let app = null;
  let blocker = null;
  try {
    const port = await freePort();
    const configFile = writeAuthConfig(tmp, port);
    let fetchMode = 'error';
    const fetchImpl = async () => {
      if (fetchMode === 'leak') {
        return jsonResponse(400, { error: { message: 'Error validating access token=LEAK_SECRET_VALUE code=SHOULD_HIDE client_secret=ALSO_HIDDEN' } });
      }
      return jsonResponse(400, { error: { message: 'Rejected.' } });
    };
    app = createApp(tmp, {
      autoBackupOnStart: false,
      projectRoot: tmp,
      authEnv: {},
      authConfigFile: configFile,
      openExternal: () => Promise.resolve(),
      fetchImpl
    });

    // 1. User denies access at the provider.
    const s1 = await app.auth.start({ accountId: 'ACC-2001', accountName: 'Deny Case', username: 'deny.case' });
    const st1 = new URL(s1.authUrl).searchParams.get('state');
    const denied = await httpRequest('http://127.0.0.1:' + port + '/auth/facebook/callback?error=access_denied&state=' + st1);
    assert.equal(denied.status, 200);
    assert.match(denied.body, /not completed/i);
    const p1 = await app.auth.poll({ sessionId: s1.sessionId });
    assert.equal(p1.session.status, 'failed');
    assert.match(p1.session.error, /cancelled or denied/i);
    assert.equal((await app.auth.status()).accounts.length, 0);

    // 2. Cancelling from the app invalidates the state.
    const s2 = await app.auth.start({ accountId: 'ACC-2001' });
    const st2 = new URL(s2.authUrl).searchParams.get('state');
    const cancelled = await app.auth.cancel({ sessionId: s2.sessionId });
    assert.equal(cancelled.session.status, 'cancelled');
    let late = null;
    try {
      late = await httpRequest('http://127.0.0.1:' + port + '/auth/facebook/callback?code=LATE&state=' + st2);
    } catch (err) {
      late = null; // listener already closed after cancellation — late callback cannot connect
    }
    assert.ok(late === null || late.status === 400, 'late callback after cancellation must be refused');
    assert.equal((await app.auth.poll({ sessionId: s2.sessionId })).session.status, 'cancelled');

    // 3. Provider errors are redacted before reaching the renderer, activity log or session state.
    fetchMode = 'leak';
    const s3 = await app.auth.start({ accountId: 'ACC-2002', username: 'leak.case' });
    const st3 = new URL(s3.authUrl).searchParams.get('state');
    const failedPage = await httpRequest('http://127.0.0.1:' + port + '/auth/facebook/callback?code=BAD_CODE&state=' + st3);
    assert.equal(failedPage.status, 200);
    assert.match(failedPage.body, /Sign-in failed/);
    assert.ok(!failedPage.body.includes('LEAK_SECRET_VALUE'));
    const p3 = await app.auth.poll({ sessionId: s3.sessionId });
    assert.equal(p3.session.status, 'failed');
    assert.ok(!p3.session.error.includes('LEAK_SECRET_VALUE'));
    assert.ok(!p3.session.error.includes('SHOULD_HIDE'));
    assert.ok(!p3.session.error.includes('ALSO_HIDDEN'));
    const authActs = await app.operations.invoke('reports.activity', { category: 'auth', limit: 50 });
    assert.ok(!JSON.stringify(authActs).includes('LEAK_SECRET_VALUE'));
    assert.equal((await app.auth.status()).accounts.length, 0);

    // 4. A busy callback port is reported as AUTH_PORT_BUSY without opening a browser.
    await app.auth.close();
    app.close();
    app = null;

    blocker = http.createServer();
    await new Promise((resolve, reject) => { blocker.once('error', reject); blocker.listen(port, '127.0.0.1', resolve); });
    let opened = 0;
    app = createApp(tmp, {
      autoBackupOnStart: false,
      projectRoot: tmp,
      authEnv: {},
      authConfigFile: configFile,
      openExternal: () => { opened += 1; return Promise.resolve(); },
      fetchImpl
    });
    await assert.rejects(app.auth.start({ accountId: 'ACC-3001' }), err => {
      assert.equal(err.code, 'AUTH_PORT_BUSY');
      assert.equal(err.statusCode, 409);
      return true;
    });
    assert.equal(opened, 0);
  } finally {
    if (blocker) { try { blocker.close(); } catch (e) {} }
    if (app) { try { await app.auth.close(); } catch (e) {} app.close(); }
    removeDir(tmp);
  }
});

test('encrypted vault round-trips values, rejects tampered ciphertext and unsafe record names', async () => {
  const tmp = makeTempDir('hj-vault-');
  try {
    const store = new SecureStore({ dir: path.join(tmp, 'vault') });
    const value = { accessToken: 'vault-secret-token', nested: { ok: true } };
    store.writeRecord('sample.json', value);
    assert.deepEqual(store.readRecord('sample.json'), value);
    const file = path.join(tmp, 'vault', 'sample.json');
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes('vault-secret-token'));
    const blob = JSON.parse(raw);
    const bytes = Buffer.from(blob.data, 'base64');
    bytes[0] = bytes[0] ^ 0xff;
    blob.data = bytes.toString('base64');
    fs.writeFileSync(file, JSON.stringify(blob));
    assert.throws(() => store.readRecord('sample.json'));
    assert.equal(store.readRecord('missing.json'), null);
    assert.equal(store.deleteRecord('sample.json'), true);
    assert.equal(store.deleteRecord('sample.json'), false);
    assert.throws(() => store.writeRecord('../escape.json', { a: 1 }));
    assert.throws(() => store.readRecord('..\\escape.json'));
  } finally {
    removeDir(tmp);
  }
});

run();
