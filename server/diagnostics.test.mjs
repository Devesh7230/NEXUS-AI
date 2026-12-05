import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdirSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {createApi} from './api.mjs';
import {openDatabase} from './database.mjs';
import {diagnosticService} from './diagnostics.mjs';
import {projectRegistry} from './projects.mjs';
import {projectInspection} from './project-inspection.mjs';

function fixture() {
  const workspace = realpathSync(process.cwd());
  const root = mkdtempSync(path.join(workspace, '.diagnostic-test-'));
  return {root, cleanup() {
    assert.equal(path.dirname(realpathSync(root)), workspace);
    rmSync(root, {recursive: true, force: true});
  }};
}

test('diagnostic approval is one-use and bound to session, project, worker and exact proposal', async t => {
  const {root, cleanup} = fixture();
  const config = {databasePath: path.join(root, 'state.sqlite'), diagnosticWorkerHash: 'b'.repeat(64)};
  const db = openDatabase(config.databasePath);
  t.after(() => { db.close(); cleanup(); });
  const registry = projectRegistry(db);
  const makeProject = async name => {
    const directory = path.join(root, name);
    mkdirSync(directory);
    return registry.add({name, root: directory});
  };
  const first = await makeProject('first');
  const second = await makeProject('second');
  await registry.select(first.id);
  let clock = 123456;
  let session = {id: 'secret-session-id', expiresAt: clock + 300000};
  const getSession = () => session;
  const events = [];
  let launches = 0;
  let registered = true;
  const service = diagnosticService(db, config, registry, (...event) => events.push(event), {
    now: () => clock, verify: async () => registered ? 'verified.exe' : null,
    launch: async (_binary, operation, timeout, expires, options) => {
      launches++;
      assert.equal(operation, 'powershell-version');
      assert.equal(timeout, 10000);
      assert.equal(expires, clock + 120000);
      assert.ok(await options.canStart());
      assert.equal(options.sessionActive(), true);
      return {state: 'exited', exitCode: 0, durationMs: 17, truncated: false, stdout: '5.1', stderr: 'volatile fixture only'};
    },
  });
  const input = {operation: 'powershell-version', args: {}};
  await assert.rejects(service.propose({...input, command: 'arbitrary'}, getSession), {status: 400});
  await assert.rejects(service.propose({operation: 'powershell-version', args: {script: 'arbitrary'}}, getSession), {status: 400});
  await assert.rejects(service.propose({operation: '__proto__', args: {}}, getSession), {status: 400});
  const proposal = await service.propose(input, getSession);
  assert.equal(proposal.approvalRequired, true);
  assert.equal(proposal.project.id, first.id);
  assert.match(proposal.command, /PSVersion/);
  assert.ok(!JSON.stringify(proposal).includes(session.id));
  const approval = {digest: proposal.approvalDigest};
  await assert.rejects(service.approve(proposal.id, {digest: 'mismatch'}, getSession), {status: 409});
  await assert.rejects(service.approve(proposal.id, {...approval, command: 'different'}, getSession), {status: 409});
  await assert.rejects(service.approve(proposal.id, approval, () => ({...session, id: 'wrong'})), {status: 409});
  await registry.select(second.id);
  await assert.rejects(service.approve(proposal.id, approval, getSession), {status: 409});
  await assert.rejects(service.propose(input, getSession, first.id), {status: 409});
  await registry.select(first.id);
  registered = false;
  await assert.rejects(service.approve(proposal.id, approval, getSession), {status: 503});
  registered = true;
  assert.equal(launches, 0);
  const result = await service.approve(proposal.id, approval, getSession);
  assert.equal(result.stdout, '5.1');
  assert.equal(launches, 1);
  await assert.rejects(service.approve(proposal.id, approval, getSession), {status: 409});
  assert.ok(!JSON.stringify(await service.list(session)).includes('volatile fixture'));
  assert.ok(!JSON.stringify(events).includes('volatile fixture'));
  assert.deepEqual(events.map(event => event[0]), ['diagnostic-proposed', 'diagnostic-approved', 'diagnostic-finished']);

  const another = await service.propose(input, getSession);
  const restarted = diagnosticService(db, config, registry, () => {}, {
    now: () => clock, verify: async () => 'verified.exe',
    launch: () => assert.fail('A restart must invalidate the original approval'),
  });
  await assert.rejects(restarted.approve(another.id, {digest: another.approvalDigest}, getSession), {status: 409});
  const cancelled = await service.propose(input, getSession);
  service.cancel(cancelled.id, session);
  await assert.rejects(service.approve(cancelled.id, {digest: cancelled.approvalDigest}, getSession), {status: 409});
  clock = another.expiresAt;
  await assert.rejects(service.approve(another.id, {digest: another.approvalDigest}, getSession), {status: 409});
  session = null;
  await assert.rejects(service.propose(input, getSession), {status: 401});
  assert.equal(launches, 1);
});

test('diagnostic routes reject anonymous and cross-origin requests and fail closed without the worker', async t => {
  const {root, cleanup} = fixture();
  const server = createServer();
  server.on('request', createApi('development', root, server));
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); cleanup(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  const post = (route, body, address = origin) => fetch(origin + '/api/admin/' + route, {
    method: 'POST', headers: {Origin: address, 'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})},
    body: JSON.stringify(body),
  });
  const args = {operation: 'powershell-version', args: {}};
  assert.equal((await post('diagnostics/proposals', args)).status, 401);
  const setup = await post('setup', {password: 'Disposable diagnostic test administrator'});
  cookie = setup.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('diagnostics/proposals', args, 'http://example.test')).status, 403);
  const status = await fetch(origin + '/api/admin/diagnostics', {headers: {Cookie: cookie}});
  assert.equal((await status.json()).available, false);
  assert.equal((await post('diagnostics/proposals', args)).status, 503);
});

test('the model tool creates only a typed proposal and receives no local execution output', async () => {
  const selection = {id: 4, name: 'Fixture'};
  let rounds = 0;
  let proposals = 0;
  const adapter = {
    provider: {id: 'fixture'},
    async *stream(messages, options) {
      if (++rounds === 1) {
        const tool = options.tools.find(tool => tool.function.name === 'propose_diagnostic');
        assert.ok(tool);
        options.onToolCalls([{id: 'proposal', type: 'function', function: {
          name: 'propose_diagnostic', arguments: '{"operation":"powershell-edition","args":{}}',
        }}]);
      } else {
        const result = JSON.parse(messages.at(-1).content);
        assert.equal(result.status, 'awaiting explicit administrator approval');
        assert.equal(result.stdout, undefined);
        assert.equal(result.approvalDigest, undefined);
        assert.ok(!JSON.stringify(messages).includes('never-to-model'));
        yield 'Proposal awaiting approval.';
      }
    },
  };
  const inspection = projectInspection(adapter, {activeProject: () => selection}, selection, async (input, projectId) => {
    proposals++;
    assert.equal(projectId, selection.id);
    assert.deepEqual(input, {operation: 'powershell-edition', args: {}});
    return {id: '00000000-0000-0000-0000-000000000004', operation: input.operation,
      stdout: 'never-to-model', approvalDigest: 'never-to-model'};
  });
  const chunks = [];
  const activity = [];
  for await (const chunk of inspection.stream([{role: 'user', content: 'Propose the edition diagnostic'}],
    {onActivity: item => activity.push(item)})) chunks.push(chunk);
  assert.equal(proposals, 1);
  assert.deepEqual(chunks, ['Proposal awaiting approval.']);
  assert.deepEqual(activity.at(-1), {tool: 'propose_diagnostic', status: 'complete',
    proposalId: '00000000-0000-0000-0000-000000000004'});
});
