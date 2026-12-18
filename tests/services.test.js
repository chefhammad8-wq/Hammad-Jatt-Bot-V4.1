'use strict';

const assert = require('node:assert/strict');
const {
  makeRunner, makeTempDir, removeDir, createApp, createServiceInput, PNG_1X1, wait
} = require('./helpers');

const { test, run } = makeRunner('Services');

function expectAppError(err, code) {
  assert.ok(err, 'expected an error');
  if (code) assert.equal(err.code, code, 'error code: ' + err.code + ' (' + err.message + ')');
  assert.ok(Number(err.statusCode) >= 400, 'expected HTTP-style statusCode');
}

test('service and draft lifecycle: save, load, edit, update, search, delete and logs', async () => {
  const tmp = makeTempDir('hj-svc-life-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const ops = app.operations;

    const draft = await ops.invoke('services.save', { record: { status: 'draft', title: 'Half Draft' } });
    assert.equal(draft.created, true);
    assert.match(draft.service.id, /^svc_/);
    assert.equal(draft.service.status, 'draft');
    assert.equal(draft.service.numTabs, '');
    assert.equal(draft.service.category, '');
    assert.deepEqual(draft.service.images, []);
    const draftId = draft.service.id;
    assert.equal((await ops.invoke('services.stats', {})).stats.drafts, 1);

    const draftUpdated = await ops.invoke('services.save', { record: { id: draftId, status: 'draft', title: 'Half Draft', numTabs: '3', location: 'Karachi' } });
    assert.equal(draftUpdated.created, false);
    assert.equal(draftUpdated.service.numTabs, 3);
    assert.equal(draftUpdated.service.createdAt, draft.service.createdAt);

    const serviceInput = createServiceInput({
      id: 'svc_lifecycle_1',
      title: '  \u0000Cordless\u0001 Drill  ',
      description: 'Line one\r\nLine two\u0007 with bells',
      location: '  Lahore  ',
      images: [{ name: 'photo.png', type: 'image/png', dataUrl: PNG_1X1 }]
    });
    const created = await ops.invoke('services.save', { record: serviceInput });
    assert.equal(created.created, true);
    assert.equal(created.service.id, 'svc_lifecycle_1');
    assert.equal(created.service.title, 'Cordless Drill');
    assert.equal(created.service.description, 'Line one\nLine two with bells');
    assert.equal(created.service.location, 'Lahore');
    assert.equal(created.service.numTabs, 5);
    assert.equal(created.service.images.length, 1);
    assert.equal(created.service.images[0].dataUrl, PNG_1X1);

    const fetched = await ops.invoke('services.get', { id: 'svc_lifecycle_1' });
    assert.equal(fetched.service.title, 'Cordless Drill');

    await wait(15);
    const updated = await ops.invoke('services.update', {
      id: 'svc_lifecycle_1',
      record: Object.assign(createServiceInput({
        status: 'draft',
        title: 'Drill Updated',
        category: 'Electronics',
        condition: 'Old',
        locationMethod: 'Random',
        images: []
      }), {})
    });
    assert.equal(updated.service.id, 'svc_lifecycle_1');
    assert.equal(updated.service.title, 'Drill Updated');
    assert.equal(updated.service.status, 'draft');
    assert.equal(updated.service.createdAt, created.service.createdAt);
    assert.notEqual(updated.service.updatedAt, created.service.updatedAt);
    assert.deepEqual(updated.service.images, []);

    const publishedAgain = await ops.invoke('services.update', { id: 'svc_lifecycle_1', record: createServiceInput({ title: 'Drill Updated' }) });
    assert.equal(publishedAgain.service.status, 'service');
    assert.equal(publishedAgain.service.category, 'Tools');
    assert.equal(publishedAgain.service.createdAt, created.service.createdAt);

    // Additional records for search/filter/sort/pagination checks
    await ops.invoke('services.save', { record: createServiceInput({ id: 'svc_search_a', title: '100% Cotton Shirt', category: 'Household', condition: 'New', locationMethod: 'GPS Location', location: 'Islamabad' }) });
    await ops.invoke('services.save', { record: createServiceInput({ id: 'svc_search_b', title: '1000 Cotton Sheets', category: 'Household', condition: 'Old', locationMethod: 'One by One', location: 'Multan' }) });
    await ops.invoke('services.save', { record: createServiceInput({ id: 'svc_search_c', title: 'under_score item', category: 'Other', condition: 'New', locationMethod: 'Search Location', location: 'Lahore' }) });
    await ops.invoke('services.save', { record: { id: 'svc_search_d', status: 'draft', title: 'Another Draft' } });

    const all = await ops.invoke('services.list', { limit: 2, offset: 0 });
    assert.equal(all.total, 6);
    assert.equal(all.services.length, 2);
    assert.equal(all.limit, 2);
    const page2 = await ops.invoke('services.list', { limit: 2, offset: 2 });
    assert.equal(page2.services.length, 2);
    assert.notDeepEqual(all.services.map(s => s.id), page2.services.map(s => s.id));

    const searchDrill = await ops.invoke('services.search', { search: 'drill' });
    assert.deepEqual(searchDrill.services.map(s => s.id), ['svc_lifecycle_1']);
    assert.equal(searchDrill.filters.search, 'drill');
    const searchPercent = await ops.invoke('services.search', { q: '%' });
    assert.deepEqual(searchPercent.services.map(s => s.id), ['svc_search_a']);
    const searchUnderscore = await ops.invoke('services.search', { search: '_' });
    assert.deepEqual(searchUnderscore.services.map(s => s.id), ['svc_search_c']);

    const householdNew = await ops.invoke('services.search', { category: 'Household', condition: 'New' });
    assert.deepEqual(householdNew.services.map(s => s.id), ['svc_search_a']);
    const drafts = await ops.invoke('services.search', { status: 'draft' });
    assert.equal(drafts.total, 2);
    const gps = await ops.invoke('services.search', { locationMethod: 'GPS Location' });
    assert.deepEqual(gps.services.map(s => s.id), ['svc_search_a']);
    const byTitle = await ops.invoke('services.search', { sort: 'title_asc', limit: 100 });
    const titles = byTitle.services.map(s => s.title);
    assert.deepEqual(titles, titles.slice().sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));

    const stats = await ops.invoke('services.stats', {});
    assert.equal(stats.stats.total, 6);
    assert.equal(stats.stats.services, 4);
    assert.equal(stats.stats.drafts, 2);
    assert.equal(stats.stats.byCategory.Tools, 1);
    assert.equal(stats.stats.byCategory.Household, 2);
    assert.equal(stats.stats.byCategory.Other, 1);
    assert.equal(stats.stats.byCategory.Electronics, undefined);

    const deleted = await ops.invoke('services.delete', { id: 'svc_lifecycle_1' });
    assert.equal(deleted.deleted, true);
    await assert.rejects(ops.invoke('services.get', { id: 'svc_lifecycle_1' }), err => { expectAppError(err, 'NOT_FOUND'); return true; });
    await assert.rejects(ops.invoke('services.delete', { id: 'svc_lifecycle_1' }), err => { expectAppError(err, 'NOT_FOUND'); return true; });
    await assert.rejects(ops.invoke('services.update', { id: 'svc_lifecycle_1', record: createServiceInput({}) }), err => { expectAppError(err, 'NOT_FOUND'); return true; });

    const acts = await ops.invoke('reports.activity', { category: 'service', limit: 100 });
    const actions = acts.items.map(a => a.action);
    for (const expected of ['create_draft', 'update_draft', 'create_service', 'update_service', 'delete_service']) {
      assert.ok(actions.includes(expected), 'missing service log action ' + expected);
    }
    for (const item of acts.items) {
      const serialized = JSON.stringify(item);
      assert.ok(!serialized.includes('data:image'), 'image data must not be written to activity logs');
    }
    const directLog = JSON.stringify(app.db.getDb().prepare("SELECT * FROM activity_logs WHERE category='service'").all());
    assert.ok(!directLog.includes('data:image'), 'image data must not be stored in log rows');
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('service input validation enforces all field rules and image limits', async () => {
  const tmp = makeTempDir('hj-svc-val-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    const ops = app.operations;
    const save = record => ops.invoke('services.save', { record });

    await assert.rejects(ops.invoke('services.save', {}), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.save', { record: 'text' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ status: 'published' })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ id: '../evil' })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ id: 'x' })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ id: 'svc_bad id' })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });

    for (const bad of [0, -5, 1.5, 'abc', '1.5', ' ', 100001, true]) {
      await assert.rejects(save(createServiceInput({ numTabs: bad })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    }
    await assert.rejects(save(createServiceInput({ numTabs: '' })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ numTabs: 0 })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    for (const field of ['condition', 'category', 'locationMethod']) {
      await assert.rejects(save(createServiceInput({ [field]: 'Wrong' })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
      await assert.rejects(save(createServiceInput({ [field]: '' })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    }
    await assert.rejects(save(createServiceInput({ title: '' })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ title: 'x'.repeat(201) })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ description: '' })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ description: 'x'.repeat(5001) })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ location: 'x'.repeat(301) })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save(createServiceInput({ title: { bad: true } })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });

    // Drafts allow incomplete data but must contain some content
    await assert.rejects(save({ status: 'draft' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    const draftMin = await save({ status: 'draft', location: 'Only location' });
    assert.equal(draftMin.service.status, 'draft');
    assert.equal(draftMin.service.title, '');
    const draftEmptyUpdate = await save({ id: draftMin.service.id, status: 'draft' });
    assert.equal(draftEmptyUpdate.service.title, '');
    await assert.rejects(save({ status: 'draft', numTabs: 'abc' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(save({ status: 'draft', condition: 'Broken' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });

    // Valid boundary values
    const boundary = await save(createServiceInput({
      id: 'svc_boundary',
      title: 'T'.repeat(200),
      description: 'D'.repeat(5000),
      location: 'L'.repeat(300),
      numTabs: 100000,
      images: [{ name: 'tiny.png', type: 'image/png', dataUrl: PNG_1X1 }]
    }));
    assert.equal(boundary.service.title.length, 200);
    assert.equal(boundary.service.description.length, 5000);
    assert.equal(boundary.service.numTabs, 100000);
    const maxImages = Array.from({ length: 10 }, (_, i) => ({ name: 'pic' + i + '.png', type: 'image/png', dataUrl: PNG_1X1 }));
    const tenPics = await save(createServiceInput({ id: 'svc_ten_pics', images: maxImages }));
    assert.equal(tenPics.service.images.length, 10);

    // Image validation
    const badImages = [
      'not-an-array',
      Array.from({ length: 11 }, (_, i) => ({ name: 'p' + i + '.png', type: 'image/png', dataUrl: PNG_1X1 })),
      [{ name: 'a.gif', type: 'image/gif', dataUrl: PNG_1X1 }],
      [{ name: 'a.png', type: 'image/jpeg', dataUrl: PNG_1X1 }],
      [{ name: 'a.png', type: 'image/png', dataUrl: 'data:image/png;base64,***' }],
      [{ name: 'a.png', type: 'image/png', dataUrl: 'data:image/png;base64,' }],
      [{ name: 'a.png', type: 'image/png', dataUrl: 'http://example.com/a.png' }],
      [{ name: '', type: 'image/png', dataUrl: PNG_1X1 }],
      [null]
    ];
    for (const images of badImages) {
      await assert.rejects(save(createServiceInput({ images })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    }
    const oversized = 'data:image/png;base64,' + Buffer.alloc(8 * 1024 * 1024 + 1).toString('base64');
    await assert.rejects(save(createServiceInput({ images: [{ name: 'big.png', type: 'image/png', dataUrl: oversized }] })), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });

    // Filters and ids
    await assert.rejects(ops.invoke('services.search', { category: 'Nope' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.search', { condition: 'Nope' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.search', { status: 'Nope' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.search', { locationMethod: 'Nope' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.search', { sort: 'Nope' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.list', { limit: 0 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.list', { limit: 1001 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.list', { offset: -1 }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.get', { id: '../etc' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.delete', { id: '../etc' }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });
    await assert.rejects(ops.invoke('services.update', { id: 'bad id', record: createServiceInput({}) }), err => { expectAppError(err, 'VALIDATION_ERROR'); return true; });

    // Nothing invalid was stored
    const listed = await ops.invoke('services.list', { limit: 100 });
    assert.equal(listed.total, 3);
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

test('saved services persist across application restart', async () => {
  const tmp = makeTempDir('hj-svc-persist-');
  let app;
  try {
    app = createApp(tmp, { autoBackupOnStart: false });
    await app.operations.invoke('services.save', { record: createServiceInput({ id: 'svc_persist_1', title: 'Restart Survivor', images: [{ name: 'tiny.png', type: 'image/png', dataUrl: PNG_1X1 }] }) });
    app.close();
    app = createApp(tmp, { autoBackupOnStart: false });
    const got = await app.operations.invoke('services.get', { id: 'svc_persist_1' });
    assert.equal(got.service.title, 'Restart Survivor');
    assert.equal(got.service.images.length, 1);
    const acts = await app.operations.invoke('reports.activity', { action: 'create_service' });
    assert.ok(acts.items.some(a => a.entityId === 'svc_persist_1'));
  } finally {
    if (app) app.close();
    removeDir(tmp);
  }
});

run();
