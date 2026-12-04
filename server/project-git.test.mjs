import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import path from 'node:path';
import {test} from 'node:test';
import {inspectProjectGit} from './project-git.mjs';
import {registerRoot} from './project-files.mjs';
import {createApi} from './api.mjs';

test('Git snapshot reports working, staged and untracked changes without repository config or project writes', async t => {
  const workspace = realpathSync(process.cwd());
  const root = mkdtempSync(path.join(workspace, '.git-inspection-test-'));
  const server = createServer();
  t.after(async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(realpathSync(root)), workspace);
    rmSync(root, {recursive: true, force: true});
  });
  const systemGit = process.platform === 'win32' ? path.join(process.env.ProgramFiles, 'Git', 'cmd', 'git.exe') : '/usr/bin/git';
  const git = (...args) => execFileSync(systemGit, args, {cwd: root, stdio: 'pipe'}).toString('utf8');
  const file = (relative, content) => writeFileSync(path.join(root, relative), content);
  git('init', '-b', 'fixture');
  git('config', 'user.name', 'Nexus fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.hooksPath', '.git/no-fixture-hooks');
  git('config', 'commit.gpgsign', 'false');
  file('modified.txt', 'one\n');
  file('staged.txt', 'old\n');
  file('deleted.txt', 'gone\n');
  file('clean.txt', 'still here\n');
  file('.env', 'private-canary\n');
  file('.gitignore', '*.tmp\n');
  file('.gitattributes', 'modified.txt filter=fixture diff=fixture\n');
  git('add', '-f', '.');
  git('commit', '-m', 'fixture');
  file('modified.txt', 'one\ntwo\n');
  file('staged.txt', 'new\n');
  file('untracked.txt', 'untracked\n');
  file('ignored.tmp', 'ignored\n');
  file('.env', 'changed-private-canary\n');
  git('add', 'staged.txt');
  rmSync(path.join(root, 'deleted.txt'));

  // If inherited configuration were used, fsmonitor, clean filters or diff
  // drivers could invoke this script. A scratch repository has none of them.
  file('probe.sh', 'echo ran > ".git/hook-marker"\nexit 1\n');
  git('config', 'core.fsmonitor', './probe.sh');
  git('config', 'filter.fixture.clean', 'sh ./probe.sh');
  git('config', 'filter.fixture.required', 'true');
  git('config', 'diff.fixture.command', 'sh ./probe.sh');
  git('config', 'diff.fixture.textconv', 'sh ./probe.sh');
  git('config', 'core.worktree', '.git');
  const index = readFileSync(path.join(root, '.git', 'index'));
  const config = readFileSync(path.join(root, '.git', 'config'));
  const directory = await registerRoot(root);
  const project = {root: directory.root, root_device: directory.device, root_inode: directory.inode};
  server.on('request', createApi('development', root, server));
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  function request(route, method = 'GET', body) {
    return fetch(origin + '/api/admin/' + route, {
      method, headers: {Origin: origin, ...(cookie ? {Cookie: cookie} : {}),
        ...(method === 'GET' ? {} : {'Content-Type': 'application/json'})},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  assert.equal((await request('projects/1/git')).status, 401);
  const setup = await request('setup', 'POST', {password: 'Disposable Git test administrator'});
  assert.equal(setup.status, 201);
  cookie = setup.headers.get('set-cookie').split(';')[0];
  const registered = await request('projects', 'POST', {name: 'Git fixture', root});
  assert.equal(registered.status, 201);
  const {project: saved} = await registered.json();
  assert.equal((await request(`projects/${saved.id}/git`)).status, 409);
  assert.equal((await request(`projects/${saved.id}/active`, 'PUT', {})).status, 200);
  const inspected = await request(`projects/${saved.id}/git`);
  assert.equal(inspected.status, 200);
  const result = await inspected.json();
  assert.equal(result.branch, 'fixture');
  assert.match(result.commit, /^[a-f0-9]{40}$/);
  assert.deepEqual(result.changes.map(({path: name, index, worktree}) => [name, index + worktree]).sort(), [
    ['deleted.txt', ' D'], ['modified.txt', ' M'], ['probe.sh', '??'], ['staged.txt', 'M '], ['untracked.txt', '??'],
  ]);
  assert.deepEqual(result.staged, {files: 1, added: 1, deleted: 1, binary: 0});
  assert.deepEqual(result.unstaged, {files: 2, added: 1, deleted: 1, binary: 0});
  assert.equal(result.omitted, 1);
  assert.ok(!JSON.stringify(result).includes('.env'));
  assert.ok(!existsSync(path.join(root, '.git', 'hook-marker')));
  assert.deepEqual(readFileSync(path.join(root, '.git', 'index')), index);
  assert.deepEqual(readFileSync(path.join(root, '.git', 'config')), config);
  assert.equal(readFileSync(path.join(root, 'modified.txt'), 'utf8'), 'one\ntwo\n');

  file('.git/objects/info/alternates', '../../unrelated-objects\n');
  await assert.rejects(inspectProjectGit(project), {status: 409, message: /Alternate Git object stores/});
});
