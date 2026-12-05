import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import express from 'express';
import {administratorAuth, localRequest} from './admin-auth.mjs';
import {openDatabase} from './database.mjs';
import {fileProposalRoutes, fileProposalService} from './file-proposals.mjs';
import {createProjectFile, supportsProjectFileCreate} from './project-file-create.mjs';
import {projectRegistry} from './projects.mjs';

test('Windows native creation gates publication, preserves incumbents and refuses to leave the pinned root', {
  skip: !supportsProjectFileCreate,
}, async t => {
  const workspace = realpathSync(process.cwd());
  const scratch = mkdtempSync(path.join(workspace, '.native-create-test-'));
  const root = path.join(scratch, 'Selected project');
  const parent = path.join(root, 'sub');
  const outside = path.join(scratch, 'outside');
  const stagingRoot = path.join(scratch, '.nexus');
  mkdirSync(parent, {recursive: true});
  mkdirSync(outside);
  mkdirSync(stagingRoot);
  t.after(() => {
    assert.equal(path.dirname(realpathSync(scratch)), workspace);
    rmSync(scratch, {recursive: true, force: true, maxRetries: 4});
  });
  const identity = file => {
    const stats = statSync(file, {bigint: true});
    return `${stats.dev}:${stats.ino}`;
  };
  const postimage = '\ufeffTesting successful\r\n✓';
  const ancestors = [identity(root), identity(parent)];
  const proposal = (file, binding = ancestors) => ({
    project: {root}, path: file, binding: {ancestors: binding}, postimage,
    afterHash: createHash('sha256').update(postimage).digest('hex'), expiresAt: Date.now() + 25000,
  });
  const create = (approved, authorize, signal) => createProjectFile(approved, stagingRoot, authorize, signal);
  const denied = await create(proposal('sub/denied.txt'), () => false);
  assert.equal(denied, 'blocked');
  assert.deepEqual(readdirSync(parent), []);

  const created = await create(proposal('sub/test.txt'), phase => {
    assert.throws(() => renameSync(root, path.join(scratch, 'moved')));
    assert.throws(() => renameSync(parent, path.join(outside, 'sub')));
    if (phase === 'staged') {
      assert.ok(!existsSync(path.join(parent, 'test.txt')));
      assert.deepEqual(readdirSync(parent), []);
      assert.equal(readdirSync(stagingRoot).filter(name => name.startsWith('.nexus-create-')).length, 1);
    }
    return true;
  });
  assert.equal(created, 'created');
  assert.deepEqual(readFileSync(path.join(parent, 'test.txt')), Buffer.from(postimage));
  assert.deepEqual(readdirSync(parent), ['test.txt']);
  assert.equal(await create(proposal('sub/test.txt'), () => true), 'exists');
  assert.equal(readFileSync(path.join(parent, 'test.txt'), 'utf8'), postimage);

  assert.equal(await create(proposal('sub/race.txt'), phase => {
    if (phase === 'staged') writeFileSync(path.join(parent, 'race.txt'), 'incumbent');
    return true;
  }), 'exists');
  assert.equal(readFileSync(path.join(parent, 'race.txt'), 'utf8'), 'incumbent');

  assert.equal(await create(proposal('sub/revoked.txt'), phase => phase === 'ready'), 'blocked');
  assert.deepEqual(readdirSync(parent).sort(), ['race.txt', 'test.txt']);
  const controller = new AbortController();
  assert.equal(await create(proposal('sub/interrupted.txt'), phase => {
    if (phase === 'staged') controller.abort();
    return true;
  }, controller.signal), 'blocked');
  assert.ok(!existsSync(path.join(parent, 'interrupted.txt')));
  assert.deepEqual(readdirSync(stagingRoot), []);
  assert.equal(await create({...proposal('sub/tampered.txt'), postimage: 'tampered'}, () => true), 'blocked');
  assert.equal(await create(proposal('../outside/escape.txt'), () => true), 'blocked');
  assert.equal(await create(proposal('sub/command.ps1'), () => true), 'blocked');
  assert.deepEqual(readdirSync(outside), []);

  renameSync(parent, path.join(root, 'previous'));
  mkdirSync(parent);
  assert.equal(await create(proposal('sub/replaced.txt'), () => true), 'blocked');
  assert.deepEqual(readdirSync(parent), []);
  symlinkSync(outside, path.join(root, 'junction'), 'junction');
  assert.equal(await create(proposal('junction/escape.txt', [identity(root), identity(outside)]), () => true), 'blocked');
  assert.deepEqual(readdirSync(outside), []);
});

test('approval publishes the frozen new text file once through the authenticated review API', {
  skip: !supportsProjectFileCreate,
}, async t => {
  const workspace = realpathSync(process.cwd());
  const scratch = mkdtempSync(path.join(workspace, '.create-approval-test-'));
  const root = path.join(scratch, 'Fixture project');
  mkdirSync(root);
  const staging = path.join(scratch, '.nexus');
  const db = openDatabase(path.join(staging, 'fixture.sqlite'));
  const projects = projectRegistry(db);
  const project = await projects.add({name: 'Fixture project', root});
  await projects.select(project.id);
  const events = [];
  const audit = (action, id, info) => events.push({action, id, info});
  const auth = administratorAuth(db, audit);
  const service = fileProposalService(projects, audit, Date.now, staging);
  const app = express();
  app.use(localRequest, express.json());
  app.post('/setup', auth.setup);
  app.use('/file-proposals', auth.requireAdmin, fileProposalRoutes(service, auth));
  app.post('/fixture-proposal', auth.requireAdmin, async (req, res, next) => {
    try {
      res.json({id: await service.propose(req.body, project.id, () => auth.sessionBinding(req))});
    } catch (error) { next(error); }
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    assert.equal(path.dirname(realpathSync(scratch)), workspace);
    rmSync(scratch, {recursive: true, force: true, maxRetries: 4});
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  const request = (route, body, requestOrigin = origin) => fetch(origin + route, {
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: {Origin: requestOrigin, 'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})},
  });
  const setup = await request('/setup', {password: 'Disposable file approval password'});
  assert.equal(setup.status, 201);
  cookie = setup.headers.get('set-cookie').split(';')[0];
  async function propose(file, operation = 'create') {
    const {id} = await (await request('/fixture-proposal', {operation, path: file, content: 'Testing successful'})).json();
    const {proposals} = await (await request('/file-proposals')).json();
    return proposals.find(item => item.id === id);
  }
  const review = item => `/file-proposals/${item.id}/review`;
  const proposal = await propose('test.txt');
  assert.equal(proposal.canCreate, true);
  assert.ok(!existsSync(path.join(root, 'test.txt')));
  assert.equal((await request(review(proposal), {decision: 'create', digest: 'bad'})).status, 409);
  const decision = {decision: 'create', digest: proposal.digest};
  assert.equal((await request(review(proposal), decision, 'http://example.test')).status, 403);
  const response = await request(review(proposal), decision);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {state: 'created', path: 'test.txt'});
  assert.equal(readFileSync(path.join(root, 'test.txt'), 'utf8'), 'Testing successful');
  assert.equal((await request(review(proposal), decision)).status, 409);
  assert.deepEqual(events.filter(event => event.id === proposal.id).map(event => event.action),
    ['file-proposal-created', 'file-create-authorized', 'file-create-finished']);
  assert.ok(events.every(event => !JSON.stringify(event).includes('Testing successful')));

  const rejected = await propose('rejected.txt');
  assert.equal((await request(review(rejected), {decision: 'reject', digest: rejected.digest})).status, 204);
  assert.ok(!existsSync(path.join(root, 'rejected.txt')));
  const nonText = await propose('script.ps1');
  assert.equal(nonText.canCreate, false);
  assert.equal((await request(review(nonText), {decision: 'create', digest: nonText.digest})).status, 409);
  writeFileSync(path.join(root, 'existing.txt'), 'Original');
  const modify = await propose('existing.txt', 'modify');
  assert.equal(modify.canCreate, false);
  assert.equal((await request(review(modify), {decision: 'create', digest: modify.digest})).status, 409);
  assert.equal(readFileSync(path.join(root, 'existing.txt'), 'utf8'), 'Original');
});
