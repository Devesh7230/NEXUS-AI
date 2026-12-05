import assert from 'node:assert/strict';
import {linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import express from 'express';
import {openDatabase} from './database.mjs';
import {absoluteProjectPath, projectAvailability, registerRoot} from './project-files.mjs';
import {projectRegistry, projectRoutes} from './projects.mjs';
import {administratorAuth, localRequest} from './admin-auth.mjs';
import {settingsApi} from './settings-api.mjs';
import {createProviderRegistry, storedProviderSettings} from './providers.mjs';

function fixture() {
  const workspace = realpathSync(process.cwd());
  const root = mkdtempSync(path.join(workspace, '.phase5-test-'));
  const database = path.join(root, 'test.sqlite');
  function file(relative, content) {
    const absolute = path.join(root, relative);
    mkdirSync(path.dirname(absolute), {recursive: true});
    writeFileSync(absolute, content);
  }
  function cleanup() {
    assert.equal(path.dirname(realpathSync(root)), workspace);
    rmSync(root, {recursive: true, force: true});
  }
  return {root, database, file, cleanup, at: relative => path.join(root, relative)};
}

const expect = status => ({status});

test('the folder picker only activates a validated native selection in the same administrator session', async t => {
  const files = fixture();
  const db = openDatabase(files.database);
  const projects = projectRegistry(db);
  files.file('Sample Project/readme.txt', 'sample');
  files.file('AppData/private.txt', 'protected');
  const auth = administratorAuth(db, () => {});
  let picked = null;
  let launches = 0;
  let completeSelection;
  const app = express();
  app.use(localRequest, express.json());
  app.post('/setup', auth.setup);
  app.post('/logout', auth.requireAdmin, auth.logout);
  app.use('/projects', auth.requireAdmin, projectRoutes(projects, auth, async () => {
    launches++;
    if (picked === 'wait') return new Promise(resolve => { completeSelection = resolve; });
    return picked;
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    files.cleanup();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  const post = (route, body = {}, requestOrigin = origin) => fetch(origin + route, {
    method: 'POST', headers: {'Content-Type': 'application/json', Origin: requestOrigin, ...(cookie ? {Cookie: cookie} : {})},
    body: JSON.stringify(body),
  });
  const endpoint = '/projects/pick-folder';
  assert.equal((await post(endpoint)).status, 401);
  const setup = await post('/setup', {password: 'Disposable native picker password'});
  assert.equal(setup.status, 201);
  cookie = setup.headers.get('set-cookie').split(';')[0];
  assert.equal((await post(endpoint, {}, 'http://example.test')).status, 403);
  assert.equal((await post(endpoint, {root: files.at('Sample Project')})).status, 400);
  assert.equal(launches, 0);
  assert.equal((await post(endpoint)).status, 204);
  assert.equal(projects.activeProject(), null);
  picked = files.at('AppData');
  assert.equal((await post(endpoint)).status, 403);
  assert.equal(projects.activeProject(), null);
  picked = files.at('Sample Project');
  const selected = await (await post(endpoint)).json();
  assert.equal(selected.project.name, 'Sample Project');
  assert.equal(selected.project.active, true);
  assert.equal((await (await post(endpoint)).json()).project.id, selected.project.id);
  assert.equal((await projects.list()).projects.length, 1);
  renameSync(picked, files.at('renamed'));
  files.file('Sample Project/replacement.txt', 'different folder');
  assert.equal((await post(endpoint)).status, 409);

  picked = 'wait';
  const pending = post(endpoint);
  for (let i = 0; !completeSelection && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(completeSelection);
  assert.equal((await post(endpoint)).status, 409);
  assert.equal((await post('/logout')).status, 204);
  completeSelection(files.at('renamed'));
  assert.equal((await pending).status, 401);
  assert.equal((await projects.list()).projects.length, 1);
});

test('Windows paths reject traversal, device paths, drive-relative paths, alternate streams and aliases', () => {
  assert.equal(absoluteProjectPath('E:/work/NEXUS AI/', 'win32'), 'E:\\work\\NEXUS AI');
  for (const invalid of [
    'E:', 'E:work', '\\work', '\\\\server\\share\\work', '\\\\?\\E:\\work',
    '\\\\.\\C:\\work', 'E:\\work\\..\\private', 'E:\\work\\name.txt:secret',
    'E:\\work\\file. ', 'E:\\work\\NUL.txt', 'E:\\',
  ]) assert.throws(() => absoluteProjectPath(invalid, 'win32'), expect(400), invalid);
});

test('project metadata and active identity persist, and removing registration leaves files intact', async t => {
  const files = fixture();
  let db = openDatabase(files.database);
  t.after(() => { db.close(); files.cleanup(); });
  files.file('first/readme.txt', 'First project');
  files.file('other/readme.txt', 'Other project');
  files.file('AppData/private.txt', 'Protected folder');
  let projects = projectRegistry(db);
  const first = await projects.add({name: 'First', root: files.at('first')});
  const other = await projects.add({name: 'Other', root: files.at('other')});
  assert.equal(first.root, realpathSync(files.at('first')));
  assert.equal(first.availability, 'available');
  assert.ok(!Number.isNaN(Date.parse(first.registeredAt)));
  assert.equal((await projects.list()).activeId, null);
  await assert.rejects(projects.add({name: 'Duplicate', root: files.at('first') + path.sep}), expect(409));
  if (process.platform === 'win32') {
    await assert.rejects(projects.add({name: 'Case duplicate', root: files.at('first').toUpperCase()}), expect(409));
  }
  await assert.rejects(projects.add({name: 'File', root: files.at('first/readme.txt')}), expect(400));
  await assert.rejects(projects.add({name: 'Missing', root: files.at('missing')}), expect(404));
  await assert.rejects(projects.add({name: 'Private', root: files.at('AppData')}), expect(403));
  assert.equal((await projectAvailability({root: files.at('AppData')})), 'inaccessible');
  assert.equal(projects.rename(first.id, {name: 'Renamed'}).name, 'Renamed');
  await projects.select(first.id);
  await projects.select(other.id);
  db.close();
  db = openDatabase(files.database);
  projects = projectRegistry(db);
  const saved = await projects.list();
  assert.equal(saved.activeId, other.id);
  assert.deepEqual(saved.projects.map(({name, active}) => [name, active]), [['Renamed', false], ['Other', true]]);
  assert.deepEqual(projects.activeProject(), {id: other.id, name: other.name, root: other.root});
  projects.remove(other.id);
  assert.equal(projects.activeProject(), null);
  assert.equal(readFileSync(files.at('other/readme.txt'), 'utf8'), 'Other project');
  renameSync(files.at('first'), files.at('relocated'));
  assert.equal((await projects.list()).projects[0].availability, 'missing');
  await assert.rejects(projects.select(first.id), expect(409));
  files.file('first/replacement.txt', 'Different directory');
  assert.equal((await projects.list()).projects[0].availability, 'changed');
  await assert.rejects(projects.select(first.id), expect(409));
});

test('administrator filesystem routes enforce active project, ignore rules, size, encoding, and root confinement', async t => {
  const files = fixture();
  const db = openDatabase(files.database);
  const config = {
    databasePath: files.database,
    provider: {id: 'nvidia-build', name: 'NVIDIA Build'},
    model: {id: 'nvidia/model', maxTokens: 100, enableThinking: true},
    getNvidiaApiKey: () => '',
  };
  const password = 'phase five test password';
  files.file('project/.gitignore', '*.log\n/only-root.txt\nprivate/\n!private/reopened.txt\n**/generated.tmp\n/escaped\\*.txt\n');
  files.file('project/root.txt', 'Pattern on line one\nneedle in authorized content');
  files.file('project/only-root.txt', 'needle hidden');
  files.file('project/nested/only-root.txt', 'nested file stays visible');
  files.file('project/nested/.gitignore', '!keep.log\n[ab]?.tmp\n');
  files.file('project/nested/keep.log', 'needle kept by nested negation');
  files.file('project/nested/skip.log', 'needle excluded by pattern');
  files.file('project/nested/a1.tmp', 'needle excluded by class');
  files.file('project/nested/generated.tmp', 'needle excluded by double star');
  files.file('project/private/reopened.txt', 'needle parent still ignored');
  files.file('project/node_modules/hidden.txt', 'needle dependency');
  files.file('project/.env.local', 'needle hidden secret');
  files.file('project/credentials.json', 'needle hidden credential');
  files.file('project/binary.dat', Buffer.from([0, 1, 2]));
  files.file('project/bad-encoding.txt', Buffer.from([0xc3, 0x28]));
  files.file('project/windows.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Windows text', 'utf16le')]));
  files.file('project/too-big.txt', Buffer.alloc(1024 * 1024 + 1, 'x'));
  files.file('outside/external.txt', 'needle outside the root');
  mkdirSync(files.at('project/empty'));
  symlinkSync(files.at('outside'), files.at('project/escape'), process.platform === 'win32' ? 'junction' : 'dir');
  linkSync(files.at('outside/external.txt'), files.at('project/hardlink.txt'));
  const settings = storedProviderSettings(config, db);
  const projects = projectRegistry(db);
  const api = settingsApi(db, createProviderRegistry(config), settings, undefined, undefined, projects);
  const app = express().use('/api/admin', api);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    files.cleanup();
  });
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  function request(route, method = 'GET', body, requestOrigin = origin) {
    return fetch(origin + '/api/admin/' + route, {
      method, headers: {Origin: requestOrigin, ...(cookie ? {Cookie: cookie} : {}),
        ...(method !== 'GET' ? {'Content-Type': 'application/json'} : {})},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  assert.equal((await request('projects')).status, 401);
  assert.equal((await request('projects/active')).status, 401);
  assert.equal((await request('projects/1/file?path=root.txt')).status, 401);
  const setup = await request('setup', 'POST', {password});
  assert.equal(setup.status, 201);
  cookie = setup.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('projects', 'POST', {name: 'Unsafe', root: files.at('project')}, 'http://example.test')).status, 403);
  const registered = await request('projects', 'POST', {name: 'Project', root: files.at('project')});
  assert.equal(registered.status, 201);
  const {project} = await registered.json();
  const base = `projects/${project.id}`;
  const file = value => request(base + '/file?' + new URLSearchParams({path: value}));
  const dir = value => request(base + '/directory?' + new URLSearchParams({path: value}));
  assert.equal((await file('root.txt')).status, 409);
  assert.equal((await request(base + '/active', 'PUT', {})).status, 200);
  assert.equal((await (await request('projects/active')).json()).project.id, project.id);
  const listed = await (await dir('')).json();
  assert.ok(listed.entries.some(entry => entry.name === 'nested' && entry.kind === 'directory'));
  assert.ok(listed.entries.some(entry => entry.name === 'root.txt' && entry.extension === '.txt'));
  for (const name of ['.env.local', 'credentials.json', 'only-root.txt', 'node_modules', 'private', 'escape', 'hardlink.txt']) {
    assert.ok(!listed.entries.some(entry => entry.name === name), name);
  }
  assert.deepEqual((await (await dir('empty')).json()).entries, []);
  const nested = await (await dir('nested')).json();
  assert.deepEqual(nested.entries.map(entry => entry.name).sort(), ['.gitignore', 'keep.log', 'only-root.txt']);
  assert.match((await (await file('root.txt')).json()).content, /needle in authorized content/);
  assert.equal((await (await file('windows.txt')).json()).encoding, 'utf-16le');
  for (const value of [
    '../outside/external.txt', 'nested/../root.txt', '/external.txt', 'C:\\outside.txt',
    'root.txt:secret', 'root.txt. ', 'escape/external.txt', 'hardlink.txt',
    'only-root.txt', 'nested/skip.log', 'private/reopened.txt', 'node_modules/hidden.txt',
    '.env.local', 'credentials.json',
  ]) assert.equal((await file(value)).status, 403, value);
  assert.equal((await file('missing.txt')).status, 404);
  assert.equal((await dir('missing')).status, 404);
  assert.equal((await dir('escape')).status, 403);
  assert.equal((await file('binary.dat')).status, 415);
  assert.equal((await file('bad-encoding.txt')).status, 415);
  assert.equal((await file('too-big.txt')).status, 413);
  const search = await (await request(base + '/search?q=needle&contents=1')).json();
  assert.deepEqual(search.results.map(hit => hit.path).sort(), ['nested/keep.log', 'root.txt']);
  assert.equal(search.results.find(hit => hit.path === 'root.txt').match.line, 2);
  const named = await (await request(base + '/search?q=only-root')).json();
  assert.deepEqual(named.results.map(hit => hit.path), ['nested/only-root.txt']);
  assert.equal((await request(base, 'DELETE', {})).status, 400);
  assert.equal((await request(base, 'DELETE', {confirm: true})).status, 204);
  assert.equal((await file('root.txt')).status, 404);
  assert.match(readFileSync(files.at('project/root.txt'), 'utf8'), /authorized content/);
  await assert.rejects(registerRoot(files.at('project/escape')), expect(400));
});
