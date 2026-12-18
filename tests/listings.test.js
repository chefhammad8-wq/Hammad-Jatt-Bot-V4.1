'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { makeRunner, makeTempDir, removeDir, createApp, dataPaths } = require('./helpers');
const { AiListingService, extractJsonObject, LOCAL_MODE, AI_MODE, AI_PROVIDER, DEFAULT_MODEL } = require('../services/aiListingService');
const { MARKETPLACE_CREATE_URL, LISTING_MAX_BATCH, sanitizeImages, sanitizePrice, countItems } = require('../services/listingEngineService');

const { test, run } = makeRunner('AI Listing Engine');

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
      headers['Content-Type'] = headers['Content-Type'] || 'text/plain';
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

function startJsonServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        let body = '';
        try { body = Buffer.concat(chunks).toString('utf8'); } catch (e) { body = ''; }
        let json = null;
        try { json = JSON.parse(body || '{}'); } catch (e) { json = null; }
        handler(req, res, json, body);
      });
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function closeServer(server) {
  return new Promise(resolve => {
    if (!server) return resolve();
    try { server.closeAllConnections(); } catch (e) {}
    try { server.close(() => resolve()); } catch (e) { resolve(); }
  });
}

function jsonResponse(status, payload) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

async function waitBatch(app, batchId, timeout = 6000) {
  const started = Date.now();
  for (;;) {
    const data = await app.operations.invoke('listings.batch', { batchId });
    if (data.batch.status !== 'running' && data.batch.status !== 'queued') return data;
    if (Date.now() - started > timeout) throw new Error('Listing batch did not finish in time: ' + data.batch.status);
    await new Promise(r => setTimeout(r, 20));
  }
}

function seedOfficialAccount(app, id, name, token, extra = {}) {
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString();
  app.auth.vault.writeRecord(app.auth._tokenFileName(id), {
    provider: 'facebook', accountId: id, accessToken: token, tokenType: 'bearer', expiresAt, connectedAt: now
  });
  const map = {};
  map[id] = {
    accountId: id, provider: 'facebook', providerUserId: extra.providerUserId || 'fb_' + id, name,
    username: extra.username || '', status: 'Authenticated', connectedAt: now, lastCheckedAt: now, tokenExpiresAt: expiresAt
  };
  app.auth._saveAccountsMap(map);
}

test('AI listing service reports honest status, builds local templates and calls an OpenAI-compatible provider', async () => {
  const tmp = makeTempDir('hj-ai-');
  try {
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const calls = [];
    let reply = () => jsonResponse(200, { model: 'test-model-2026', choices: [{ message: { content: '```json\n{"title":"AI Chair","description":"Comfortable wooden chair.","category":"Furniture","tags":["#chair","#wood"]}\n```' } }] });
    const fetchImpl = async (url, opts = {}) => { calls.push({ url: String(url), opts }); return reply(url, opts); };
    const ai = new AiListingService({ dataDir, env: {}, fetchImpl });

    const un = ai.status();
    assert.equal(un.configured, false);
    assert.equal(un.provider, AI_PROVIDER);
    assert.equal(un.model, DEFAULT_MODEL);
    assert.equal(un.keyConfigured, false);
    assert.equal(un.localFallback, true);
    assert.match(un.setupFile, /auth\/ai\.json/);
    assert.equal(JSON.stringify(un).includes('apiKey'), false);

    await assert.rejects(ai.generate({}), err => err.code === 'VALIDATION_ERROR');
    await assert.rejects(ai.generate({ title: 'Chair' }), err => { assert.equal(err.code, 'AI_NOT_CONFIGURED'); assert.equal(err.statusCode, 409); assert.match(err.message, /auth\/ai\.json/); return true; });
    assert.equal(calls.length, 0);

    const local = ai.localListing({ title: 'Wooden Chair', description: 'Solid wood.', price: '25', category: 'Furniture', condition: 'New', location: 'Lahore', tags: '' });
    assert.equal(local.ai, false);
    assert.equal(local.mode, LOCAL_MODE);
    assert.equal(local.provider, 'local-rules');
    assert.equal(local.title, 'Wooden Chair');
    assert.match(local.description, /Wooden Chair — new condition — in Lahore\. Solid wood\./);
    assert.match(local.description, /Category: Furniture\. Price: 25\./);
    assert.equal(local.tags, '#Furniture #New');
    const bare = ai.localListing({ title: '  ' + 'x'.repeat(120) });
    assert.equal(bare.category, 'Other');
    assert.ok(bare.title.length <= 80 && bare.title.endsWith('...'));
    assert.equal(bare.ai, false);

    // Configuration from auth/ai.json inside the data folder.
    fs.mkdirSync(path.join(dataDir, 'auth'), { recursive: true });
    const configFile = path.join(dataDir, 'auth', 'ai.json');
    fs.writeFileSync(configFile, JSON.stringify({ endpoint: 'http://127.0.0.1:9/v1/chat/completions', apiKey: 'sk-test-secret', model: 'test-model' }));
    const configured = ai.status();
    assert.equal(configured.configured, true);
    assert.equal(configured.keyConfigured, true);
    assert.equal(configured.model, 'test-model');
    assert.equal(configured.endpoint, 'http://127.0.0.1:9/v1/chat/completions');
    assert.match(configured.configSource, /auth\/ai\.json/);
    assert.equal(JSON.stringify(configured).includes('sk-test-secret'), false, 'API key must never be returned by status');

    const gen = await ai.generate({ title: 'Chair', description: 'Old desc', price: '25', category: '', condition: 'New', location: 'Lahore', tags: '' });
    assert.equal(gen.ai, true);
    assert.equal(gen.mode, AI_MODE);
    assert.equal(gen.provider, AI_PROVIDER);
    assert.equal(gen.model, 'test-model-2026');
    assert.equal(gen.title, 'AI Chair');
    assert.equal(gen.description, 'Comfortable wooden chair.');
    assert.equal(gen.category, 'Furniture');
    assert.equal(gen.tags, '#chair, #wood');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://127.0.0.1:9/v1/chat/completions');
    assert.equal(calls[0].opts.method, 'POST');
    assert.equal(calls[0].opts.headers['Authorization'], 'Bearer sk-test-secret');
    const sent = JSON.parse(calls[0].opts.body);
    assert.equal(sent.model, 'test-model');
    assert.equal(sent.temperature, 0.4);
    assert.equal(sent.messages[0].role, 'system');
    assert.match(sent.messages[0].content, /Return JSON only/);
    assert.equal(sent.messages[1].role, 'user');
    assert.equal(JSON.parse(sent.messages[1].content).title, 'Chair');

    // Provider errors are surfaced honestly and never treated as success.
    reply = () => jsonResponse(401, { error: { message: 'Incorrect API key provided: sk-****' } });
    await assert.rejects(ai.generate({ title: 'Chair' }), err => { assert.equal(err.code, 'AI_GENERATION_FAILED'); assert.equal(err.statusCode, 502); assert.match(err.message, /HTTP 401/); return true; });
    reply = () => jsonResponse(200, { model: 'test-model', choices: [{ message: { content: 'this is not json' } }] });
    await assert.rejects(ai.generate({ title: 'Chair' }), err => { assert.equal(err.code, 'AI_INVALID_RESPONSE'); assert.equal(err.statusCode, 502); return true; });
    reply = () => { throw new Error('connect ECONNREFUSED 127.0.0.1:9'); };
    await assert.rejects(ai.generate({ title: 'Chair' }), err => { assert.equal(err.code, 'AI_UNREACHABLE'); assert.equal(err.statusCode, 502); assert.match(err.message, /could not be reached/); return true; });

    // Environment variables override and work without an API key (no Authorization header).
    const envCalls = [];
    const envAi = new AiListingService({
      dataDir: path.join(tmp, 'data-env'), env: { HJBOT_AI_URL: 'http://127.0.0.1:9/v1/chat/completions', HJBOT_AI_MODEL: 'env-model' },
      fetchImpl: async (url, opts) => { envCalls.push({ url, opts }); return jsonResponse(200, { choices: [{ message: { content: '{"title":"Env Title","description":"Env description."}' } }] }); }
    });
    const envSt = envAi.status();
    assert.equal(envSt.configured, true);
    assert.equal(envSt.keyConfigured, false);
    assert.equal(envSt.model, 'env-model');
    assert.equal(envSt.configSource, 'environment variables');
    const envGen = await envAi.generate({ title: 'Lamp', category: 'Household', tags: 'lamp, light' });
    assert.equal(envGen.title, 'Env Title');
    assert.equal(envGen.category, 'Household');
    assert.equal(envGen.tags, 'lamp, light');
    assert.equal(envCalls[0].opts.headers['Authorization'], undefined);

    assert.equal(extractJsonObject('no json here'), null);
    assert.deepEqual(extractJsonObject('prefix {"a":1} suffix'), { a: 1 });
  } finally {
    removeDir(tmp);
  }
});

test('listing queue helpers validate prices, images and status counts', async () => {
  assert.equal(sanitizePrice(''), '');
  assert.equal(sanitizePrice('$25.50'), '25.50');
  assert.equal(sanitizePrice('1,200'), '1200');
  for (const bad of ['abc', '-5', '12.345', '25 USD']) {
    assert.throws(() => sanitizePrice(bad), err => err.code === 'VALIDATION_ERROR' && err.details && err.details.field === 'price');
  }
  assert.deepEqual(sanitizeImages('https://example.com/a.jpg\nhttps://example.com/b.png'), ['https://example.com/a.jpg', 'https://example.com/b.png']);
  assert.deepEqual(sanitizeImages(['data:image/png;base64,iVBORw0KGgo=']), ['data:image/png;base64,iVBORw0KGgo=']);
  assert.throws(() => sanitizeImages(['javascript:alert(1)']), err => err.code === 'VALIDATION_ERROR' && err.details.field === 'images');
  assert.throws(() => sanitizeImages(Array.from({ length: 11 }, (_, i) => 'https://example.com/' + i + '.jpg')), err => /at most 10 images/.test(err.message));
  const c = countItems([
    { status: 'published' }, { status: 'published_manually' }, { status: 'manual_required' },
    { status: 'failed' }, { status: 'cancelled' }, { status: 'queued' }, { status: 'processing' }
  ]);
  assert.equal(c.total, 7);
  assert.equal(c.published, 1);
  assert.equal(c.publishedManually, 1);
  assert.equal(c.manualRequired, 1);
  assert.equal(c.failed, 1);
  assert.equal(c.cancelled, 1);
  assert.equal(c.queued, 1);
  assert.equal(c.processing, 1);
  assert.equal(c.processed, 5);
  assert.equal(c.pending, 2);
  assert.equal(c.percent, 71);
  assert.equal(countItems([]).percent, 0);
});

test('listing engine persists a real queue, prepares drafts honestly and uses manual publishing when no integration exists', async () => {
  const tmp = makeTempDir('hj-listings-manual-');
  let app = null;
  try {
    const opened = [];
    app = createApp(tmp, {
      autoBackupOnStart: false, authEnv: {}, publishingEnv: {}, aiEnv: {},
      openExternal: url => { opened.push(url); return Promise.resolve(); }
    });
    const ops = app.operations;

    const aiStatus = await ops.invoke('ai.status', {});
    assert.equal(aiStatus.configured, false);
    const pubStatus = await ops.invoke('publishing.status', {});
    assert.equal(pubStatus.configured, false);

    await assert.rejects(ops.invoke('listings.enqueue', { task: 'Bogus task', items: [{ title: 'x' }] }), err => err.code === 'VALIDATION_ERROR');
    await assert.rejects(ops.invoke('listings.enqueue', { task: 'Prepare Listing Drafts', items: [] }), err => err.code === 'VALIDATION_ERROR');
    await assert.rejects(ops.invoke('listings.enqueue', { task: 'Prepare Listing Drafts', items: 'nope' }), err => err.code === 'VALIDATION_ERROR');
    await assert.rejects(ops.invoke('listings.enqueue', { task: 'Prepare Listing Drafts', items: [{ description: 'no title' }] }), err => { assert.equal(err.code, 'VALIDATION_ERROR'); assert.match(err.message, /Listing #1 needs a title/); return true; });
    await assert.rejects(ops.invoke('listings.enqueue', { task: 'Prepare Listing Drafts', items: [{ title: 'A', price: 'abc' }] }), err => { assert.equal(err.code, 'VALIDATION_ERROR'); assert.match(err.message, /Listing #1: Price must be a number/); return true; });
    await assert.rejects(ops.invoke('listings.enqueue', { task: 'Prepare Listing Drafts', items: [{ title: 'A', images: ['javascript:alert(1)'] }] }), err => { assert.equal(err.code, 'VALIDATION_ERROR'); assert.match(err.message, /Listing #1: Each image must be an http\(s\) URL/); return true; });
    const emptyQueue = await ops.invoke('listings.queue', {});
    assert.equal(emptyQueue.total, 0);
    assert.equal(emptyQueue.items.length, 0);
    assert.equal(emptyQueue.maxBatch, LISTING_MAX_BATCH);
    assert.ok(emptyQueue.categories.includes('Furniture'));

    const enq = await ops.invoke('listings.enqueue', {
      task: 'Ultra Listing 100 Max',
      items: [
        { title: 'Wooden Chair', description: 'Solid wood chair.', price: '$25.50', category: 'Furniture', condition: 'New', location: 'Lahore', tags: 'chair, wood', images: ['https://example.com/chair.jpg'], sourceTitle: 'ignored' },
        { title: 'Steel Kettle', price: '15', category: 'Household', condition: 'New', location: 'Karachi' }
      ]
    });
    assert.equal(enq.batch.status, 'queued');
    assert.equal(enq.batch.task, 'Ultra Listing 100 Max');
    assert.equal(enq.batch.total, 2);
    assert.equal(enq.skipped, 0);
    assert.equal(enq.items.length, 2);
    assert.equal(enq.items[0].status, 'queued');
    assert.equal(enq.items[0].price, '25.50');
    assert.deepEqual(enq.items[0].images, ['https://example.com/chair.jpg']);
    assert.equal(enq.items[0].aiMode, '');
    const batchId = enq.batch.id;
    const itemA = enq.items[0].id;
    const itemB = enq.items[1].id;

    const queued = await ops.invoke('listings.queue', {});
    assert.equal(queued.total, 2);
    assert.equal(queued.summary.queued, 2);
    assert.equal(queued.summary.published, 0);
    assert.equal(queued.summary.manualRequired, 0);

    // Start with no publishing integration configured: drafts are prepared and queued for manual publishing. Nothing is published.
    const started = await ops.invoke('listings.start', { batchId });
    assert.equal(started.started, true);
    const done = await waitBatch(app, batchId);
    assert.equal(done.batch.status, 'manual_required');
    assert.equal(done.batch.published, 0);
    assert.equal(done.batch.failed, 0);
    assert.equal(done.batch.manualRequired, 2);
    assert.equal(done.batch.publishedManually, 0);
    assert.match(done.batch.message, /Authorized Facebook Marketplace publishing API is not available on this PC, so nothing was published automatically\./);
    assert.match(done.batch.message, /2 prepared listing draft\(s\) are ready for Manual Publish\./);
    assert.equal(done.progress.percent, 100);
    for (const it of done.items) {
      assert.equal(it.status, 'manual_required');
      assert.equal(it.aiMode, 'local-template');
      assert.equal(it.aiProvider, 'local-rules');
      assert.ok(it.description.length > 0, 'local template description must be present');
      assert.equal(it.remoteId, null);
    }
    assert.equal(done.items[0].title, 'Wooden Chair');
    assert.match(done.items[0].description, /Wooden Chair — new condition — in Lahore\./);
    assert.equal(done.items[0].category, 'Furniture');
    assert.equal(done.items[0].location, 'Lahore');
    assert.equal(done.items[0].price, '25.50');

    let listingActivity = app.db.getDb().prepare("SELECT action, level, message FROM activity_logs WHERE category='listing' ORDER BY id").all();
    const actions = listingActivity.map(r => r.action);
    for (const action of ['listing_batch_created', 'listing_processing', 'listing_prepared', 'listing_manual_required', 'listing_batch_finished']) {
      assert.ok(actions.includes(action), 'missing listing activity action ' + action + ' in ' + actions.join(', '));
    }
    const warnRow = listingActivity.find(r => r.action === 'listing_manual_required');
    assert.equal(warnRow.level, 'warn');
    assert.match(warnRow.message, /ready for Manual Publish: no authorized Facebook Marketplace publishing integration/);
    assert.ok(!JSON.stringify(listingActivity).includes('Wooden Chair. Published'), 'nothing may be logged as published');

    // Editing drafts: price, category, condition, location, tags, description, images.
    await assert.rejects(ops.invoke('listings.update', { id: itemA, price: 'free' }), err => err.code === 'VALIDATION_ERROR');
    await assert.rejects(ops.invoke('listings.update', { id: itemA, title: '   ' }), err => err.code === 'VALIDATION_ERROR');
    await assert.rejects(ops.invoke('listings.update', { id: itemA, images: ['not a url'] }), err => err.code === 'VALIDATION_ERROR');
    await assert.rejects(ops.invoke('listings.update', { id: itemA }), err => err.code === 'VALIDATION_ERROR');
    const edited = await ops.invoke('listings.update', {
      id: itemB, title: 'Steel Kettle 2L', description: 'Fast boiling kettle.', price: '19.99',
      category: 'Household', condition: 'Used - Good', location: 'Islamabad', tags: 'kettle, kitchen',
      images: ['https://example.com/kettle.jpg', 'data:image/png;base64,iVBORw0KGgo=']
    });
    assert.equal(edited.item.title, 'Steel Kettle 2L');
    assert.equal(edited.item.price, '19.99');
    assert.equal(edited.item.category, 'Household');
    assert.equal(edited.item.condition, 'Used - Good');
    assert.equal(edited.item.location, 'Islamabad');
    assert.equal(edited.item.tags, 'kettle, kitchen');
    assert.equal(edited.item.description, 'Fast boiling kettle.');
    assert.deepEqual(edited.item.images, ['https://example.com/kettle.jpg', 'data:image/png;base64,iVBORw0KGgo=']);
    await assert.rejects(ops.invoke('listings.update', { id: 'lq_missing', title: 'x' }), err => err.statusCode === 404);

    // Manual publishing workflow.
    await assert.rejects(ops.invoke('listings.markPublishedManual', { id: itemA, url: 'https://example.com/listing/1' }), err => { assert.equal(err.code, 'VALIDATION_ERROR'); assert.match(err.message, /facebook\.com/); return true; });
    await assert.rejects(ops.invoke('listings.markPublishedManual', { id: itemA, url: 'http://www.facebook.com/marketplace/item/1' }), err => err.code === 'VALIDATION_ERROR');
    const markedA = await ops.invoke('listings.markPublishedManual', { id: itemA, url: 'https://www.facebook.com/marketplace/item/123456' });
    assert.equal(markedA.item.status, 'published_manually');
    assert.equal(markedA.item.manualUrl, 'https://www.facebook.com/marketplace/item/123456');
    assert.ok(markedA.item.publishedAt);
    assert.equal(markedA.batch.status, 'manual_required');
    assert.equal(markedA.batch.publishedManually, 1);
    await assert.rejects(ops.invoke('listings.markPublishedManual', { id: itemA }), err => err.code === 'INVALID_STATUS');
    const editedLocked = await ops.invoke('listings.update', { id: itemA, title: 'Nope' }).catch(e => e);
    assert.equal(editedLocked.code, 'LISTING_LOCKED');
    const markedB = await ops.invoke('listings.markPublishedManual', { id: itemB });
    assert.equal(markedB.item.status, 'published_manually');
    assert.equal(markedB.item.manualUrl, null);
    assert.equal(markedB.batch.status, 'completed');
    assert.equal(markedB.batch.publishedManually, 2);
    assert.equal(markedB.batch.manualRequired, 0);
    assert.match(markedB.batch.message, /All 2 listing\(s\) marked as published manually\./);

    // Opening the official Marketplace page goes through the system browser opener with a fixed URL.
    const openedRes = await ops.invoke('listings.openMarketplace', {});
    assert.equal(openedRes.opened, true);
    assert.equal(openedRes.url, MARKETPLACE_CREATE_URL);
    assert.deepEqual(opened, [MARKETPLACE_CREATE_URL]);
    const originalOpen = app.listings.openExternal;
    app.listings.openExternal = () => Promise.reject(new Error('no browser'));
    await assert.rejects(ops.invoke('listings.openMarketplace', {}), err => { assert.equal(err.code, 'OPEN_EXTERNAL_FAILED'); assert.equal(err.statusCode, 502); return true; });
    app.listings.openExternal = null;
    await assert.rejects(ops.invoke('listings.openMarketplace', {}), err => { assert.equal(err.code, 'OPEN_EXTERNAL_UNAVAILABLE'); assert.equal(err.statusCode, 409); return true; });
    app.listings.openExternal = originalOpen;

    // Retry with nothing failed -> rejected; delete works; queue summary is real.
    await assert.rejects(ops.invoke('listings.retry', { batchId }), err => { assert.equal(err.code, 'NOTHING_TO_RETRY'); assert.equal(err.statusCode, 409); return true; });
    const deleted = await ops.invoke('listings.delete', { id: itemB });
    assert.equal(deleted.deleted, true);
    let batchAfterDelete = await ops.invoke('listings.batch', { batchId });
    assert.equal(batchAfterDelete.items.length, 1);
    assert.equal(batchAfterDelete.batch.status, 'completed');
    await assert.rejects(ops.invoke('listings.delete', { id: itemB }), err => err.statusCode === 404);
    await assert.rejects(ops.invoke('listings.batch', { batchId: 'lb_missing' }), err => { assert.equal(err.statusCode, 404); assert.equal(err.code, 'NOT_FOUND'); return true; });
    await assert.rejects(ops.invoke('listings.batch', {}), err => err.code === 'VALIDATION_ERROR');

    // Cancel a queued batch before it starts, then retry it.
    const enq2 = await ops.invoke('listings.enqueue', { task: 'Prepare Listing Drafts', items: [{ title: 'Lamp One' }, { title: 'Lamp Two' }] });
    const cancelled = await ops.invoke('listings.cancel', { batchId: enq2.batch.id });
    assert.equal(cancelled.batch.status, 'cancelled');
    assert.equal(cancelled.batch.cancelled, 2);
    assert.match(cancelled.batch.message, /Batch cancelled\. 2 listing\(s\) were not processed\./);
    for (const it of cancelled.items) {
      assert.equal(it.status, 'cancelled');
      assert.equal(it.errorCode, 'BATCH_CANCELLED');
    }
    await assert.rejects(ops.invoke('listings.start', { batchId: enq2.batch.id }), err => { assert.equal(err.code, 'NOTHING_TO_PROCESS'); assert.equal(err.statusCode, 409); return true; });
    const retried = await ops.invoke('listings.retry', { batchId: enq2.batch.id });
    assert.equal(retried.requeued, 2);
    assert.equal(retried.batch.status, 'queued');
    assert.equal(retried.batch.cancelled, 0);
    await ops.invoke('listings.start', { batchId: enq2.batch.id });
    const done2 = await waitBatch(app, enq2.batch.id);
    assert.equal(done2.batch.status, 'manual_required');
    assert.equal(done2.batch.manualRequired, 2);

    // Hard cap: never more than 100 listings per batch.
    const bulk = Array.from({ length: 102 }, (_, i) => ({ title: 'Bulk item ' + (i + 1), price: String(10 + i) }));
    const capped = await ops.invoke('listings.enqueue', { task: 'Ultra Listing 100 Max', items: bulk });
    assert.equal(capped.batch.total, 100);
    assert.equal(capped.items.length, 100);
    assert.equal(capped.skipped, 2);
    assert.match(capped.batch.message, /Queued 100 listing\(s\)/);
    const bulkActivity = app.db.getDb().prepare("SELECT message FROM activity_logs WHERE category='listing' AND action='listing_batch_created' ORDER BY id DESC").get();
    assert.match(bulkActivity.message, /2 over the 100-listing limit ignored/);

    const finalQueue = await ops.invoke('listings.queue', { limit: 500 });
    assert.equal(finalQueue.summary.total, 103);
    assert.equal(finalQueue.summary.publishedManually, 1);
    assert.equal(finalQueue.summary.queued, 100);
    assert.equal(finalQueue.summary.manualRequired, 2);
    assert.equal(finalQueue.items.length, 103);
    const filtered = await ops.invoke('listings.queue', { status: 'published_manually' });
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0].id, itemA);
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('configured AI + authorized publishing integration publish real listings, record failures and stop on fatal errors', async () => {
  const tmp = makeTempDir('hj-listings-publish-');
  let app = null;
  let aiServer = null;
  let pubServer = null;
  try {
    const aiCalls = [];
    const pubCalls = [];
    let rejectPub = true;
    let pubCounter = 0;
    const { createHttpServer } = require('../backend/server');
    const opened = [];

    aiServer = await startJsonServer((req, res, json) => {
      aiCalls.push({ method: req.method, url: req.url, headers: req.headers, body: json });
      const user = JSON.parse(json.messages[1].content);
      sendJson(res, 200, {
        model: 'smoke-model-2026',
        choices: [{ message: { content: '```json\n' + JSON.stringify({
          title: 'AI: ' + user.title,
          description: 'Fresh AI description for ' + user.title + ' in ' + (user.location || 'no location') + '.',
          category: user.category || 'Electronics',
          tags: ['#ai', '#sale']
        }) + '\n```' } }]
      });
    });
    pubServer = await startJsonServer((req, res, json) => {
      pubCalls.push({ method: req.method, url: req.url, headers: req.headers, body: json });
      if (rejectPub && /REJECT_PUB/.test(json.listing.title)) {
        sendJson(res, 422, { error: { message: 'rejected by partner' } });
        return;
      }
      pubCounter += 1;
      sendJson(res, 201, { id: 'remote-' + pubCounter });
    });
    const aiUrl = 'http://127.0.0.1:' + aiServer.address().port + '/v1/chat/completions';
    const pubUrl = 'http://127.0.0.1:' + pubServer.address().port + '/publish';

    app = createApp(tmp, {
      autoBackupOnStart: false,
      authEnv: {},
      aiEnv: { HJBOT_AI_URL: aiUrl, HJBOT_AI_KEY: 'sk-smoke-key', HJBOT_AI_MODEL: 'smoke-model' },
      publishingEnv: { HJBOT_PUBLISHING_URL: pubUrl, HJBOT_PUBLISHING_TOKEN: 'secret-pub-token', HJBOT_PUBLISHING_INTEGRATION: 'meta-partner' },
      openExternal: url => { opened.push(url); return Promise.resolve(); }
    });
    seedOfficialAccount(app, 'ACC-2001', 'Hammad Store', 'OFFICIAL_USER_TOKEN_SECRET', { username: 'hammad.store1', providerUserId: 'fb_2001' });

    const aiStatus = await app.operations.invoke('ai.status', {});
    assert.equal(aiStatus.configured, true);
    assert.equal(aiStatus.keyConfigured, true);
    assert.equal(aiStatus.model, 'smoke-model');
    assert.equal(aiStatus.configSource, 'environment variables');
    assert.equal(JSON.stringify(aiStatus).includes('sk-smoke-key'), false);
    const pubStatus = await app.operations.invoke('publishing.status', {});
    assert.equal(pubStatus.configured, true);
    assert.equal(pubStatus.integration, 'meta-partner');
    assert.equal(pubStatus.tokenConfigured, true);
    assert.equal(pubStatus.authenticatedAccounts, 1);
    assert.equal(JSON.stringify(pubStatus).includes('secret-pub-token'), false);

    const enq = await app.operations.invoke('listings.enqueue', {
      task: 'Ultra Listing 100 Max',
      items: [
        { title: 'Phone A', description: 'Good phone', price: '100', category: 'Electronics', condition: 'New', location: 'Lahore', tags: '', images: ['https://example.com/a.jpg'] },
        { title: 'REJECT_PUB B', description: 'Bad item', price: '20' },
        { title: 'Bike C', description: 'Nice bike', price: '250.50', images: ['data:image/png;base64,iVBORw0KGgo='] }
      ]
    });
    const batchId = enq.batch.id;
    await app.operations.invoke('listings.start', { batchId, accountId: 'ACC-2001' });
    const done = await waitBatch(app, batchId);
    assert.equal(done.batch.status, 'completed_with_errors');
    assert.equal(done.batch.published, 2);
    assert.equal(done.batch.failed, 1);
    assert.equal(done.batch.manualRequired, 0);
    assert.equal(done.batch.publishedManually, 0);
    assert.match(done.batch.message, /^Published 2 of 3 listing\(s\); 1 failed\./);
    assert.match(done.batch.message, /First error \(2 — AI: REJECT_PUB B\): Publishing integration "meta-partner" rejected the listing \(HTTP 422\): rejected by partner\./);
    const [i0, i1, i2] = done.items;
    assert.equal(i0.status, 'published');
    assert.equal(i0.remoteId, 'remote-1');
    assert.equal(i0.aiMode, 'ai');
    assert.equal(i0.aiProvider, 'openai-compatible');
    assert.equal(i0.aiModel, 'smoke-model-2026');
    assert.equal(i0.title, 'AI: Phone A');
    assert.equal(i0.description, 'Fresh AI description for Phone A in Lahore.');
    assert.equal(i0.tags, '#ai, #sale');
    assert.equal(i0.category, 'Electronics');
    assert.equal(i0.price, '100');
    assert.equal(i0.location, 'Lahore');
    assert.deepEqual(i0.images, ['https://example.com/a.jpg']);
    assert.ok(i0.publishedAt);
    assert.equal(i1.status, 'failed');
    assert.equal(i1.aiMode, 'ai', 'AI preparation succeeded before the publishing rejection');
    assert.equal(i1.errorCode, 'PUBLISH_FAILED');
    assert.match(i1.errorMessage, /rejected the listing \(HTTP 422\): rejected by partner/);
    assert.equal(i1.remoteId, null);
    assert.equal(i2.status, 'published');
    assert.equal(i2.remoteId, 'remote-2');
    assert.deepEqual(i2.images, ['data:image/png;base64,iVBORw0KGgo=']);

    assert.equal(aiCalls.length, 3);
    for (const call of aiCalls) {
      assert.equal(call.method, 'POST');
      assert.equal(call.headers['authorization'], 'Bearer sk-smoke-key');
      assert.equal(call.body.model, 'smoke-model');
    }
    assert.equal(JSON.parse(aiCalls[0].body.messages[1].content).title, 'Phone A');
    assert.equal(pubCalls.length, 3);
    for (const call of pubCalls) {
      assert.equal(call.method, 'POST');
      assert.equal(call.headers['authorization'], 'Bearer OFFICIAL_USER_TOKEN_SECRET');
      assert.equal(call.headers['x-publishing-token'], 'secret-pub-token');
      assert.equal(call.body.integration, 'meta-partner');
      assert.equal(call.body.task, 'Ultra Listing 100 Max');
      assert.equal(call.body.account.accountId, 'ACC-2001');
      assert.equal(call.body.account.name, 'Hammad Store');
      assert.equal(call.body.account.username, 'hammad.store1');
      assert.equal(call.body.account.providerUserId, 'fb_2001');
    }
    assert.equal(pubCalls[0].body.listing.title, 'AI: Phone A');
    assert.deepEqual(pubCalls[0].body.listing.images, ['https://example.com/a.jpg']);
    assert.equal(pubCalls[2].body.listing.title, 'AI: Bike C');
    assert.deepEqual(pubCalls[2].body.listing.images, ['data:image/png;base64,iVBORw0KGgo=']);

    // Published listings are locked; failed listings can still be edited, then retried for real.
    await assert.rejects(app.operations.invoke('listings.update', { id: i0.id, title: 'Changed' }), err => err.code === 'LISTING_LOCKED');
    const fix = await app.operations.invoke('listings.update', { id: i1.id, category: 'Tools' });
    assert.equal(fix.item.category, 'Tools');
    rejectPub = false;
    const retry = await app.operations.invoke('listings.retry', { batchId });
    assert.equal(retry.requeued, 1);
    await app.operations.invoke('listings.start', { batchId });
    const done2 = await waitBatch(app, batchId);
    assert.equal(done2.batch.status, 'completed');
    assert.equal(done2.batch.published, 3);
    assert.equal(done2.batch.failed, 0);
    assert.equal(done2.batch.cancelled, 0);
    assert.match(done2.batch.message, /^Published 3 of 3 listing\(s\) through "meta-partner" using Hammad Store\./);
    const retriedItem = done2.items.find(x => x.id === i1.id);
    assert.equal(retriedItem.status, 'published');
    assert.equal(retriedItem.remoteId, 'remote-3');
    assert.equal(retriedItem.attempts, 2);
    assert.equal(retriedItem.errorCode, null);
    assert.equal(retriedItem.errorMessage, null);
    assert.equal(retriedItem.category, 'Tools');
    assert.equal(aiCalls.length, 4, 'retry regenerates the edited draft through the AI provider');

    // HTTP API routes expose the same queue/AI engine.
    const server = createHttpServer(app, { projectRoot: tmp });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
      const aiHttp = await httpRequest(base + '/api/ai/status');
      assert.equal(aiHttp.status, 200);
      const aiJson = JSON.parse(aiHttp.body);
      assert.equal(aiJson.ok, true);
      assert.equal(aiJson.configured, true);
      assert.equal(aiJson.model, 'smoke-model');
      assert.equal(JSON.stringify(aiJson).includes('sk-smoke-key'), false);

      const queueHttp = await httpRequest(base + '/api/listings?limit=10');
      assert.equal(queueHttp.status, 200);
      const queueJson = JSON.parse(queueHttp.body);
      assert.equal(queueJson.ok, true);
      assert.equal(queueJson.summary.published, 3);
      assert.equal(queueJson.items.length, 3);
      assert.equal(queueJson.maxBatch, 100);
      assert.ok(queueJson.categories.includes('Other'));

      const enqRes = await httpRequest(base + '/api/listings/enqueue', { method: 'POST', json: { task: 'Prepare Listing Drafts', items: [{ title: 'HTTP Lamp', price: '12', category: 'Furniture' }] } });
      assert.equal(enqRes.status, 200);
      const enqJson = JSON.parse(enqRes.body);
      assert.equal(enqJson.ok, true);
      assert.equal(enqJson.batch.status, 'queued');
      const httpBatchId = enqJson.batch.id;
      const httpItemId = enqJson.items[0].id;

      const updRes = await httpRequest(base + '/api/listings/update', { method: 'POST', json: { id: httpItemId, price: '14.5', location: 'Multan' } });
      assert.equal(updRes.status, 200);
      const updJson = JSON.parse(updRes.body);
      assert.equal(updJson.item.price, '14.5');
      assert.equal(updJson.item.location, 'Multan');
      const updBad = await httpRequest(base + '/api/listings/update', { method: 'POST', json: { id: httpItemId, price: 'nope' } });
      assert.equal(updBad.status, 400);
      assert.equal(JSON.parse(updBad.body).code, 'VALIDATION_ERROR');

      const startRes = await httpRequest(base + '/api/listings/start', { method: 'POST', json: { batchId: httpBatchId, accountId: 'ACC-2001' } });
      assert.equal(startRes.status, 200);
      assert.equal(JSON.parse(startRes.body).started, true);
      let httpDone = null;
      for (let i = 0; i < 200; i++) {
        const b = await httpRequest(base + '/api/listings/batch?batchId=' + encodeURIComponent(httpBatchId));
        const bj = JSON.parse(b.body);
        if (bj.batch.status !== 'running' && bj.batch.status !== 'queued') { httpDone = bj; break; }
        await new Promise(r => setTimeout(r, 20));
      }
      assert.ok(httpDone, 'HTTP batch should finish');
      assert.equal(httpDone.batch.status, 'completed');
      assert.equal(httpDone.items[0].status, 'published');
      assert.equal(httpDone.items[0].price, '14.5');
      assert.equal(httpDone.items[0].title, 'AI: HTTP Lamp');

      const openRes = await httpRequest(base + '/api/listings/manual/open', { method: 'POST', json: {} });
      assert.equal(openRes.status, 200);
      assert.equal(JSON.parse(openRes.body).url, MARKETPLACE_CREATE_URL);
      assert.ok(opened.includes(MARKETPLACE_CREATE_URL));

      const markMissing = await httpRequest(base + '/api/listings/manual/mark', { method: 'POST', json: { id: 'lq_missing' } });
      assert.equal(markMissing.status, 404);

      const delRes = await httpRequest(base + '/api/listings/delete', { method: 'POST', json: { id: httpItemId } });
      assert.equal(delRes.status, 200);
      assert.equal(JSON.parse(delRes.body).deleted, true);

      const noContentType = await httpRequest(base + '/api/listings/enqueue', { method: 'POST', rawBody: '{"task":"Prepare Listing Drafts"}' });
      assert.equal(noContentType.status, 415);
      const wrongMethod = await httpRequest(base + '/api/listings/enqueue');
      assert.equal(wrongMethod.status, 405);
      const missingBatch = await httpRequest(base + '/api/listings/batch?batchId=lb_missing');
      assert.equal(missingBatch.status, 404);
      assert.equal(JSON.parse(missingBatch.body).code, 'NOT_FOUND');
    } finally {
      await closeServer(server);
    }

    // Fatal publishing error: no authorized account connection -> item fails, remaining are not attempted, batch fails honestly.
    const pubCallsBeforeFatal = pubCalls.length;
    app.auth._saveAccountsMap({});
    const enqFatal = await app.operations.invoke('listings.enqueue', { task: 'Prepare Listing Drafts', items: [{ title: 'Fatal One' }, { title: 'Fatal Two' }] });
    await app.operations.invoke('listings.start', { batchId: enqFatal.batch.id });
    const fatal = await waitBatch(app, enqFatal.batch.id);
    assert.equal(fatal.batch.status, 'failed');
    assert.equal(fatal.batch.published, 0);
    assert.equal(fatal.batch.failed, 1);
    assert.equal(fatal.batch.cancelled, 1);
    assert.match(fatal.batch.message, /^Published 0 of 2 listing\(s\); 1 failed\. 1 not attempted\./);
    assert.match(fatal.batch.message, /No authenticated authorized account connection/);
    assert.equal(fatal.items[0].status, 'failed');
    assert.equal(fatal.items[0].errorCode, 'PUBLISHING_NOT_AUTHORIZED');
    assert.match(fatal.items[0].errorMessage, /Official Login/);
    assert.equal(fatal.items[1].status, 'cancelled');
    assert.equal(fatal.items[1].errorCode, 'BATCH_STOPPED');
    assert.match(fatal.items[1].errorMessage, /^Not attempted: No authenticated authorized account connection/);
    assert.equal(pubCalls.length, pubCallsBeforeFatal, 'no publishing request may be sent when the account is not authorized');
  } finally {
    await closeServer(aiServer);
    await closeServer(pubServer);
    if (app) app.close();
    removeDir(tmp);
  }
});

test('inventory and listing-draft manager validates, saves, edits, detects duplicates and never publishes automatically', async () => {
  const tmp = makeTempDir('hj-drafts-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const ops = app.operations;
    const baseDraft = { title: 'Vintage Desk Lamp', description: 'Brass desk lamp in working condition.', price: '25', category: 'Furniture', condition: 'used - good', location: 'Lahore', tags: 'lamp, vintage', images: ['https://example.com/desk-lamp.jpg', 'data:image/png;base64,iVBORw0KGgo='] };

    // Strict validation for new drafts.
    const rejects = async (patch, re, field) => {
      const err = await ops.invoke('listings.create', Object.assign({}, baseDraft, patch)).then(() => null, e => e);
      assert.ok(err, 'expected validation failure for ' + JSON.stringify(patch));
      assert.equal(err.code, 'VALIDATION_ERROR');
      assert.equal(err.statusCode, 400);
      assert.match(err.message, re);
      if (field) assert.equal(err.details && err.details.field, field);
    };
    await rejects({ title: '   ' }, /^Title is required\.$/, 'title');
    await rejects({ description: '' }, /^Description is required\.$/, 'description');
    await rejects({ price: '' }, /^Price is required\.$/, 'price');
    await rejects({ price: 'abc' }, /^Price must be a number such as 25 or 25\.50\.$/, 'price');
    await rejects({ price: '0' }, /^Price must be greater than 0\.$/, 'price');
    await rejects({ category: '' }, /^Category is required\.$/, 'category');
    await rejects({ condition: '' }, /^Condition is required\.$/, 'condition');
    await rejects({ condition: 'Broken' }, /^Condition must be one of: New, Used - Like New, Used - Good, Used - Fair\.$/, 'condition');
    await rejects({ location: '' }, /^Location is required\.$/, 'location');
    await rejects({ images: ['not a url'] }, /Each image must be an http\(s\) URL or a PNG, JPEG or WEBP image\./, 'images');
    await rejects({ images: new Array(11).fill('https://example.com/x.jpg') }, /at most 10 images/, 'images');
    assert.equal((await ops.invoke('listings.queue', {})).summary.total, 0, 'invalid drafts must not be stored');

    // Save a valid draft: normalized condition, price, owning batch, no publishing.
    const created = await ops.invoke('listings.create', baseDraft);
    assert.match(created.item.id, /^lq_/);
    assert.match(created.item.batchId, /^lb_/);
    assert.equal(created.item.status, 'draft');
    assert.equal(created.item.task, 'Prepare Listing Drafts');
    assert.equal(created.item.title, 'Vintage Desk Lamp');
    assert.equal(created.item.description, 'Brass desk lamp in working condition.');
    assert.equal(created.item.price, '25');
    assert.equal(created.item.category, 'Furniture');
    assert.equal(created.item.condition, 'Used - Good');
    assert.equal(created.item.location, 'Lahore');
    assert.equal(created.item.tags, 'lamp, vintage');
    assert.deepEqual(created.item.images, baseDraft.images);
    assert.equal(created.item.remoteId, null);
    assert.equal(created.item.publishedAt, null);
    assert.equal(created.batch.status, 'draft');
    assert.equal(created.batch.total, 1);
    assert.equal(created.batch.message, 'Saved 1 listing draft.');
    assert.equal(created.duplicateOf, null);

    let q = await ops.invoke('listings.queue', {});
    assert.equal(q.summary.total, 1);
    assert.equal(q.summary.drafts, 1);
    assert.equal(q.summary.published, 0);
    assert.equal(q.summary.queued, 0);
    assert.equal(q.items[0].duplicateOf, null);
    assert.deepEqual(q.conditions, ['New', 'Used - Like New', 'Used - Good', 'Used - Fair']);
    const onlyDrafts = await ops.invoke('listings.queue', { status: 'draft' });
    assert.equal(onlyDrafts.items.length, 1);
    assert.equal(onlyDrafts.items[0].id, created.item.id);

    // Draft batches are never started for publishing: drafts are not queued.
    const startErr = await ops.invoke('listings.start', { batchId: created.batch.id }).then(() => null, e => e);
    assert.ok(startErr && startErr.code === 'NOTHING_TO_PROCESS');

    // Duplicate detection ignores case, extra spaces and trailing price zeros.
    const dupErr = await ops.invoke('listings.create', Object.assign({}, baseDraft, { title: '  VINTAGE   desk lamp ', price: '25.00', condition: 'USED - GOOD' })).then(() => null, e => e);
    assert.ok(dupErr, 'duplicate draft must be rejected');
    assert.equal(dupErr.code, 'DUPLICATE_LISTING');
    assert.equal(dupErr.statusCode, 409);
    assert.match(dupErr.message, /duplicate draft already exists — #1 "Vintage Desk Lamp"/);
    assert.equal(dupErr.details.field, 'title');
    assert.equal(dupErr.details.duplicate.id, created.item.id);
    assert.equal((await ops.invoke('listings.queue', {})).summary.total, 1);

    // Different location is not a duplicate.
    const other = await ops.invoke('listings.create', Object.assign({}, baseDraft, { location: 'Karachi' }));
    assert.equal(other.item.status, 'draft');
    assert.equal(other.duplicateOf, null);

    // allowDuplicate saves anyway and the queue flags both drafts.
    const dupOk = await ops.invoke('listings.create', Object.assign({}, baseDraft, { allowDuplicate: true }));
    assert.notEqual(dupOk.item.id, created.item.id);
    assert.equal(dupOk.duplicateOf.id, created.item.id);
    q = await ops.invoke('listings.queue', {});
    assert.equal(q.summary.total, 3);
    assert.equal(q.summary.drafts, 3);
    assert.equal(q.duplicateCount, 2);
    const flagged = q.items.filter(x => x.duplicateOf);
    assert.equal(flagged.length, 2);
    assert.ok(flagged.some(x => x.id === created.item.id && x.duplicateOf === dupOk.item.id));
    assert.ok(flagged.some(x => x.id === dupOk.item.id && x.duplicateOf === created.item.id));
    assert.equal(q.items.find(x => x.id === other.item.id).duplicateOf, null);

    // Editing keeps partial updates, canonicalizes condition, validates, and blocks duplicates.
    const badCond = await ops.invoke('listings.update', { id: other.item.id, condition: 'Broken' }).then(() => null, e => e);
    assert.equal(badCond.code, 'VALIDATION_ERROR');
    assert.equal(badCond.details.field, 'condition');
    const zero = await ops.invoke('listings.update', { id: other.item.id, price: '0' }).then(() => null, e => e);
    assert.equal(zero.code, 'VALIDATION_ERROR');
    assert.match(zero.message, /greater than 0/);
    const noDesc = await ops.invoke('listings.update', { id: other.item.id, description: '   ' }).then(() => null, e => e);
    assert.equal(noDesc.code, 'VALIDATION_ERROR');
    assert.equal(noDesc.details.field, 'description');
    const updDup = await ops.invoke('listings.update', { id: other.item.id, location: 'Lahore' }).then(() => null, e => e);
    assert.equal(updDup.code, 'DUPLICATE_LISTING');
    assert.equal(updDup.statusCode, 409);
    const edited = await ops.invoke('listings.update', { id: other.item.id, condition: 'new', price: '30.5', title: 'Vintage Desk Lamp XL', allowDuplicate: true });
    assert.equal(edited.item.condition, 'New');
    assert.equal(edited.item.price, '30.5');
    assert.equal(edited.item.title, 'Vintage Desk Lamp XL');
    assert.equal(edited.item.status, 'draft', 'editing must keep the draft status');
    assert.equal(edited.item.description, baseDraft.description);

    // Deleting drafts removes them from the inventory and keeps the owning batch honest.
    const del = await ops.invoke('listings.delete', { id: dupOk.item.id });
    assert.equal(del.deleted, true);
    q = await ops.invoke('listings.queue', {});
    assert.equal(q.summary.total, 2);
    assert.equal(q.summary.drafts, 2);
    assert.equal(q.duplicateCount, 0, 'the remaining original draft is no longer flagged once the duplicate is deleted');
    const dupBatch = await ops.invoke('listings.batch', { batchId: dupOk.item.batchId });
    assert.equal(dupBatch.batch.status, 'draft');
    assert.equal(dupBatch.batch.message, 'Listing draft deleted.');

    // Drafts pass the start-from-queue status gate (they fail only on missing pictures), so the browser workflow can review them.
    const noPic = await ops.invoke('listings.create', { title: 'No Picture Draft', description: 'Has no images yet.', price: '9.99', category: 'Tools', condition: 'New', location: 'Multan' });
    const wfErr = await ops.invoke('workflow.startFromQueue', { listingId: noPic.item.id, accountId: 'ACC-404' }).then(() => null, e => e);
    assert.ok(wfErr, 'start-from-queue must not start without pictures');
    assert.equal(wfErr.code, 'VALIDATION_ERROR');
    assert.match(wfErr.message, /no pictures attached/);

    const actions = app.db.getDb().prepare("SELECT action, message FROM activity_logs WHERE category='listing' ORDER BY id").all();
    const names = actions.map(r => r.action);
    assert.ok(names.includes('listing_draft_created'));
    assert.ok(names.includes('listing_updated'));
    assert.ok(names.includes('listing_deleted'));
    assert.ok(!names.some(a => /published/.test(a)), 'draft management must never record a publish action: ' + names.join(', '));
    assert.ok(!JSON.stringify(actions).includes('data:image'), 'no image data may be written to activity logs');

    // HTTP route: POST /api/listings/create + duplicate error mapping.
    const { createHttpServer } = require('../backend/server');
    const server = createHttpServer(app, { projectRoot: tmp });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
      const httpCreate = await httpRequest(base + '/api/listings/create', { method: 'POST', json: { title: 'HTTP Draft Chair', description: 'Wooden chair in good shape.', price: '45', category: 'Furniture', condition: 'Used - Good', location: 'Lahore' } });
      assert.equal(httpCreate.status, 200);
      const hc = JSON.parse(httpCreate.body);
      assert.equal(hc.ok, true);
      assert.equal(hc.item.status, 'draft');
      const httpDup = await httpRequest(base + '/api/listings/create', { method: 'POST', json: { title: 'HTTP Draft Chair', description: 'Another description.', price: '45', category: 'Furniture', condition: 'Used - Good', location: 'Lahore' } });
      assert.equal(httpDup.status, 409);
      assert.equal(JSON.parse(httpDup.body).code, 'DUPLICATE_LISTING');
      const httpBad = await httpRequest(base + '/api/listings/create', { method: 'POST', json: { title: 'Missing Everything' } });
      assert.equal(httpBad.status, 400);
      assert.equal(JSON.parse(httpBad.body).code, 'VALIDATION_ERROR');
    } finally {
      await closeServer(server);
    }
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

run();
