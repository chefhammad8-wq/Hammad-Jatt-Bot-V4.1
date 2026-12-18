'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const {
  ROOT, HEADLESS_ARGS, makeRunner, makeTempDir, removeDir, createChromeFixture, snapshotTree, execFileAsync
} = require('./helpers');

const { test, run } = makeRunner('Electron Desktop Smoke');

function parseMarker(stdout, marker) {
  const lines = String(stdout || '').split(/\r?\n/);
  for (const line of lines) {
    const idx = line.indexOf(marker);
    if (idx >= 0) {
      try { return JSON.parse(line.slice(idx + marker.length)); } catch (err) { return { parseError: err.message, raw: line }; }
    }
  }
  return null;
}

test('bundled Electron desktop window, preload bridge, secure IPC, listing preparation, Task in Progress workflow and dashboard wiring work end to end', async () => {
  const tmp = makeTempDir('hj-electron-smoke-');
  const fixture = createChromeFixture([{ id: 'Default', name: 'Main Person' }, { id: 'Profile 2', name: 'Work' }]);
  const before = snapshotTree(fixture.dir);
  const electronExe = path.join(ROOT, 'runtime', 'electron', 'electron.exe');
  const mainScript = path.join(__dirname, 'electron-smoke-main.js');
  assert.ok(fs.existsSync(electronExe), 'bundled Electron runtime should exist at ' + electronExe);
  const childEnv = Object.assign({}, process.env, {
    CHROME_USER_DATA_DIR: fixture.dir,
    HJ_CHROME_EXTRA_ARGS: HEADLESS_ARGS,
    HJBOT_HEADLESS: '1',
    HJ_NO_OPEN: '1',
    HJBOT_SMOKE_TMP: tmp
  });
  delete childEnv.ELECTRON_RUN_AS_NODE;
  delete childEnv.CHROME_PATH;
  delete childEnv.HJ_PORT;
  delete childEnv.PORT;
  try {
    const res = await execFileAsync(electronExe, [mainScript], { cwd: ROOT, env: childEnv, timeout: 240000, maxBuffer: 16 * 1024 * 1024 });
    const stdout = res.stdout || '';
    const stderr = res.stderr || '';
    const smokeFailure = parseMarker(stdout, '__SMOKE_ERROR__');
    if (res.err || smokeFailure) {
      const detail = smokeFailure ? JSON.stringify(smokeFailure) : '';
      const reason = res.err ? res.err.message : 'Electron smoke reported a failure';
      throw new Error('Electron smoke exited with error: ' + reason + '\n' + detail + '\nstdout tail:\n' + stdout.slice(-3000) + '\nstderr tail:\n' + stderr.slice(-3000));
    }
    const result = parseMarker(stdout, '__SMOKE_RESULT__');
    assert.ok(result, 'smoke result marker missing. stdout:\n' + stdout.slice(-4000) + '\nstderr:\n' + stderr.slice(-4000));
    assert.deepEqual(result, result, 'result should be JSON');
    assert.equal(result.ok, true, 'smoke result not ok: ' + JSON.stringify(result));
    const expectedSteps = [
      'hidden desktop window loads dashboard from local origin',
      'renderer is isolated from Node.js and only receives the frozen preload bridge',
      'preload bridge rejects invalid requests and backend returns structured errors',
      'real IPC operations run through the shared backend',
      'dashboard layout exposes the six sections, Task in Progress panel and Auto Listing controls without legacy duplicate panels',
      'Task in Progress window opens as a separate window with an idle task card, progress panel and embedded browser, and closes cleanly',
      'Edit Service Data restores all fields with price, saves to the backend and publishes the saved service to Auto Listing',
      'Account Connection window opens as a separate window with official sign-in only and closes cleanly',
      'Chrome Profiles panel lists real detected profiles and supports Select All / Deselect All',
      'application-owned Chrome profile can be created, renamed and duplicate names rejected via IPC',
      'Delete Selected on a personal profile only removes it from the app list (browser data untouched)',
      'personal profile can be restored to the app list without touching Chrome data',
      'Delete Selected on an application-owned profile warns and permanently deletes its folder',
      'ALL DELETE asks for confirmation, honours cancel, and only hides personal profiles',
      'Slow Open delay preference saves through the preferences API and is shown in the panel',
      'Account List adds accounts with validation, shows secure status badges, refreshes and deletes with confirmation',
      'Listing Preparation validates drafts, previews images, detects duplicates, saves, edits and deletes drafts through the real backend',
      'Auto Listing runs the real browser-connected workflow to awaiting confirmation and publishes only after confirmation in the Task in Progress window',
      'Declining publishing, pausing, resuming and stopping are honoured by the workflow and reflected in both windows',
      'a sign-in page produces an honest error without any fake success, then cleanup leaves the dashboard empty and consistent',
      'Cookies Management tabs import, validate, batch, edit and delete accounts and reject raw cookie data',
      'popups and external navigation are blocked in the desktop window',
      'page reload restores saved profiles, preferences and settings from SQLite with an empty listing inventory',
      'reports and database maintenance work through Electron IPC and record the real workflow activity',
      'Owned Profile Management UI creates, renames and deletes application-owned profiles with confirmation',
      'Settings reports dashboard loads real activity, launch and error data from the backend without any CSV controls',
      'Database Backup & Restore UI validates labels, creates backups, cancels safely and restores after confirmation',
      'renderer reported no runtime JavaScript errors',
      'personal Chrome profile fixture data stayed byte-identical throughout Electron smoke'
    ];
    assert.ok(Array.isArray(result.steps), 'expected a steps array');
    assert.equal(result.steps.length, expectedSteps.length, 'unexpected smoke step count: ' + JSON.stringify(result.steps));
    assert.deepEqual(result.steps, expectedSteps, 'smoke steps must match the expected sequence');
    assert.match(result.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(result.logFiles.length >= 1, 'expected daily log files');
    assert.deepEqual(snapshotTree(fixture.dir), before, 'personal Chrome fixture must remain untouched');
    const dataDir = path.join(tmp, 'data');
    assert.ok(fs.existsSync(path.join(dataDir, 'hjbot.sqlite3')));
    assert.ok(fs.existsSync(path.join(dataDir, 'backups')));
    const exportFiles = fs.existsSync(path.join(dataDir, 'exports')) ? fs.readdirSync(path.join(dataDir, 'exports')) : [];
    assert.deepEqual(exportFiles, [], 'the dashboard workflow must not produce CSV export files');
  } finally {
    removeDir(tmp);
    removeDir(fixture.dir);
  }
});

run();
