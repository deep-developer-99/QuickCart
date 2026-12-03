const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { TextEncoder } = require('node:util');

const ROOT = path.resolve(__dirname, '..');
const collection = JSON.parse(fs.readFileSync(path.join(ROOT, 'QuickCart-Admin-Bulk-Subcategories.postman_collection.json'), 'utf8'));
const environmentTemplate = JSON.parse(fs.readFileSync(path.join(ROOT, 'QuickCart-Local.postman_environment.json'), 'utf8'));
const runnerData = JSON.parse(fs.readFileSync(path.join(ROOT, 'category-subcategory-runner-data.json'), 'utf8'));
const catalogReview = JSON.parse(fs.readFileSync(path.join(ROOT, 'category-subcategory-catalog-review.json'), 'utf8'));
const createFolder = collection.item.find((item) => item.name === 'Collection Runner - Create All Approved Subcategories');
const dryFolder = collection.item.find((item) => item.name === 'Collection Runner - Dry Run All Categories');
const request = (name) => createFolder.item.find((item) => item.name === name);
const script = (itemName, eventName) => request(itemName).event.find((event) => event.listen === eventName).script.exec.join('\n');


function findUnbracedControlFlowErrors(source) {
  const pattern = /if\s*\([^)]*\)\s*(?:pm\.execution\.(?:skipRequest|setNextRequest)\([^)]*\)|postman\.setNextRequest\([^)]*\));\s*throw\s+new\s+Error/g;
  return [...source.matchAll(pattern)].map((match) => ({ text: match[0] }));
}


function makeRuntime({ row, index = 0, children, mainCategories, response, requestError = false, approval = 'APPROVE', environmentValues }) {
  const values = environmentValues || Object.fromEntries(environmentTemplate.values.map((value) => [value.key, value.value]));
  values.adminToken = 'mock-token';
  if (!environmentValues) { values.catalogCreationApproved = approval; values.runnerCreateStop = 'false'; }
  const tests = [];
  const sentRequests = [];
  const requestBody = { mode: 'raw', raw: '', update(value) { this.mode = value.mode; this.raw = value.raw; } };
  const routing = { next: undefined, skipped: false };
  const logs = [];
  const pm = {
    info: { iteration: index, iterationCount: runnerData.length },
    iterationData: { get: (key) => row[key] },
    environment: {
      get: (key) => values[key],
      set: (key, value) => { values[key] = String(value); },
    },
    response: { code: response?.code ?? 200, json: () => response?.body ?? { success: true, data: mainCategories } },
    request: { body: requestBody },
    test: (name, fn) => {
      try { fn(); tests.push({ name, passed: true }); }
      catch (error) { tests.push({ name, passed: false, error }); }
    },
    expect: (actual) => ({ to: { eql: (expected) => assert.deepEqual(actual, expected) } }),
    sendRequest: async (config) => {
      sentRequests.push(config);
      if (requestError) throw new Error('mock network error');
      const url = config.url;
      if (url.includes('/api/admin/categories')) return { code: 200, json: () => ({ success: true, data: mainCategories }) };
      if (url.includes('/api/categories/catalog')) return { code: 200, json: () => ({ success: true, data: mainCategories }) };
      const parent = new URL(url).searchParams.get('parentCategory');
      const records = children.get(parent) || [];
      if (url.includes('isActive=true')) {
        const data = records.filter((item) => item.isActive === true);
        return { code: 200, json: () => ({ success: true, data, totalSubcategories: data.length, pagination: { totalItems: data.length } }) };
      }
      if (url.includes('isActive=false')) {
        const data = records.filter((item) => item.isActive === false);
        return { code: 200, json: () => ({ success: true, data, totalSubcategories: data.length, pagination: { totalItems: data.length } }) };
      }
      return { code: 200, json: () => ({ success: true, data: records, totalSubcategories: records.length, pagination: { totalItems: records.length } }) };
    },
    execution: {
      setNextRequest: (next) => { routing.next = next; },
      skipRequest: () => { routing.skipped = true; },
    },
  };
  const ctx = { pm, console: { log(...args) { logs.push(args.join(' ')); }, error(...args) { logs.push(args.join(' ')); } }, crypto: webcrypto, TextEncoder, URL, encodeURIComponent, JSON, Number, String, Array, Object, Set, Error, Promise, Uint8Array };
  return { ctx, values, tests, sentRequests, routing, logs };
}

async function runScript(code, runtime) {
  return await vm.runInNewContext(`(async()=>{${code}\n})()`, runtime.ctx, { timeout: 3000 });
}

function mockMainCategories() {
  return catalogReview.catalog.map((category) => ({ _id: category.id, name: category.name, isActive: true }));
}
function mockExistingChildren() {
  const map = new Map();
  for (const category of catalogReview.catalog) {
    map.set(category.id, category.existing.map((item) => ({ _id: item.id, name: item.name, isActive: item.isActive, parentCategory: { _id: category.id, name: category.name } })));
  }
  return map;
}
function rowFor(index, bodyText) {
  const original = runnerData[index];
  return { ...original, bulkSubcategoryBody: bodyText ?? original.bulkSubcategoryBody };
}
function proposedResponse(body) {
  return { success: true, summary: { requested: body.subcategories.length, created: 0, skipped: 0, failed: 0 }, results: { created: [], skipped: [], failed: [], proposed: body.subcategories.map((item) => ({ ...item, normalizedName: item.name.toLowerCase() })) } };
}
function createdResponse(body) {
  return { success: true, summary: { requested: body.subcategories.length, created: body.subcategories.length, skipped: 0, failed: 0 }, results: { created: body.subcategories.map((item, index) => ({ name: item.name, id: `${index}`.padStart(24, '0') })), skipped: [], failed: [] } };
}
async function preparePreflight(index, options = {}) {
  const row = rowFor(index, options.bodyText);
  const children = options.children || mockExistingChildren();
  const runtime = makeRuntime({ row, index, children, mainCategories: options.mainCategories || mockMainCategories(), approval: options.approval ?? 'APPROVE', environmentValues: options.environmentValues });
  try { await runScript(script('Runner: Preflight Counts and Parent (Create Workflow)', 'prerequest'), runtime); } catch (error) { runtime.preflightRequestError = error; return { runtime, row, children }; }
  if (runtime.routing.skipped) return { runtime, row, children };
  runtime.ctx.pm.response = { code: 200, json: () => ({ success: true, data: options.mainCategories || mockMainCategories() }) };
  try { await runScript(script('Runner: Preflight Counts and Parent (Create Workflow)', 'test'), runtime); }
  catch (error) { runtime.preflightError = error; }
  return { runtime, row, children };
}

function appendProposed(children, row) {
  const body = JSON.parse(row.bulkSubcategoryBody);
  const old = children.get(body.parentCategory) || [];
  children.set(body.parentCategory, old.concat(body.subcategories.map((item, i) => ({ _id: `${i + 1}`.padStart(24, '0'), ...item, parentCategory: { _id: body.parentCategory } }))));
}

test('no Postman script has an unbraced conditional immediately followed by an unconditional throw', () => {
  const errors = [];
  function inspect(items) { for (const item of items) { for (const event of item.event || []) errors.push(...findUnbracedControlFlowErrors(event.script.exec.join('\n')).map((x) => ({ item: item.name, event: event.listen, ...x }))); if (item.item) inspect(item.item); } }
  inspect(collection.item);
  assert.deepEqual(errors, []);
});

test('collection has separate folders and bodies are assigned from validated state', () => {
  assert.equal(dryFolder.item.some((item) => item.request.url.raw.endsWith('/api/admin/subcategories/bulk')), false);
  assert.equal(request('Runner: Fresh Dry-Run (Create Workflow)').request.body.raw, '');
  assert.equal(request('Runner: Create This Iteration (Gated)').request.body.raw, '');
  assert.equal(environmentTemplate.values.find((item) => item.key === 'catalogCreationApproved').value, '');
});

test('valid iteration and live counts pass preflight; compact and formatted strings stay exact', async () => {
  for (const index of [0, 1]) {
    const compact = runnerData[index].bulkSubcategoryBody;
    const formatted = JSON.stringify(JSON.parse(compact), null, 2);
    const { runtime, row } = await preparePreflight(index, { bodyText: index === 0 ? compact : formatted });
    assert.equal(runtime.preflightError, undefined);
    assert.equal(runtime.values.iterationPreflightPassed, 'true');
    assert.equal(runtime.values.runnerValidatedBody, index === 0 ? compact : formatted);
    assert.equal(runtime.values.iterationBodyHash.length, 64);
    assert.equal(runtime.values.iterationBodyHash, await (async () => {
      const digest = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(row.bulkSubcategoryBody));
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    })());
  }
});

test('invalid body, incorrect parent, and changed live counts are blocked', async () => {
  const valid = JSON.parse(runnerData[0].bulkSubcategoryBody);
  const badParent = JSON.stringify({ ...valid, parentCategory: '000000000000000000000000' });
  const badParentRun = await preparePreflight(0, { bodyText: badParent });
  assert.equal(badParentRun.runtime.routing.skipped, true);
  const invalidRun = await preparePreflight(0, { bodyText: '{broken' });
  assert.equal(invalidRun.runtime.routing.skipped, true);
  const changed = mockExistingChildren(); changed.set(runnerData[0].parentCategoryId, [{ _id: 'new', isActive: true }]);
  const changedRun = await preparePreflight(0, { children: changed });
  assert.ok(changedRun.runtime.preflightError || changedRun.runtime.values.runnerCreateStop === 'true');
  assert.notEqual(changedRun.runtime.routing.next, 'Runner: Fresh Dry-Run (Create Workflow)');
});

test('missing or incorrect explicit approval prevents the workflow', async () => {
  for (const approval of ['', 'approved', 'YES']) {
    const run = await preparePreflight(0, { approval });
    assert.equal(run.runtime.routing.skipped, true);
    assert.equal(run.runtime.values.runnerCreateStop, 'true');
  }
});

test('clean fresh dry-run passes; unexpected skipped/failed rows do not', async () => {
  const { runtime } = await preparePreflight(0);
  const body = JSON.parse(runtime.values.runnerValidatedBody);
  runtime.ctx.pm.response = { code: 200, json: () => proposedResponse(body) };
  runtime.ctx.pm.iterationData.get = (key) => key === 'runnerValidatedBody' ? 'ATTACKER_OVERRIDE' : runnerData[0][key];
  await runScript(script('Runner: Fresh Dry-Run (Create Workflow)', 'prerequest'), runtime);
  assert.equal(runtime.ctx.pm.request.body.raw, runtime.values.runnerValidatedBody);
  await runScript(script('Runner: Fresh Dry-Run (Create Workflow)', 'test'), runtime);
  assert.equal(runtime.values.iterationDryRunPassed, 'true');
  assert.equal(runtime.routing.next, 'Runner: Create This Iteration (Gated)');

  const failedRun = await preparePreflight(0);
  const bad = proposedResponse(JSON.parse(failedRun.runtime.values.runnerValidatedBody));
  bad.summary.skipped = 1; bad.results.skipped.push({ name: 'unexpected', reason: 'duplicate' });
  failedRun.runtime.ctx.pm.response = { code: 200, json: () => bad };
  await runScript(script('Runner: Fresh Dry-Run (Create Workflow)', 'prerequest'), failedRun.runtime);
  await assert.rejects(runScript(script('Runner: Fresh Dry-Run (Create Workflow)', 'test'), failedRun.runtime));
  assert.equal(failedRun.runtime.values.runnerCreateStop, 'true');
  assert.notEqual(failedRun.runtime.routing.next, 'Runner: Create This Iteration (Gated)');
});

test('approval and exact current body required; formatted body remains valid when it is the approved representation', async () => {
  const { runtime } = await preparePreflight(0);
  const raw = runtime.values.runnerValidatedBody;
  runtime.values.iterationPreflightPassed = 'true';
  runtime.values.iterationDryRunPassed = 'true';
  runtime.values.iterationApproval = 'APPROVE';
  runtime.values.iterationDryRunParentCategoryId = runtime.values.iterationParentCategoryId;
  runtime.values.iterationDryRunDataIndex = '0';
  runtime.values.iterationApprovedBodyHash = runtime.values.iterationBodyHash;
  runtime.values.dryRunValidatedBody = raw;
  const gateHash = await (async () => { const h = await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(raw)); return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join(''); })();
  for (const key of ['runnerCreateStop','catalogCreationApproved','iterationPreflightPassed','iterationDryRunPassed','iterationApproval','iterationDryRunParentCategoryId','iterationParentCategoryId','iterationDryRunDataIndex','iterationDataIndex','iterationApprovedBodyHash','iterationBodyHash','dryRunValidatedBody','parentCategoryId']) assert.ok(runtime.values[key] !== undefined, key);
  assert.equal(gateHash, runtime.values.iterationBodyHash);
  runtime.ctx.pm.iterationData.get = (key) => key === 'runnerValidatedBody' ? 'ATTACKER_OVERRIDE' : runnerData[0][key];
  await runScript(script('Runner: Create This Iteration (Gated)', 'prerequest'), runtime);
  assert.equal(runtime.ctx.pm.request.body.raw, runtime.values.runnerValidatedBody);
  assert.equal(runtime.values.runnerCreateStop, 'true');

  const changed = await preparePreflight(0);
  Object.assign(changed.runtime.values, runtime.values, { runnerCreateStop: 'false', runnerValidatedBody: raw + ' ' });
  await assert.rejects(runScript(script('Runner: Create This Iteration (Gated)', 'prerequest'), changed.runtime));
  assert.equal(changed.runtime.routing.skipped, true);
  assert.equal(changed.runtime.values.runnerCreateStop, 'true');
});


test('missing or wrong approval is rejected at the actual create request gate', async () => {
  const { runtime } = await preparePreflight(0);
  const raw = runtime.values.runnerValidatedBody;
  runtime.values.iterationPreflightPassed = 'true'; runtime.values.iterationDryRunPassed = 'true'; runtime.values.iterationApproval = 'APPROVE';
  runtime.values.iterationDryRunParentCategoryId = runtime.values.iterationParentCategoryId; runtime.values.iterationDryRunDataIndex = '0';
  runtime.values.iterationApprovedBodyHash = runtime.values.iterationBodyHash; runtime.values.dryRunValidatedBody = raw;
  runtime.values.catalogCreationApproved = 'APPROVED';
  await assert.rejects(runScript(script('Runner: Create This Iteration (Gated)', 'prerequest'), runtime));
  assert.equal(runtime.routing.skipped, true); assert.equal(runtime.values.runnerCreateStop, 'true');
});

test('successful create keeps safety lock until post-create verification completes', async () => {
  const { runtime, row, children } = await preparePreflight(0);
  const body = JSON.parse(runtime.values.runnerValidatedBody);
  runtime.values.iterationPreflightPassed = 'true'; runtime.values.iterationDryRunPassed = 'true'; runtime.values.iterationApproval = 'APPROVE'; runtime.values.iterationDryRunParentCategoryId = body.parentCategory; runtime.values.iterationDryRunDataIndex = '0'; runtime.values.iterationApprovedBodyHash = runtime.values.iterationBodyHash; runtime.values.dryRunValidatedBody = runtime.values.runnerValidatedBody;
  await runScript(script('Runner: Create This Iteration (Gated)', 'prerequest'), runtime);
  runtime.ctx.pm.response = { code: 201, json: () => createdResponse(body) };
  appendProposed(children, row);
  await runScript(script('Runner: Create This Iteration (Gated)', 'test'), runtime);
  assert.equal(runtime.values.runnerCreateStop, 'true');
  assert.equal(runtime.values.iterationCreationResponseVerified, 'true');
  await runScript(script('Runner: Verify Created Category (Create Workflow)', 'prerequest'), runtime);
  runtime.ctx.pm.response = { code: 200, json: () => ({ success: true, data: mockMainCategories().map((parent) => ({ ...parent, subcategories: children.get(parent._id) || [] })) }) };
  runtime.ctx.pm.sendRequest = async (config) => {
    runtime.sentRequests.push(config);
    const url = config.url, parent = new URL(url).searchParams.get('parentCategory'), list = children.get(parent) || [];
    if (url.includes('/api/categories/catalog')) return { code: 200, json: () => ({ success: true, data: mockMainCategories() }) };
    const selected = url.includes('isActive=true') ? list.filter((x) => x.isActive) : url.includes('isActive=false') ? list.filter((x) => !x.isActive) : list;
    return { code: 200, json: () => ({ success: true, data: selected, totalSubcategories: selected.length, pagination: { totalItems: selected.length } }) };
  };
  await runScript(script('Runner: Verify Created Category (Create Workflow)', 'test'), runtime);
  assert.equal(runtime.values.runnerCreateStop, 'false');
  assert.equal(JSON.parse(runtime.values.runnerCreateSummaries)[0].finalVerified, true);
});

test('partial creation and uncertain transport outcomes retain lock and stop later batches', async () => {
  const { runtime } = await preparePreflight(0);
  const body = JSON.parse(runtime.values.runnerValidatedBody);
  runtime.values.runnerCreateStop = 'true'; runtime.values.iterationCreationResponseVerified = 'false';
  await assert.rejects(runScript(script('Runner: Verify Created Category (Create Workflow)', 'prerequest'), runtime));
  assert.equal(runtime.routing.skipped, true);
  assert.equal(runtime.values.runnerCreateStop, 'true');
  const nextRow = makeRuntime({ row: runnerData[1], index: 1, children: mockExistingChildren(), mainCategories: mockMainCategories(), environmentValues: runtime.values });
  await assert.rejects(runScript(script('Runner: Preflight Counts and Parent (Create Workflow)', 'prerequest'), nextRow));
  assert.equal(nextRow.routing.skipped, true, 'persistent lock prevents the next data iteration from writing');

  const partial = await preparePreflight(0);
  const part = createdResponse(JSON.parse(partial.runtime.values.runnerValidatedBody));
  part.summary.created -= 1; part.summary.failed = 1; part.results.created.pop(); part.results.failed.push({ name: 'partial', reason: 'mock failure' });
  partial.runtime.values.iterationPreflightPassed = 'true'; partial.runtime.values.iterationDryRunPassed = 'true'; partial.runtime.values.iterationApproval = 'APPROVE'; partial.runtime.values.iterationDryRunParentCategoryId = body.parentCategory; partial.runtime.values.iterationDryRunDataIndex = '0'; partial.runtime.values.iterationApprovedBodyHash = partial.runtime.values.iterationBodyHash; partial.runtime.values.dryRunValidatedBody = partial.runtime.values.runnerValidatedBody;
  await runScript(script('Runner: Create This Iteration (Gated)', 'prerequest'), partial.runtime);
  partial.runtime.ctx.pm.response = { code: 207, json: () => part };
  await assert.rejects(runScript(script('Runner: Create This Iteration (Gated)', 'test'), partial.runtime));
  assert.equal(partial.runtime.values.runnerCreateStop, 'true');
  assert.equal(partial.runtime.values.iterationCreationResponseVerified, 'false');
});

test('all 20 valid mocked iterations complete with final count and relationship summaries', async () => {
  const children = mockExistingChildren();
  let totalCreated = 0;
  let environmentValues;
  let finalRuntime;
  for (let index = 0; index < runnerData.length; index += 1) {
    const { runtime, row } = await preparePreflight(index, { children, environmentValues });
    environmentValues = runtime.values;
    finalRuntime = runtime;
    assert.equal(runtime.preflightError, undefined, `preflight ${index}`);
    const body = JSON.parse(runtime.values.runnerValidatedBody);
    runtime.ctx.pm.response = { code: 200, json: () => proposedResponse(body) };
    await runScript(script('Runner: Fresh Dry-Run (Create Workflow)', 'prerequest'), runtime);
    await runScript(script('Runner: Fresh Dry-Run (Create Workflow)', 'test'), runtime);
    assert.equal(runtime.values.iterationDryRunPassed, 'true', `dry-run ${index}`);
    await runScript(script('Runner: Create This Iteration (Gated)', 'prerequest'), runtime);
    runtime.ctx.pm.response = { code: 201, json: () => createdResponse(body) };
    appendProposed(children, row);
    await runScript(script('Runner: Create This Iteration (Gated)', 'test'), runtime);
    assert.equal(runtime.values.runnerCreateStop, 'true', `write lock ${index}`);
    await runScript(script('Runner: Verify Created Category (Create Workflow)', 'prerequest'), runtime);
    runtime.ctx.pm.response = { code: 200, json: () => ({ success: true, data: mockMainCategories().map((parent) => ({ ...parent, subcategories: children.get(parent._id) || [] })) }) };
    runtime.ctx.pm.sendRequest = async (config) => {
      runtime.sentRequests.push(config);
      const url = config.url, parent = new URL(url).searchParams.get('parentCategory'), list = children.get(parent) || [];
      if (url.includes('/api/categories/catalog')) return { code: 200, json: () => ({ success: true, data: mockMainCategories() }) };
      const selected = url.includes('isActive=true') ? list.filter((x) => x.isActive) : url.includes('isActive=false') ? list.filter((x) => !x.isActive) : list;
      return { code: 200, json: () => ({ success: true, data: selected, totalSubcategories: selected.length, pagination: { totalItems: selected.length } }) };
    };
    await runScript(script('Runner: Verify Created Category (Create Workflow)', 'test'), runtime);
    assert.equal(runtime.values.runnerCreateStop, 'false', `verification ${index}`);
    totalCreated += body.subcategories.length;
  }
  assert.equal(totalCreated, 150);
  const rows = JSON.parse(finalRuntime.values.runnerCreateSummaries);
  assert.equal(rows.length, 20);
  assert.ok(finalRuntime.logs.some((line) => line.includes('QUICKCART_CREATE_ALL_CATEGORIES_SUMMARY') && line.includes('\"createdEntries\":150') && line.includes('\"verifiedCategories\":20')));
});
