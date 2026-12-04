import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {createApi} from './api.mjs';
import {conversationStore} from './conversations.mjs';
import {openDatabase} from './database.mjs';

test('administrator conversations persist and inspection tools run only on explicitly authorized turns', async t => {
  const workspace = realpathSync(process.cwd());
  const root = mkdtempSync(path.join(workspace, '.chat-test-'));
  const database = path.join(root, '.nexus', 'nexus.sqlite');
  const project = path.join(root, 'sample');
  mkdirSync(project);
  const secret = 'private-fixture-data';
  writeFileSync(path.join(root, '.env'), 'NVIDIA_API_KEY=test-key\n');
  writeFileSync(path.join(project, '.env.local'), secret);
  writeFileSync(path.join(project, '.gitignore'), '*.tmp\n');
  writeFileSync(path.join(project, 'ignored.tmp'), secret);
  writeFileSync(path.join(project, 'main.txt'), 'The fixture implements the local sample. test-key');

  const nativeFetch = globalThis.fetch;
  const originalKey = process.env.NVIDIA_API_KEY;
  process.env.NVIDIA_API_KEY = 'test-key';
  const upstream = [];
  function eventStream(events, complete = true) {
    const eventsText = events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('');
    return new Response(eventsText + (complete ? 'data: [DONE]\n\n' : ''), {
      headers: {'Content-Type': 'text/event-stream'},
    });
  }
  function response(text, complete) {
    return eventStream([{choices: [{delta: {content: text}}]}], complete);
  }
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    upstream.push(body);
    const latest = body.messages.at(-1);
    if (latest.role === 'tool') return response('Inspection summary based on the sample.');
    if (body.tools && latest.content === 'Model skips tools') return response('I have no project files.');
    if (!body.tools) return response(latest.content === 'Interrupt' ? 'Partial reply' : 'Ordinary reply',
      latest.content !== 'Interrupt');
    const calls = [
      ['list_project_directory', {path: ''}],
      ['count_project_files', {path: ''}],
      ['search_project_files', {query: 'fixture', contents: true}],
      ['read_project_file', {path: 'main.txt'}],
      ['read_project_file', {path: '../.env'}],
      ['read_project_file', {path: '.env.local'}],
      ['read_project_file', {path: 'ignored.tmp'}],
    ];
    return eventStream([
      {choices: [{delta: {tool_calls: calls.map(([name, args], index) => ({
        index, id: `call_${index}`, type: 'function',
        function: {name, arguments: JSON.stringify(args).slice(0, 3)},
      }))}}]},
      {choices: [{delta: {tool_calls: calls.map(([, args], index) => ({
        index, function: {arguments: JSON.stringify(args).slice(3)},
      }))}}]},
    ]);
  };
  const server = createServer();
  t.after(async () => {
    globalThis.fetch = nativeFetch;
    if (originalKey === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = originalKey;
    if (server.listening) await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(realpathSync(root)), workspace);
    rmSync(root, {recursive: true, force: true});
  });
  server.on('request', createApi('development', root, server));
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  const admin = '/api/admin/conversations';
  function request(route, method = 'GET', body, requestOrigin = origin) {
    return nativeFetch(origin + route, {
      method,
      headers: {Origin: requestOrigin, ...(cookie ? {Cookie: cookie} : {}),
        ...(method === 'GET' ? {} : {'Content-Type': 'application/json'})},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  assert.equal((await request(admin)).status, 401);
  assert.equal((await request(admin + '/1/inspect', 'POST', {text: 'Inspect', authorizeProjectInspection: true})).status, 401);
  assert.match(await (await request('/api/chat', 'POST', {messages: [{role: 'user', content: 'Guest'}]})).text(), /Ordinary reply/);
  const login = await request('/api/admin/setup', 'POST', {password: 'Fixture administrator password'});
  assert.equal(login.status, 201);
  cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await request(admin, 'POST', {}, 'http://example.test')).status, 403);
  const first = await (await request(admin, 'POST', {})).json();
  const second = await (await request(admin, 'POST', {})).json();
  const selected = await (await request(admin)).json();
  assert.equal(selected.activeId, second.id);
  assert.equal(selected.conversations.length, 2);
  assert.equal((await request(`${admin}/${first.id}/active`, 'PUT', {})).status, 204);
  assert.equal((await (await request(admin)).json()).activeId, first.id);
  const base = `${admin}/${first.id}`;
  assert.match(await (await request(base + '/chat', 'POST', {text: 'Regular context'})).text(), /"done":true/);
  assert.equal((await request(base + '/inspect', 'POST', {text: 'Missing authorization'})).status, 403);
  assert.equal((await request(base + '/inspect', 'POST', {text: 'No selection', authorizeProjectInspection: true})).status, 409);
  assert.equal(upstream.length, 2);

  const added = await request('/api/admin/projects', 'POST', {name: 'Fixture', root: project});
  assert.equal(added.status, 201);
  const {project: registered} = await added.json();
  assert.equal((await request(`/api/admin/projects/${registered.id}/active`, 'PUT', {})).status, 200);
  const inspected = await request(base + '/inspect', 'POST', {text: 'Count and inspect', authorizeProjectInspection: true});
  assert.match(await inspected.text(), /Inspection summary/);
  assert.equal(upstream[2].tools.length, 4);
  assert.deepEqual(upstream[2].messages.map(m => m.role), ['system', 'user']);
  const evidence = upstream[3].messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
  assert.deepEqual(evidence[1], {total: 2, complete: true, unavailable: 0});
  assert.equal(evidence[2].results[0].path, 'main.txt');
  assert.match(evidence[3].content, /implements the local sample/);
  assert.match(evidence[3].content, /\[redacted\]/);
  assert.ok(!JSON.stringify(upstream).includes('test-key'));
  assert.equal(evidence.slice(4).filter(item => item.error).length, 3);
  assert.ok(!JSON.stringify(upstream).includes(secret));
  assert.ok(!JSON.stringify(upstream).includes(JSON.stringify(project).slice(1, -1)));

  assert.match(await (await request(base + '/chat', 'POST',
    {text: 'Continue ordinary chat', authorizeProjectInspection: true})).text(), /"done":true/);
  assert.equal(upstream[4].tools, undefined);
  assert.deepEqual(upstream[4].messages.map(item => item.content),
    ['Regular context', 'Ordinary reply', 'Continue ordinary chat']);
  assert.match(await (await request(`${admin}/${second.id}/chat`, 'POST', {text: 'Interrupt'})).text(), /error/);
  assert.deepEqual(upstream[5].messages.map(item => item.content), ['Interrupt']);
  const fallback = await request(base + '/inspect', 'POST', {
    text: 'Model skips tools', authorizeProjectInspection: true,
  });
  const fallbackStream = await fallback.text();
  assert.match(fallbackStream, /"tool":"list_project_directory","status":"complete"/);
  assert.match(fallbackStream, /Inspection summary/);
  assert.doesNotMatch(fallbackStream, /I have no project files/);
  assert.equal(upstream[7].messages.at(-1).role, 'tool');
  assert.ok(JSON.parse(upstream[7].messages.at(-1).content).entries.some(entry => entry.name === 'main.txt'));
  await new Promise(resolve => server.close(resolve));

  const db = openDatabase(database);
  try {
    const restored = conversationStore(db);
    assert.equal(restored.list().activeId, first.id);
    assert.deepEqual(restored.page(first.id).turns.map(turn => turn.mode), ['chat', 'inspection', 'chat', 'inspection']);
    assert.equal(restored.page(first.id).turns[1].reply, 'Inspection summary based on the sample.');
    const interrupted = restored.page(second.id).turns[0];
    assert.equal(interrupted.status, 'interrupted');
    assert.equal(interrupted.reply, 'Partial reply');
  } finally { db.close(); }
});
