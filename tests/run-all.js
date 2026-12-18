'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const ALL_TESTS = [
  'database.test.js',
  'services.test.js',
  'chrome-profiles.test.js',
  'reports.test.js',
  'api.test.js',
  'ipc-operations.test.js',
  'auth.test.js',
  'listings.test.js',
  'workflow.test.js',
  'final-integration.test.js',
  'electron-smoke.test.js'
];

const filters = process.argv.slice(2).map(s => s.toLowerCase());
const tests = filters.length
  ? ALL_TESTS.filter(name => filters.some(f => name.toLowerCase().includes(f)))
  : ALL_TESTS;

if (!tests.length) {
  console.error('No test files matched: ' + filters.join(', '));
  process.exit(1);
}

const results = [];
const startedAll = Date.now();

for (const name of tests) {
  const started = Date.now();
  console.log('\n>>> Running ' + name);
  const res = spawnSync(process.execPath, [path.join(__dirname, name)], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env
  });
  const durationMs = Date.now() - started;
  let status = 'PASS';
  if (res.error) status = 'ERROR';
  else if (res.status !== 0) status = 'FAIL';
  results.push({ name, status, code: res.status, durationMs, error: res.error ? res.error.message : null });
}

const failed = results.filter(r => r.status !== 'PASS');
console.log('\n=== Test Suite Summary ===');
for (const r of results) {
  console.log('  ' + r.status.padEnd(5) + ' ' + r.name + ' (' + r.durationMs + ' ms' + (r.error ? ', ' + r.error : '') + ')');
}
console.log('Total: ' + results.length + ' files, ' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed in ' + (Date.now() - startedAll) + ' ms');
if (failed.length) process.exitCode = 1;
