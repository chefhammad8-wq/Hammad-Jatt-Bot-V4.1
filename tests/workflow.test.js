'use strict';

const fs = require('fs');
const path = require('path');
const { makeRunner, makeTempDir, removeDir, wait, PNG_1X1 } = require('./helpers');
const {
  ListingWorkflowService,
  TASK_NAME,
  STEPS,
  toTaskWindowState,
  browserStatusLabel,
  normalizeListingInput
} = require('../services/listingWorkflowService');
const { normalizeBaseUrl, isFacebookHost } = require('../backend/browserPanel');

const r = makeRunner('workflow');

const CATEGORY_OPTIONS = ['Electronics', 'Furniture', 'Household', 'Tools', 'Car Parts', 'Auto Parts', 'Clothing', 'Other'];
const CONDITION_OPTIONS = ['New', 'Used - Like New', 'Used - Good', 'Used - Fair'];

function createFakePage() {
  return {
    mode: 'normal',
    openedUrl: '',
    accountId: '',
    state: 'not_started',
    url: '',
    error: '',
    login: false,
    formOpen: true,
    title: '',
    description: '',
    price: '',
    category: '',
    condition: '',
    attached: 0,
    attachmentFiles: [],
    draftClicks: 0,
    draftState: 'none',
    continueClicks: 0,
    locationVisible: false,
    location: '',
    publishClicks: 0,
    publishState: 'none',
    fillLog: [],
    holdTitle: null,
    holdResolve: null
  };
}

class FakeDriver {
  constructor() {
    this.page = createFakePage();
  }

  _jsonArg(script, call) {
    const re = new RegExp('return ' + call + '\\(\'(?:input|textarea|select)\', (\\[[^\\]]*\\]), ("(?:[^"\\\\]|\\\\.)*")\\);');
    const m = re.exec(script);
    if (!m) return null;
    return { names: JSON.parse(m[1]), value: JSON.parse(m[2]) };
  }

  async open(accountId, url) {
    const p = this.page;
    if (p.mode === 'open-fail') throw new Error('fixture navigation failure');
    p.accountId = accountId;
    p.openedUrl = url;
    p.url = url;
    if (p.mode === 'login') {
      p.state = 'sign_in_required';
      p.login = true;
      p.formOpen = false;
    } else if (p.mode === 'browser-error') {
      p.state = 'error';
      p.error = 'fixture load error';
      p.formOpen = false;
    } else {
      p.state = 'ready';
      p.formOpen = true;
    }
  }

  async current() {
    const p = this.page;
    return {
      status: p.state,
      state: p.state,
      url: p.url,
      title: p.state === 'ready' ? 'Create listing' : '',
      error: p.error,
      accountId: p.accountId,
      visible: true,
      docked: true,
      hasView: true,
      baseUrl: 'https://www.facebook.com',
      updatedAt: new Date().toISOString()
    };
  }

  async setFileInput(selector, files) {
    const p = this.page;
    p.attachmentFiles = files.slice();
    p.attached = p.mode === 'attach-mismatch' ? 0 : files.length;
    return { ok: true, files: files.length };
  }

  async execute(script) {
    const p = this.page;
    if (script.includes("pick.setAttribute('data-hj-workflow-file-input', '1');")) {
      if (p.mode === 'no-file-input') return { ok: false, reason: 'no file input on page' };
      return { ok: true, count: 1 };
    }
    if (script.includes("var inp = document.querySelector('[data-hj-workflow-file-input=\"1\"]');")) {
      const n = p.attached;
      return { ok: n >= 1, files: n, reason: 'file input still reports ' + n + ' file(s)' };
    }
    if (script.includes('var title = __findField(\'input\', [\'title\', \'listing title\', \'what are you selling\']);')) {
      if (p.login || p.mode === 'login') return { ok: false, login: true, reason: 'sign-in page' };
      if (!p.formOpen) return { ok: false, login: false, title: false, desc: false, url: p.url };
      return { ok: true, login: false, title: true, desc: true, url: p.url, pageTitle: 'Create listing' };
    }
    if (script.includes('return __fillField(\'input\',')) {
      const arg = this._jsonArg(script, '__fillField');
      if (!arg) return { ok: false, reason: 'unparsed input call' };
      if (arg.names.includes('title')) {
        if (p.holdTitle) {
          await new Promise(resolve => { p.holdResolve = resolve; });
          p.holdTitle = null;
        }
        p.title = arg.value;
        p.fillLog.push('title');
        return { ok: true, value: p.title, tag: 'INPUT' };
      }
      if (arg.names.includes('price')) {
        p.price = arg.value;
        p.fillLog.push('price');
        return { ok: true, value: p.price, tag: 'INPUT' };
      }
      if (arg.names.includes('location')) {
        p.location = arg.value;
        p.fillLog.push('location');
        return { ok: true, value: p.location, tag: 'INPUT' };
      }
      return { ok: false, reason: 'unknown input field' };
    }
    if (script.includes('return __fillField(\'textarea\',')) {
      const arg = this._jsonArg(script, '__fillField');
      if (!arg) return { ok: false, reason: 'unparsed textarea call' };
      p.description = arg.value;
      p.fillLog.push('description');
      return { ok: true, value: p.description, tag: 'TEXTAREA' };
    }
    if (script.includes('return __fillField(\'select\',')) {
      const arg = this._jsonArg(script, '__fillField');
      if (!arg) return { ok: false, reason: 'unparsed select call' };
      const options = arg.names.includes('condition') ? CONDITION_OPTIONS : CATEGORY_OPTIONS;
      const match = options.find(o => o.toLowerCase() === arg.value.toLowerCase());
      if (!match) return { ok: false, reason: 'option "' + arg.value + '" not available' };
      if (arg.names.includes('condition')) p.condition = match; else p.category = match;
      p.fillLog.push(arg.names.includes('condition') ? 'condition' : 'category');
      return { ok: true, value: match, rawValue: match };
    }
    if (script.includes('return __openCombo(')) return { ok: false, reason: 'combobox not found' };
    if (script.includes('return __clickOption(')) return { ok: false, pending: true, reason: 'option is not visible' };
    if (script.includes("return __clickByText(['save draft', 'save as draft', 'save draft listing'], 'form');")) {
      if (p.mode === 'no-draft-button') return { ok: false, reason: 'button not found' };
      p.draftClicks += 1;
      p.draftState = p.mode === 'draft-fail' ? 'error' : (p.mode === 'draft-pending' ? 'pending' : 'saved');
      p.fillLog.push('save-draft');
      return { ok: true, label: 'save draft' };
    }
    if (script.includes("document.querySelector('[data-testid=\"draft-status\"], #draftStatus, [data-testid=\"save-status\"]')")) {
      if (p.draftState === 'saved') return { ok: true, marker: 'Draft saved' };
      if (p.draftState === 'error') return { ok: false, failed: true, reason: 'Facebook reported an error while saving the draft: Draft failed.' };
      return { ok: false, pending: true, reason: 'Waiting for Facebook to confirm the draft was saved' };
    }
    if (script.includes("return __clickByText(['continue', 'next', 'continue to location', 'next: location'], 'form');")) {
      if (p.mode === 'no-continue') return { ok: false, reason: 'button not found' };
      p.continueClicks += 1;
      p.locationVisible = true;
      p.fillLog.push('continue');
      return { ok: true, label: 'continue' };
    }
    if (script.includes('var el = __findField(\'input\', [\'location\', \'city\', \'location name\']);')) {
      return { ok: p.locationVisible, reason: 'location field not visible yet' };
    }
    if (script.includes("var direct = document.querySelector('#publishListing, [data-testid=\"publish-listing\"]');")) {
      if (p.mode === 'no-publish') return { ok: false, reason: 'button not found' };
      p.publishClicks += 1;
      p.publishState = p.mode === 'publish-fail' ? 'error' : (p.mode === 'publish-pending' ? 'pending' : 'published');
      p.fillLog.push('publish');
      return { ok: true, label: 'publish listing' };
    }
    if (script.includes("document.querySelector('[data-testid=\"publish-status\"], #publishStatus')")) {
      if (p.publishState === 'published') return { ok: true, published: true, message: 'Listing published successfully' };
      if (p.publishState === 'error') return { ok: false, failed: true, message: 'Could not publish listing' };
      return { ok: false, pending: true, reason: 'Waiting for Facebook to confirm the listing was published' };
    }
    throw new Error('FakeDriver received an unrecognized script: ' + script.slice(0, 80));
  }
}

function createFakeAuth() {
  const connections = {
    'ACC-TEST': { accountId: 'ACC-TEST', name: 'Test Store', username: 'test_store' },
    'ACC-OTHER': { accountId: 'ACC-OTHER', name: 'Other Store', username: 'other_store' }
  };
  return {
    getAuthorizedConnection(id) { return connections[id] || null; }
  };
}

function createStubs() {
  const records = [];
  const errors = [];
  const logs = [];
  const logger = {
    info: (scope, msg, details) => logs.push({ level: 'info', scope, msg, details }),
    warn: (scope, msg, details) => logs.push({ level: 'warn', scope, msg, details }),
    error: (scope, msg, details) => logs.push({ level: 'error', scope, msg, details }),
    ok: (scope, msg, details) => logs.push({ level: 'ok', scope, msg, details })
  };
  const reports = {
    record: entry => records.push(entry),
    recordError: entry => errors.push(entry)
  };
  return { records, errors, logs, logger, reports };
}

function makeService(overrides) {
  const tmp = makeTempDir('hjbot-wf-');
  const driver = overrides && overrides.driver !== undefined ? overrides.driver : new FakeDriver();
  const stubs = createStubs();
  const service = new ListingWorkflowService(Object.assign({
    driver,
    auth: createFakeAuth(),
    logger: stubs.logger,
    reports: stubs.reports,
    dataDir: tmp,
    baseUrl: 'https://www.facebook.com',
    timeouts: { page: 900, draft: 600, publish: 600 }
  }, overrides || {}, { driver, dataDir: tmp }));
  return { service, driver, stubs, tmp };
}

function listing(overrides) {
  return Object.assign({
    title: 'Cordless Drill Kit',
    description: 'Working cordless drill with charger and two batteries.',
    price: '45.50',
    category: 'Tools',
    condition: 'Used - Good',
    location: 'Lahore',
    images: [PNG_1X1]
  }, overrides || {});
}

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > (timeoutMs || 5000)) throw new Error('Timed out waiting for ' + (label || 'condition'));
    await wait(25);
  }
}

async function expectReject(fn, code) {
  let threw = null;
  try {
    await fn();
  } catch (err) {
    threw = err;
  }
  if (!threw) throw new Error('Expected rejection with code ' + code + ' but the call succeeded');
  if (code && threw.code !== code) {
    throw new Error('Expected error code ' + code + ' but got ' + threw.code + ': ' + threw.message);
  }
  return threw;
}

r.test('browser panel URL guards only allow Facebook https or local fixtures', async () => {
  if (normalizeBaseUrl('') !== 'https://www.facebook.com') throw new Error('default base mismatch');
  if (normalizeBaseUrl('https://www.facebook.com/') !== 'https://www.facebook.com') throw new Error('facebook base mismatch');
  if (normalizeBaseUrl('http://127.0.0.1:4321/') !== 'http://127.0.0.1:4321') throw new Error('local fixture base mismatch');
  if (normalizeBaseUrl('http://localhost:8080') !== 'http://localhost:8080') throw new Error('localhost base mismatch');
  for (const bad of ['http://www.facebook.com', 'http://example.com', 'file:///C:/Windows', 'javascript:alert(1)', 'ftp://127.0.0.1', 'not a url']) {
    let threw = false;
    try { normalizeBaseUrl(bad); } catch (err) { threw = true; }
    if (!threw) throw new Error('normalizeBaseUrl accepted disallowed base: ' + bad);
  }
  if (!isFacebookHost('www.facebook.com') || !isFacebookHost('facebook.com') || !isFacebookHost('m.facebook.com') || !isFacebookHost('meta.com')) {
    throw new Error('isFacebookHost missing official hosts');
  }
  if (isFacebookHost('evilfacebook.com') || isFacebookHost('facebook.com.evil.test') || isFacebookHost('127.0.0.1')) {
    throw new Error('isFacebookHost accepted a non-Facebook host');
  }
});

r.test('workflow refuses to start without the desktop browser panel', async () => {
  const { service, tmp } = makeService({ driver: null });
  try {
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing() }), 'DESKTOP_REQUIRED');
    const status = await service.status();
    if (status.workflow.active !== false || status.workflow.status !== 'idle') throw new Error('expected idle workflow');
    if (status.workflow.taskName !== TASK_NAME) throw new Error('unexpected task name');
  } finally {
    service.shutdown();
    removeDir(tmp);
  }
});

r.test('workflow validates account authentication and listing fields', async () => {
  const { service, driver, tmp } = makeService();
  try {
    await expectReject(() => service.start({ accountId: 'bad id!', listing: listing() }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-NOT-CONNECTED', listing: listing() }), 'ACCOUNT_NOT_AUTHENTICATED');
    await expectReject(() => service.start({ accountId: 'ACC-TEST' }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ title: '' }) }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ description: '' }) }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ price: '0' }) }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ price: '-5' }) }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ price: 'abc' }) }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ condition: 'Broken' }) }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ location: '' }) }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ images: [] }) }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ images: ['data:text/html;base64,AAAA'] }) }), 'VALIDATION_ERROR');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing({ images: new Array(11).fill(PNG_1X1) }) }), 'VALIDATION_ERROR');
    const tooMany = new Array(101).fill(null).map(() => listing());
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listings: tooMany }), 'VALIDATION_ERROR');
    if (driver.page.openedUrl) throw new Error('browser must not be opened for rejected input');

    const normalized = normalizeListingInput(listing({ price: '$1,299.50', condition: 'used - like new' }), 1, 'ACC-TEST');
    if (normalized.price !== '1299.50' || normalized.condition !== 'Used - Like New') throw new Error('normalizeListingInput did not normalize price/condition');
    if (normalized.images.length !== 1 || normalized.images[0].ext !== 'png') throw new Error('normalizeListingInput did not decode the image');
    const snap = service.snapshot();
    if (snap.active !== false || snap.status !== 'idle') throw new Error('rejected starts must leave workflow idle');
  } finally {
    service.shutdown();
    removeDir(tmp);
  }
});

r.test('full workflow fills the create-listing form, waits for review, then publishes only after confirmation', async () => {
  const { service, driver, stubs, tmp } = makeService();
  const events = [];
  service.subscribe(snap => events.push(snap.status + ':' + snap.stageId));
  try {
    const started = await service.start({ accountId: 'ACC-TEST', listing: listing() });
    if (!started.active || started.status !== 'running') throw new Error('workflow did not enter running state');
    if (started.listingTotal !== 1 || started.pendingTasks !== 1) throw new Error('counters not initialised');
    await expectReject(() => service.start({ accountId: 'ACC-TEST', listing: listing() }), 'WORKFLOW_RUNNING');

    const awaiting = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'awaiting_confirmation' ? snap : null;
    }, 6000, 'awaiting_confirmation');
    const p = driver.page;
    if (p.openedUrl !== 'https://www.facebook.com/marketplace/create/item') throw new Error('wrong create page URL: ' + p.openedUrl);
    if (p.accountId !== 'ACC-TEST') throw new Error('browser not opened for the selected account');
    if (p.title !== 'Cordless Drill Kit') throw new Error('title not entered');
    if (p.description !== 'Working cordless drill with charger and two batteries.') throw new Error('description not entered');
    if (p.price !== '45.50') throw new Error('price not entered');
    if (p.category !== 'Tools') throw new Error('category not selected');
    if (p.condition !== 'Used - Good') throw new Error('condition not selected');
    if (p.attached !== 1 || p.attachmentFiles.length !== 1) throw new Error('picture not attached');
    if (!fs.existsSync(p.attachmentFiles[0])) throw new Error('attached picture file was not staged');
    if (!p.attachmentFiles[0].includes(path.join('workflow-uploads', started.runId))) throw new Error('picture not staged in the run upload folder');
    if (p.draftClicks !== 1 || p.draftState !== 'saved') throw new Error('Save Draft not clicked');
    if (p.continueClicks !== 1 || !p.locationVisible || p.location !== 'Lahore') throw new Error('Continue to Location did not complete');
    if (p.publishClicks !== 0) throw new Error('publish was clicked before user confirmation');
    const order = p.fillLog.join(',');
    if (order !== 'title,description,price,category,condition,save-draft,continue,location') throw new Error('unexpected step order: ' + order);

    if (awaiting.stage !== STEPS[9].label) throw new Error('unexpected stage: ' + awaiting.stage);
    if (awaiting.completedSteps !== 9 || awaiting.pendingSteps !== 1) throw new Error('step counters wrong at review');
    if (awaiting.completedTasks !== 0 || awaiting.pendingTasks !== 1) throw new Error('task counters wrong at review');
    if (!awaiting.confirmation || !awaiting.confirmation.token) throw new Error('missing confirmation token');
    if (awaiting.confirmation.title !== 'Cordless Drill Kit' || awaiting.confirmation.imagesCount !== 1) throw new Error('confirmation summary wrong');
    if (!awaiting.browserStatus.startsWith('Connected')) throw new Error('browser status not connected: ' + awaiting.browserStatus);
    if (!awaiting.browserStatus.includes('ACC-TEST')) throw new Error('browser status missing account isolation label');
    if (!(awaiting.progress > 0 && awaiting.progress < 100)) throw new Error('progress should be in-flight while awaiting review: ' + awaiting.progress);
    const twAwaiting = toTaskWindowState(awaiting).task;
    if (twAwaiting.active !== true || twAwaiting.status !== 'awaiting_confirmation' || twAwaiting.listingNumber !== '1 of 1') throw new Error('task window state mismatch: ' + JSON.stringify(twAwaiting));
    if (twAwaiting.completed !== 0 || twAwaiting.pending !== 1 || twAwaiting.stage !== STEPS[9].label) throw new Error('task window counters mismatch');

    await expectReject(async () => service.confirmPublish({ confirmationToken: 'wrong-token' }), 'INVALID_CONFIRMATION_TOKEN');
    await expectReject(async () => service.confirmPublish({}), 'INVALID_CONFIRMATION_TOKEN');
    if (driver.page.publishClicks !== 0) throw new Error('invalid confirmation token must not publish');

    const publishing = service.confirmPublish({ confirmationToken: awaiting.confirmation.token });
    if (publishing.status !== 'publishing' || publishing.stage !== 'Publishing listing') throw new Error('confirm did not enter publishing state');
    const done = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'completed' ? snap : null;
    }, 6000, 'completion');
    if (p.publishClicks !== 1) throw new Error('publish should be clicked exactly once after confirmation');
    if (done.completedTasks !== 1 || done.pendingTasks !== 0 || done.progress !== 100) throw new Error('completion counters wrong');
    if (done.completedSteps !== STEPS.length || done.pendingSteps !== 0) throw new Error('step counters wrong at completion');
    if (!done.lastPublished || done.lastPublished.status !== 'published' || done.lastPublished.title !== 'Cordless Drill Kit') throw new Error('lastPublished missing');
    if (done.results.length !== 1 || done.results[0].status !== 'published' || done.results[0].listingNumber !== 1) throw new Error('published result missing');
    if (done.error !== '') throw new Error('completed workflow must not carry an error');
    const twDone = toTaskWindowState(done).task;
    if (twDone.status !== 'completed' || twDone.completed !== 1 || twDone.pending !== 0) throw new Error('task window completion state mismatch');
    if (!events.includes('awaiting_confirmation:review-confirm') || !events.includes('completed:null')) throw new Error('listeners did not receive lifecycle events');
    if (!stubs.errors.length) {
      // no error expected on the success path
    } else {
      throw new Error('successful workflow should not record errors: ' + JSON.stringify(stubs.errors[0]));
    }
    if (!stubs.records.some(rec => rec.action === 'workflow_listing_published')) throw new Error('publish was not recorded in reports');
    if (!stubs.records.some(rec => rec.action === 'workflow_awaiting_confirmation')) throw new Error('review gate was not recorded in reports');
    if (!stubs.logs.some(l => l.scope === 'workflow')) throw new Error('workflow did not log');
    await expectReject(async () => service.confirmPublish({ confirmationToken: 'anything' }), 'CONFIRMATION_REQUIRED');
    await expectReject(async () => service.pause(), 'WORKFLOW_NOT_RUNNING');
    await expectReject(async () => service.stop(), 'WORKFLOW_NOT_RUNNING');
  } finally {
    service.shutdown();
    removeDir(tmp);
  }
});

r.test('pause and resume hold the workflow between steps without losing progress', async () => {
  const { service, driver, tmp } = makeService();
  try {
    driver.page.holdTitle = true;
    await service.start({ accountId: 'ACC-TEST', listing: listing() });
    await waitFor(() => !!driver.page.holdResolve, 4000, 'title fill to block');
    const paused = service.pause();
    if (paused.status !== 'paused') throw new Error('pause did not set paused status');
    if (paused.detail.indexOf('Paused by user') !== 0) throw new Error('pause detail missing');
    const pausedAgain = service.pause();
    if (pausedAgain.status !== 'paused') throw new Error('second pause should be idempotent');
    if (!toTaskWindowState(service.snapshot()).task.detail.includes('Paused by user')) throw new Error('task window state missing pause detail');
    driver.page.holdResolve();
    driver.page.holdResolve = null;
    await wait(400);
    const held = service.snapshot();
    if (held.status !== 'paused') throw new Error('workflow left paused state while blocked at checkpoint');
    if (driver.page.description !== '' || driver.page.price !== '') throw new Error('workflow kept filling fields while paused');
    if (driver.page.title !== 'Cordless Drill Kit') throw new Error('title fill did not finish after release');
    const resumed = service.resume();
    if (resumed.status !== 'running') throw new Error('resume did not set running status');
    await expectReject(() => service.resume(), 'WORKFLOW_NOT_PAUSED');
    const awaiting = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'awaiting_confirmation' ? snap : null;
    }, 6000, 'awaiting_confirmation after resume');
    if (driver.page.publishClicks !== 0) throw new Error('publish clicked before confirmation');
    service.declinePublish({ confirmationToken: awaiting.confirmation.token });
    const stopped = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'stopped' ? snap : null;
    }, 4000, 'stopped after decline');
    if (stopped.results.length !== 1 || stopped.results[0].status !== 'declined') throw new Error('declined result missing');
    if (stopped.completedTasks !== 0 || stopped.pendingTasks !== 1) throw new Error('declined run must not count as completed');
    if (driver.page.publishClicks !== 0) throw new Error('declined listing was published');
  } finally {
    service.shutdown();
    removeDir(tmp);
  }
});

r.test('stop cancels a run waiting for confirmation and publishes nothing', async () => {
  const { service, driver, tmp } = makeService();
  try {
    await service.start({ accountId: 'ACC-TEST', listings: [listing(), listing({ title: 'Second Item', price: '10' })] });
    const awaiting = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'awaiting_confirmation' ? snap : null;
    }, 6000, 'first listing review');
    if (awaiting.listingNumber !== 1 || awaiting.listingTotal !== 2) throw new Error('listing numbering wrong');
    service.stop();
    const stopped = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'stopped' ? snap : null;
    }, 4000, 'stopped');
    if (stopped.confirmation !== null) throw new Error('stop must clear confirmation');
    if (stopped.completedTasks !== 0 || stopped.pendingTasks !== 2) throw new Error('stop counters wrong');
    if (stopped.error !== '') throw new Error('user stop should not be reported as an error');
    if (typeof stopped.progress !== 'number') throw new Error('progress missing');
    if (driver.page.publishClicks !== 0) throw new Error('stopped run published a listing');
    if (driver.page.fillLog.includes('publish')) throw new Error('publish step ran after stop');
  } finally {
    service.shutdown();
    removeDir(tmp);
  }
});

r.test('multiple listings advance counters and keep account isolation between runs', async () => {
  const { service, driver, tmp } = makeService();
  try {
    await service.start({ accountId: 'ACC-TEST', listings: [listing(), listing({ title: 'Second Item', category: 'Electronics', price: '20.00', condition: 'New' })] });
    const first = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'awaiting_confirmation' ? snap : null;
    }, 6000, 'listing 1 review');
    if (first.listingNumber !== 1 || first.listingTotal !== 2 || first.pendingTasks !== 2) throw new Error('first listing counters wrong');
    service.confirmPublish({ confirmationToken: first.confirmation.token });
    const second = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'awaiting_confirmation' && snap.listingNumber === 2 ? snap : null;
    }, 6000, 'listing 2 review');
    if (second.completedTasks !== 1 || second.pendingTasks !== 1) throw new Error('second listing counters wrong');
    if (driver.page.publishClicks !== 1) throw new Error('only the first listing should be published so far');
    const twSecond = toTaskWindowState(second).task;
    if (twSecond.listingNumber !== '2 of 2' || twSecond.completed !== 1 || twSecond.pending !== 1) throw new Error('task window state wrong for second listing: ' + JSON.stringify(twSecond));
    if (driver.page.title !== 'Second Item' || driver.page.category !== 'Electronics' || driver.page.condition !== 'New') throw new Error('second listing values were not entered');
    service.confirmPublish({ confirmationToken: second.confirmation.token });
    const done = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'completed' ? snap : null;
    }, 6000, 'two listings completed');
    if (done.completedTasks !== 2 || done.pendingTasks !== 0 || done.results.length !== 2) throw new Error('two listing completion counters wrong');
    if (!done.results.every(item => item.status === 'published')) throw new Error('not all results are published');

    driver.page.publishClicks = 0;
    await service.start({ accountId: 'ACC-OTHER', listing: listing({ title: 'Other Account Item' }) });
    const other = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'awaiting_confirmation' ? snap : null;
    }, 6000, 'other account review');
    if (driver.page.accountId !== 'ACC-OTHER') throw new Error('second run used the wrong account partition');
    if (!other.browserStatus.includes('ACC-OTHER') || other.browserStatus.includes('ACC-TEST')) throw new Error('browser status leaked another account id: ' + other.browserStatus);
    if (other.accountId !== 'ACC-OTHER' || other.accountName !== 'Other Store') throw new Error('account name not isolated');
    service.declinePublish({ confirmationToken: other.confirmation.token });
    await waitFor(() => service.snapshot().status === 'stopped', 4000, 'other run stopped');
    if (driver.page.publishClicks !== 0) throw new Error('other account listing was published without confirmation');
  } finally {
    service.shutdown();
    removeDir(tmp);
  }
});

r.test('sign-in required, blocked navigation and browser failures produce honest errors', async () => {
  const { service, driver, stubs, tmp } = makeService();
  try {
    driver.page.mode = 'login';
    await service.start({ accountId: 'ACC-TEST', listing: listing() });
    const loginErr = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'error' ? snap : null;
    }, 5000, 'sign-in error');
    if (!/sign-in is required/i.test(loginErr.error)) throw new Error('sign-in error message missing: ' + loginErr.error);
    if (loginErr.completedTasks !== 0 || driver.page.publishClicks !== 0) throw new Error('login failure must not count/publish');
    const twLogin = toTaskWindowState(loginErr).task;
    if (twLogin.active !== true || twLogin.status !== 'error' || !/sign-in is required/i.test(twLogin.error)) throw new Error('task window error state missing');
    if (!stubs.errors.some(e => e.source === 'listing-workflow' && e.action === 'workflow_failed')) throw new Error('workflow failure was not recorded in error reports');
    if (!stubs.logs.some(l => l.level === 'error' && l.scope === 'workflow')) throw new Error('workflow failure was not logged');

    driver.page = createFakePage();
    driver.page.mode = 'open-fail';
    await service.start({ accountId: 'ACC-TEST', listing: listing() });
    const openErr = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'error' ? snap : null;
    }, 5000, 'open failure');
    if (!/could not open the create-listing page/i.test(openErr.error) || !openErr.error.includes('fixture navigation failure')) throw new Error('open failure message wrong: ' + openErr.error);
    if (driver.page.publishClicks !== 0) throw new Error('failed open must not publish');

    driver.page = createFakePage();
    driver.page.mode = 'browser-error';
    await service.start({ accountId: 'ACC-TEST', listing: listing() });
    const browserErr = await waitFor(() => {
      const snap = service.snapshot();
      return snap.status === 'error' ? snap : null;
    }, 5000, 'browser error');
    if (!/browser panel reported an error/i.test(browserErr.error)) throw new Error('browser error message wrong: ' + browserErr.error);
  } finally {
    service.shutdown();
    removeDir(tmp);
  }
});

r.test('publish failures and unverified publishes are never recorded as successful', async () => {
  const { service, driver, stubs, tmp } = makeService({ timeouts: { page: 700, draft: 500, publish: 350 } });
  try {
    driver.page.mode = 'publish-fail';
    await service.start({ accountId: 'ACC-TEST', listing: listing() });
    let snap = await waitFor(() => {
      const s = service.snapshot();
      return s.status === 'awaiting_confirmation' ? s : null;
    }, 6000, 'review before publish failure');
    service.confirmPublish({ confirmationToken: snap.confirmation.token });
    const failed = await waitFor(() => {
      const s = service.snapshot();
      return s.status === 'error' ? s : null;
    }, 5000, 'publish failure');
    if (!/did not publish the listing/i.test(failed.error)) throw new Error('publish failure message wrong: ' + failed.error);
    if (failed.completedTasks !== 0 || failed.pendingTasks !== 1 || failed.lastPublished !== null) throw new Error('failed publish must not count as completed');
    if (failed.results.length !== 0) throw new Error('failed publish must not add a published result');
    if (driver.page.publishClicks !== 1) throw new Error('publish button should have been attempted once');
    if (!stubs.errors.some(e => /did not publish/i.test(e.message))) throw new Error('publish failure not recorded');

    driver.page = createFakePage();
    driver.page.mode = 'publish-pending';
    await service.start({ accountId: 'ACC-TEST', listing: listing() });
    snap = await waitFor(() => {
      const s = service.snapshot();
      return s.status === 'awaiting_confirmation' ? s : null;
    }, 6000, 'review before unverified publish');
    service.confirmPublish({ confirmationToken: snap.confirmation.token });
    const unverified = await waitFor(() => {
      const s = service.snapshot();
      return s.status === 'error' ? s : null;
    }, 5000, 'unverified publish');
    if (!/did not confirm the listing was published/i.test(unverified.error)) throw new Error('unverified publish message wrong: ' + unverified.error);
    if (unverified.completedTasks !== 0 || unverified.lastPublished !== null || unverified.results.length !== 0) throw new Error('unverified publish must not count as completed');
    if (unverified.completedSteps !== 9) throw new Error('step 10 must not be marked complete when publish is unverified: ' + unverified.completedSteps);

    driver.page = createFakePage();
    driver.page.mode = 'no-publish';
    await service.start({ accountId: 'ACC-TEST', listing: listing() });
    snap = await waitFor(() => {
      const s = service.snapshot();
      return s.status === 'awaiting_confirmation' ? s : null;
    }, 6000, 'review before missing publish button');
    service.declinePublish({ confirmationToken: snap.confirmation.token });
    await waitFor(() => service.snapshot().status === 'stopped', 4000, 'decline on missing publish');
  } finally {
    service.shutdown();
    removeDir(tmp);
  }
});

r.test('draft, picture and form errors stop the workflow with explicit messages', async () => {
  const cases = [
    { mode: 'draft-fail', pattern: /error while saving the draft/i, timeout: false },
    { mode: 'draft-pending', pattern: /did not confirm the draft was saved/i, timeout: true },
    { mode: 'no-draft-button', pattern: /could not find the save draft button/i, timeout: false },
    { mode: 'no-file-input', pattern: /could not find the picture upload field/i, timeout: false },
    { mode: 'attach-mismatch', pattern: /picture/i, timeout: true },
    { mode: 'no-continue', pattern: /could not find the continue button/i, timeout: false }
  ];
  const { service, driver, stubs, tmp } = makeService({ timeouts: { page: 450, draft: 350, publish: 350 } });
  try {
    for (const item of cases) {
      driver.page = createFakePage();
      driver.page.mode = item.mode;
      await service.start({ accountId: 'ACC-TEST', listing: listing() });
      const failed = await waitFor(() => {
        const s = service.snapshot();
        return s.status === 'error' ? s : null;
      }, 5000, 'error for mode ' + item.mode);
      if (!item.pattern.test(failed.error)) throw new Error('mode ' + item.mode + ' produced unexpected error: ' + failed.error);
      if (failed.completedTasks !== 0 || failed.pendingTasks !== 1) throw new Error('mode ' + item.mode + ' counters wrong');
      if (driver.page.publishClicks !== 0) throw new Error('mode ' + item.mode + ' must never publish');
      const tw = toTaskWindowState(failed).task;
      if (tw.status !== 'error' || tw.error !== failed.error) throw new Error('mode ' + item.mode + ' task window state mismatch');
    }
    if (stubs.errors.length !== cases.length) throw new Error('expected ' + cases.length + ' recorded errors, got ' + stubs.errors.length);
    if (!stubs.errors.some(e => /did not accept the entered value|could not be attached|Expected 1 picture/i.test(e.message) || /picture/i.test(e.message))) {
      throw new Error('attach mismatch error was not recorded');
    }
  } finally {
    service.shutdown();
    removeDir(tmp);
  }
});

r.test('browser status labels and task window mapping are stable', async () => {
  if (browserStatusLabel(null, 'ACC') !== 'Not started') throw new Error('null browser label wrong');
  if (browserStatusLabel({ status: 'not_started' }, 'ACC') !== 'Not started') throw new Error('not_started label wrong');
  if (!browserStatusLabel({ status: 'ready', url: 'https://www.facebook.com/marketplace/create/item' }, 'ACC').startsWith('Connected')) throw new Error('ready label wrong');
  if (!browserStatusLabel({ status: 'sign_in_required' }, 'ACC').includes('Sign-in required')) throw new Error('sign_in_required label wrong');
  if (!browserStatusLabel({ status: 'blocked', error: 'x' }, 'ACC').includes('blocked')) throw new Error('blocked label wrong');
  if (!browserStatusLabel({ status: 'error', error: 'boom' }, 'ACC').includes('boom')) throw new Error('error label wrong');
  const mapped = toTaskWindowState({
    active: true, status: 'publishing', taskName: TASK_NAME, listingNumber: 2, listingTotal: 3,
    browserStatus: 'Connected', stage: 'Publishing listing', completedTasks: 1, pendingTasks: 2,
    progress: 55, detail: 'Publishing…', error: ''
  }).task;
  if (mapped.status !== 'running' || mapped.listingNumber !== '2 of 3' || mapped.completed !== 1 || mapped.pending !== 2) throw new Error('toTaskWindowState mapping wrong');
  if (toTaskWindowState(null).task.active !== false || toTaskWindowState(null).task.status !== 'idle') throw new Error('null mapping wrong');
  const idle = toTaskWindowState({ active: false, status: 'idle', taskName: TASK_NAME }).task;
  if (idle.active !== false || idle.listingNumber !== '' || idle.completed !== 0) throw new Error('idle mapping wrong');
});

r.run();
