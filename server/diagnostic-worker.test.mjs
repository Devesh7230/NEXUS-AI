import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, realpathSync, existsSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createInterface} from 'node:readline';
import {createApi} from './api.mjs';
import {launchDiagnostic} from './diagnostic-worker.mjs';

const systemRoot = process.env.SystemRoot;
const compiler = systemRoot && path.join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');

test('Windows supervisor gates launch and verifies bounded termination, including descendants', {
  skip: process.platform !== 'win32' || !compiler || !existsSync(compiler),
}, async () => {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(path.join(parent, 'nexus-worker-test-'));
  const production = path.join(root, 'production.exe');
  const fixture = path.join(root, 'fixture.exe');
  const children = new Set();
  function start(executable, id, timeout = 10000, expires = Date.now() + 15000, control) {
    const child = spawn(executable, [id, String(timeout), String(expires)], {windowsHide: true, shell: false});
    children.add(child);
    const messages = [];
    child.stdin.on('error', () => {});
    const lines = createInterface({input: child.stdout});
    lines.on('line', line => {
      const message = JSON.parse(line);
      messages.push(message);
      if (control) control(child, message);
      else if (message.ready) child.stdin.write('go\n');
    });
    return new Promise((resolve, reject) => {
      const guard = setTimeout(() => { child.kill(); reject(new Error('Fixture worker did not finish')); }, 22000);
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(guard);
        children.delete(child);
        resolve({code, messages, result: messages.find(item => item.state)});
      });
    });
  }
  function confirmExited(pid) {
    assert.ok(pid > 0, 'Fixture did not report a descendant PID');
    assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'});
  }
  try {
    const source = path.resolve('native/DiagnosticWorker.cs');
    const args = ['/nologo', '/warnaserror', '/platform:x64'];
    execFileSync(compiler, [...args, `/out:${production}`, source]);
    execFileSync(compiler, [...args, '/define:FIXTURE', `/out:${fixture}`, source]);

    const version = await start(production, 'powershell-version');
    assert.equal(version.code, 0);
    assert.equal(version.result.state, 'exited');
    assert.equal(version.result.exitCode, 0);
    assert.match(Buffer.from(version.result.stdout, 'base64').toString(), /\d+\.\d+/);
    const invalidated = await launchDiagnostic(production, 'powershell-version', 10000, Date.now() + 15000, {
      canStart: () => false, sessionActive: () => true,
    });
    assert.equal(invalidated.state, 'approval-invalidated');
    assert.equal(invalidated.stdout, '');
    const edition = await start(production, 'powershell-edition');
    assert.equal(Buffer.from(edition.result.stdout, 'base64').toString().trim(), 'Desktop');
    assert.deepEqual((await start(production, 'fixture-tree')).messages, []);
    const assignmentFailure = await start(fixture, 'fixture-assignment');
    assert.equal(assignmentFailure.code, 3);
    assert.ok(assignmentFailure.messages.every(message => !message.ready));
    confirmExited(assignmentFailure.messages.find(message => message.fixturePid)?.fixturePid);
    const expired = await start(production, 'powershell-version', 6000, Date.now() + 1900, (child, message) => {
      if (message.ready) setTimeout(() => child.stdin.write('go\n'), 2000);
    });
    assert.equal(expired.result.state, 'expired');
    assert.equal(expired.result.stdout, '');
    const runtimeExpiry = await start(fixture, 'fixture-wait', 8000, Date.now() + 2900);
    assert.equal(runtimeExpiry.result.state, 'expired');
    assert.match(Buffer.from(runtimeExpiry.result.stdout, 'base64').toString(), /fixture-started/);
    const timeout = await start(fixture, 'fixture-wait', 3000);
    assert.equal(timeout.result.state, 'timed-out');
    assert.match(Buffer.from(timeout.result.stdout, 'base64').toString(), /fixture-started/);
    let sessionActive = true;
    const revoked = await launchDiagnostic(fixture, 'fixture-wait', 8000, Date.now() + 15000, {
      canStart() {
        setTimeout(() => { sessionActive = false; }, 2400);
        return true;
      },
      sessionActive: () => sessionActive,
    });
    assert.equal(revoked.state, 'expired');
    assert.match(revoked.stdout, /fixture-started/);
    const bounded = await start(fixture, 'fixture-flood');
    assert.equal(bounded.result.truncated, true, JSON.stringify({
      ...bounded.result,
      stdout: Buffer.from(bounded.result.stdout, 'base64').toString().slice(0, 400),
      stderr: Buffer.from(bounded.result.stderr, 'base64').toString().slice(0, 400),
    }));
    assert.equal(Buffer.from(bounded.result.stdout, 'base64').length, 8192);
    assert.equal(Buffer.from(bounded.result.stderr, 'base64').length, 8192);
    const cap = await start(fixture, 'fixture-cap');
    assert.notEqual(cap.result.exitCode, 0);
    assert.ok(!cap.result.stdout);
    let pid;
    const cancelled = await start(fixture, 'fixture-tree', 9000, Date.now() + 12000, (child, message) => {
      if (message.ready) child.stdin.write('go\n');
      if (message.fixturePid) {
        pid = message.fixturePid;
        child.stdin.end('cancel\n');
      }
    });
    assert.equal(cancelled.result.state, 'cancelled');
    confirmExited(pid);
    pid = undefined;
    const crashed = await start(fixture, 'fixture-tree', 9000, Date.now() + 12000, (child, message) => {
      if (message.ready) child.stdin.write('go\n');
      if (message.fixturePid) {
        pid = message.fixturePid;
        child.kill();
      }
    });
    assert.equal(crashed.result, undefined);
    for (let attempt = 0; attempt < 20; attempt++) {
      try { confirmExited(pid); break; }
      catch (error) {
        if (attempt === 19) throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    await checkApi(production);
  } finally {
    for (const child of children) child.kill();
    if (path.dirname(realpathSync(root)) === parent) rmSync(root, {recursive: true, force: true, maxRetries: 3});
  }
});

async function checkApi(production) {
  const workspace = realpathSync(process.cwd());
  const root = mkdtempSync(path.join(workspace, '.verified-diagnostic-test-'));
  const server = createServer();
  try {
    const project = path.join(root, 'project');
    mkdirSync(project);
    const data = path.join(root, '.nexus');
    mkdirSync(data);
    const worker = path.join(data, 'DiagnosticWorker.exe');
    copyFileSync(production, worker);
    const binaryHash = createHash('sha256').update(readFileSync(worker)).digest('hex');
    writeFileSync(path.join(root, '.env'), `NEXUS_DIAGNOSTIC_WORKER_SHA256=${binaryHash}\n`);
    server.on('request', createApi('development', root, server));
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    let cookie;
    const request = (route, method = 'GET', body) => fetch(origin + '/api/admin/' + route, {
      method, headers: {Origin: origin, ...(cookie ? {Cookie: cookie} : {}),
        ...(method === 'GET' ? {} : {'Content-Type': 'application/json'})},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const login = await request('setup', 'POST', {password: 'Diagnostic fixture administrator'});
    assert.equal(login.status, 201);
    cookie = login.headers.get('set-cookie').split(';')[0];
    const add = await request('projects', 'POST', {name: 'Diagnostic fixture', root: project});
    assert.equal(add.status, 201);
    const {project: selection} = await add.json();
    assert.equal((await request(`projects/${selection.id}/active`, 'PUT', {})).status, 200);
    assert.equal((await (await request('diagnostics')).json()).available, true);
    let previousDigest = '0'.repeat(64);
    for (const [operation, output] of [
      ['powershell-version', /^\d+\.\d+/],
      ['powershell-edition', /^Desktop$/],
    ]) {
      const proposed = await request('diagnostics/proposals', 'POST', {operation, args: {}});
      assert.equal(proposed.status, 201);
      const proposal = await proposed.json();
      assert.equal(proposal.approvalRequired, true);
      const approve = `diagnostics/${proposal.id}/approve`;
      assert.equal((await request(approve, 'POST', {digest: previousDigest})).status, 409);
      const pending = await (await request('diagnostics')).json();
      assert.equal(pending.history.find(run => run.id === proposal.id).state, 'proposed');
      const approval = await request(approve, 'POST', {digest: proposal.approvalDigest});
      assert.equal(approval.status, 200);
      const result = await approval.json();
      assert.equal(result.state, 'exited');
      assert.equal(result.exitCode, 0);
      assert.match(result.stdout.trim(), output);
      assert.equal((await request(approve, 'POST', {digest: proposal.approvalDigest})).status, 409);
      previousDigest = proposal.approvalDigest;

      const {history} = await (await request('diagnostics')).json();
      const run = history.find(item => item.id === proposal.id);
      assert.equal(run.state, 'exited');
      assert.equal(run.stdout, undefined);
      assert.equal(run.approvalDigest, null);
      const {events} = await (await request('audit')).json();
      assert.deepEqual(events.filter(event => event.target === proposal.id).map(event => event.action), [
        'diagnostic-finished', 'diagnostic-approved', 'diagnostic-proposed',
      ]);
    }
    writeFileSync(worker, 'tampered executable fixture');
    assert.equal((await (await request('diagnostics')).json()).available, false);
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    if (path.dirname(realpathSync(root)) === workspace) rmSync(root, {recursive: true, force: true, maxRetries: 3});
  }
}
