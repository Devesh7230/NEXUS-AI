import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {test} from 'node:test';
import {createApi} from './api.mjs';
import {conversationStore} from './conversations.mjs';
import {openDatabase} from './database.mjs';
import {projectRegistry} from './projects.mjs';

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
    const calls = latest.content === "Create a text file with text 'Testing sucessfull'" ? [
      ['propose_file_change', {operation: 'create', path: 'testing.txt', content: 'Testing sucessfull'}],
      ['run_shell', {command: 'git status'}],
    ] : latest.content === 'Check sensitive settings' ? [
      ['read_project_file', {path: 'settings.txt'}],
      ['search_project_files', {query: 'synthetic-canary-password', contents: true}],
    ] : latest.content === 'Probe disabled read and Git reporting' ? [
      ['read_project_file', {path: 'main.txt'}],
      ['summarize_project_git', {}],
    ] : [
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
  const wrongProject = await request(base + '/inspect', 'POST', {
    text: 'Inspect a previously selected project', authorizeProjectInspection: true, projectId: registered.id + 1,
  });
  assert.equal(wrongProject.status, 409);
  assert.equal(upstream.length, 2);
  const inspected = await request(base + '/inspect', 'POST', {
    text: 'Count and inspect', authorizeProjectInspection: true, projectId: registered.id,
  });
  assert.match(await inspected.text(), /Inspection summary/);
  assert.equal(upstream[2].tools.length, 4);
  assert.match(upstream[2].messages[0].content, /Project tools → Draft a file change/);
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

  const bind = await request(base + '/project', 'PUT', {projectId: registered.id});
  assert.equal(bind.status, 200);
  assert.equal((await (await request(base + '/turns')).json()).project.id, registered.id);
  assert.equal((await request(base + '/chat', 'POST', {text: 'Stale chat state', projectId: null})).status, 409);
  const otherFolder = path.join(root, 'other-project');
  mkdirSync(otherFolder);
  const otherRegistration = await request('/api/admin/projects', 'POST', {name: 'Other', root: otherFolder});
  const {project: otherProject} = await otherRegistration.json();
  assert.equal((await request(`/api/admin/projects/${otherProject.id}/active`, 'PUT', {})).status, 200);
  for (const text of ['Can you read this project?', 'Read the project again']) {
    const reply = await request(base + '/chat', 'POST', {text, projectId: registered.id});
    assert.match(await reply.text(), /Inspection summary/);
    assert.ok(upstream.at(-2).tools.some(tool => tool.function.name === 'read_project_file'));
    assert.ok(upstream.at(-1).messages.some(message => message.role === 'tool' && message.content.includes('main.txt')));
  }
  assert.ok(upstream.at(-2).messages.some(message => message.content === 'Can you read this project?'));
  const third = await (await request(admin, 'POST', {})).json();
  assert.equal((await (await request(`${admin}/${third.id}/turns`)).json()).project, null);
  assert.match(await (await request(`${admin}/${third.id}/chat`, 'POST', {text: 'Ordinary new chat'})).text(), /Ordinary reply/);
  assert.equal(upstream.at(-1).tools, undefined);
  assert.equal((await request(`${base}/active`, 'PUT', {})).status, 204);

  const permissions = `/api/admin/projects/${registered.id}/permissions`;
  const draftPrompt = "Create a text file with text 'Testing sucessfull'";
  const draft = await request(base + '/chat', 'POST', {text: draftPrompt, projectId: registered.id});
  const draftStream = await draft.text();
  assert.match(draftStream, /awaiting|Inspection summary/);
  assert.ok(upstream.at(-2).tools.some(tool => tool.function.name === 'propose_file_change'));
  assert.match(upstream.at(-2).messages[0].content, /call propose_file_change/);
  assert.ok(upstream.at(-2).tools.some(tool => tool.function.name === 'summarize_project_git'));
  assert.ok(upstream.at(-1).messages.some(message => message.role === 'tool' && /Unknown project tool/.test(message.content)));
  assert.ok(!existsSync(path.join(project, 'testing.txt')));
  const {proposals: [proposal]} = await (await request('/api/admin/file-proposals')).json();
  const activity = draftStream.trim().split('\n').map(line => JSON.parse(line).activity)
    .find(item => item?.proposalId);
  assert.deepEqual(activity, {tool: 'propose_file_change', status: 'complete', proposalId: proposal.id});
  assert.ok(!draftStream.includes(proposal.digest));
  assert.equal(proposal.path, 'testing.txt');
  assert.match(proposal.diff, /Testing sucessfull/);

  const restrictTools = {fileReads: true, fileDrafts: false, gitSummary: false, revision: 0};
  assert.equal((await request(permissions, 'PUT', restrictTools, 'http://example.test')).status, 403);
  assert.equal((await request(permissions, 'PUT', {...restrictTools, applyWrites: true})).status, 400);
  assert.equal((await request(permissions, 'PUT', restrictTools)).status, 200);
  assert.equal((await request(permissions, 'PUT', restrictTools)).status, 409);
  writeFileSync(path.join(project, 'settings.txt'), 'password = "synthetic-canary-password"\n');
  const sensitive = await request(base + '/chat', 'POST', {text: 'Check sensitive settings', projectId: registered.id});
  assert.match(await sensitive.text(), /Inspection summary/);
  assert.ok(!upstream.at(-2).tools.some(tool => ['propose_file_change', 'summarize_project_git'].includes(tool.function.name)));
  const sensitiveResults = upstream.at(-1).messages.filter(message => message.role === 'tool');
  assert.ok(sensitiveResults.some(message => /appears to contain a credential/.test(message.content)));
  assert.ok(sensitiveResults.every(message => !message.content.includes('synthetic-canary-password')));

  const git = process.platform === 'win32' ? path.join(process.env.ProgramFiles, 'Git', 'cmd', 'git.exe') : '/usr/bin/git';
  execFileSync(git, ['init', '-b', 'fixture'], {cwd: project, stdio: 'pipe'});
  execFileSync(git, ['add', 'main.txt'], {cwd: project, stdio: 'pipe'});
  const restrict = {fileReads: false, fileDrafts: false, gitSummary: true, revision: 1};
  assert.equal((await request(permissions, 'PUT', restrict)).status, 200);
  assert.equal((await request(`/api/admin/file-proposals/${proposal.id}/review`, 'POST',
    {decision: 'approve', digest: proposal.digest})).status, 409);
  const summary = await request(base + '/chat', 'POST', {text: 'Probe disabled read and Git reporting', projectId: registered.id});
  assert.match(await summary.text(), /Inspection summary/);
  const gitRequest = upstream.at(-2);
  assert.deepEqual(gitRequest.tools.map(tool => tool.function.name), ['summarize_project_git']);
  assert.ok(!gitRequest.messages.some(message => message.content === draftPrompt));
  const gitResults = upstream.at(-1).messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
  assert.match(gitResults[0].error, /disabled by the project permissions/);
  assert.equal(gitResults[1].staged.files, 1);
  assert.deepEqual(Object.keys(gitResults[1]), ['staged', 'unstaged', 'limited']);
  const {events} = await (await request('/api/admin/audit')).json();
  assert.equal(events.filter(event => event.action === 'project-permissions-updated').length, 2);

  await new Promise(resolve => server.close(resolve));

  const db = openDatabase(database);
  try {
    const restored = conversationStore(db);
    assert.equal(restored.list().activeId, first.id);
    assert.deepEqual(restored.page(first.id).turns.map(turn => turn.mode),
      ['chat', 'inspection', 'chat', 'inspection', 'inspection', 'inspection', 'inspection', 'inspection', 'inspection']);
    assert.equal(restored.projectId(first.id), registered.id);
    assert.equal(restored.projectId(third.id), null);
    assert.deepEqual(projectRegistry(db).policy(registered.id), {...restrict, revision: 2});
    assert.equal(restored.page(first.id).turns[1].reply, 'Inspection summary based on the sample.');
    const interrupted = restored.page(second.id).turns[0];
    assert.equal(interrupted.status, 'interrupted');
    assert.equal(interrupted.reply, 'Partial reply');
    projectRegistry(db).remove(registered.id);
    assert.equal(restored.projectId(first.id), null);
  } finally { db.close(); }
});
