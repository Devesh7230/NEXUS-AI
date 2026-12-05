import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import express from 'express';
import {conversationRoutes} from './conversations.mjs';
import {openDatabase} from './database.mjs';
import {settingsApi} from './settings-api.mjs';
import {projectRegistry} from './projects.mjs';
import {fileProposalsPanel} from '../src/file-proposals.js';

test('file proposals are bounded review records, isolated by session and invalidated on restart', async t => {
  const workspace = realpathSync(process.cwd());
  const root = mkdtempSync(path.join(workspace, '.file-proposal-test-'));
  const project = path.join(root, 'project');
  const other = path.join(root, 'other');
  mkdirSync(project);
  mkdirSync(other);
  mkdirSync(path.join(project, 'nested'));
  writeFileSync(path.join(project, 'nested', '.gitignore'), '*.tmp\n');
  writeFileSync(path.join(project, 'existing.txt'), 'before\r\n');
  const marker = '<img src=x onerror=alert(1)>';
  let draft;
  let tools;
  let clock = Date.now();
  const now = () => clock;
  const chatAdapter = () => ({
    async *stream(messages, options) {
      tools = options.tools;
      if (messages.at(-1).role === 'tool') {
        const result = JSON.parse(messages.at(-1).content);
        yield result.error ?? result.status;
      } else {
        // Give the inspection a legitimate evidence result when the draft is disallowed.
        options.onToolCalls([
          {id: 'root', type: 'function', function: {name: 'list_project_directory', arguments: '{"path":""}'}},
          {id: 'file', type: 'function', function: {name: 'propose_file_change', arguments: JSON.stringify(draft)}},
        ]);
      }
    },
  });
  let db;
  let server;
  let origin;
  async function start() {
    db = openDatabase(path.join(root, 'state.sqlite'));
    const projects = projectRegistry(db);
    const app = express();
    app.use('/api/admin', settingsApi(db, null, {}, now, null, projects, conversationRoutes(db, projects, chatAdapter)));
    server = createServer(app);
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    db?.close();
    db = null;
  }
  t.after(async () => {
    await stop();
    assert.equal(path.dirname(realpathSync(root)), workspace);
    rmSync(root, {recursive: true, force: true});
  });
  await start();
  let cookie;
  const request = (route, method = 'GET', body, requestOrigin = origin) => fetch(origin + '/api/admin/' + route, {
    method, headers: {Origin: requestOrigin, ...(cookie ? {Cookie: cookie} : {}),
      ...(method === 'GET' ? {} : {'Content-Type': 'application/json'})},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const list = async () => (await (await request('file-proposals')).json()).proposals;
  const password = 'Disposable file proposal administrator';
  assert.equal((await request('file-proposals')).status, 401);
  const setup = await request('setup', 'POST', {password});
  assert.equal(setup.status, 201);
  cookie = setup.headers.get('set-cookie').split(';')[0];
  const {id: conversation} = await (await request('conversations', 'POST', {})).json();
  const inspect = (authorizeFileProposal = true) => request(`conversations/${conversation}/inspect`, 'POST',
    {text: 'Review a proposed change', authorizeProjectInspection: true, authorizeFileProposal});
  assert.equal((await inspect()).status, 409);
  const register = async directory => (await (await request('projects', 'POST',
    {name: path.basename(directory), root: directory})).json()).project.id;
  const projectId = await register(project);
  const otherId = await register(other);
  const select = async id => assert.equal((await request(`projects/${id}/active`, 'PUT', {})).status, 200);
  await select(projectId);
  async function propose(file, operation = 'create', content = marker + '\r\nlast') {
    draft = {operation, path: file, content};
    const response = await inspect();
    assert.equal(response.status, 200);
    return response.text();
  }
  const review = (proposal, payload = {}, requestOrigin = origin) => request(`file-proposals/${proposal.id}/review`, 'POST',
    {decision: 'approve', digest: proposal.digest, ...payload}, requestOrigin);
  draft = {operation: 'create', path: 'unauthorized.txt', content: marker};
  assert.match(await (await inspect(false)).text(), /Unknown project tool/);
  assert.ok(!tools.some(tool => tool.function.name === 'propose_file_change'));
  assert.deepEqual(await list(), []);
  for (const file of ['../outside.txt', 'credentials.json', 'nested/ignored.tmp', 'missing/file.txt', 'CON.txt', 'file:stream']) {
    assert.doesNotMatch(await propose(file), /awaiting administrator review/);
  }
  assert.deepEqual(await list(), []);
  assert.match(await propose('new.txt'), /awaiting administrator review/);
  const [created] = await list();
  assert.match(created.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(created.after, {encoding: 'UTF-8', lineEndings: 'CRLF', finalNewline: false});
  assert.match(created.diff, /\+ <img src=x onerror=alert\(1\)>  \[CRLF\]/);
  assert.equal((await request('file-proposals')).headers.get('cache-control'), 'no-store');
  assert.equal((await review(created, {content: 'substitute'})).status, 409);
  assert.equal((await review(created, {digest: '0'.repeat(64)})).status, 409);
  assert.equal((await review(created, {}, 'http://example.test')).status, 403);
  const statuses = await Promise.all([review(created), review(created)]);
  assert.deepEqual(statuses.map(response => response.status).sort(), [204, 409]);
  assert.ok(!existsSync(path.join(project, 'new.txt')));

  assert.match(await propose('existing.txt', 'modify'), /awaiting administrator review/);
  const [modified] = await list();
  assert.match(modified.diff, /- before/);
  assert.equal((await review(modified, {decision: 'reject'})).status, 204);
  assert.equal(readFileSync(path.join(project, 'existing.txt'), 'utf8'), 'before\r\n');
  await propose('existing.txt', 'modify');
  const [changed] = await list();
  writeFileSync(path.join(project, 'existing.txt'), 'external edit');
  assert.equal((await review(changed)).status, 409);
  assert.equal(readFileSync(path.join(project, 'existing.txt'), 'utf8'), 'external edit');
  await propose('existing.txt', 'modify');
  const [replaced] = await list();
  renameSync(path.join(project, 'existing.txt'), path.join(project, 'old.txt'));
  writeFileSync(path.join(project, 'existing.txt'), 'external edit');
  assert.equal((await review(replaced)).status, 409);
  await propose('collision.txt');
  const [collision] = await list();
  writeFileSync(path.join(project, 'collision.txt'), 'external create');
  assert.equal((await review(collision)).status, 409);
  await propose('selection.txt');
  const [selection] = await list();
  await select(otherId);
  assert.deepEqual(await list(), []);
  await select(projectId);
  assert.deepEqual(await list(), []);
  assert.equal((await review(selection)).status, 409);
  await propose('expiry.txt');
  const [expiry] = await list();
  clock += 5 * 60 * 1000;
  assert.equal((await review(expiry)).status, 409);
  assert.deepEqual(await list(), []);
  for (let i = 0; i < 5; i++) await propose(`pending-${i}.txt`);
  let pending = await list();
  assert.equal(pending.length, 5);
  assert.match(await propose('over-limit.txt'), /wait for it to expire/);
  const login = await request('login', 'POST', {password});
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(await list(), []);
  assert.equal((await review(pending[0])).status, 409);
  assert.match(await propose('before-restart.txt'), /awaiting administrator review/);
  pending = await list();

  await stop();
  await start();
  assert.deepEqual(await list(), []);
  assert.equal((await review(pending[0])).status, 409);
  const {events} = await (await request('audit')).json();
  assert.deepEqual(events.filter(event => event.target === created.id).map(event => event.action),
    ['file-proposal-approved', 'file-proposal-created']);
  assert.ok(events.some(event => event.target === modified.id && event.action === 'file-proposal-rejected'));
  assert.ok(events.some(event => event.target === changed.id && event.action === 'file-proposal-stale'));
  assert.ok(events.filter(event => event.target === created.id).every(event => event.details.digest === created.digest));
  assert.ok(!JSON.stringify(events).includes(marker));
  assert.equal((await request(`file-proposals/${created.id}/apply`, 'POST', {})).status, 404);
});

test('file diff renderer writes markup-like content only as literal text', () => {
  const payload = '+ <img src=x onerror=alert(1)>';
  const makeNode = (tag, text = '') => ({
    tag, textContent: text, children: [],
    append(...nodes) { this.children.push(...nodes); },
    set innerHTML(_value) { assert.fail('Diff content must not use innerHTML'); },
  });
  const panel = makeNode('main');
  fileProposalsPanel(panel, {proposals: [{
    id: 'fixture', project: {name: 'Project', root: 'fixture'}, path: 'example.txt', operation: 'create',
    after: {encoding: 'UTF-8', lineEndings: 'None', finalNewline: false},
    diff: payload, expiresAt: Date.now(),
  }]}, {element: makeNode, button: text => makeNode('button', text)}, () => {});
  const preview = panel.children[0].children[1].children.find(node => node.tag === 'pre');
  assert.equal(preview.textContent, payload);
  assert.deepEqual(preview.children, []);
});
