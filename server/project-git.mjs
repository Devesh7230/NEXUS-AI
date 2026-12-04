import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {gitSnapshotSource, ProjectError, safeGitPath} from './project-files.mjs';

const run = promisify(execFile);
const MiB = 1024 * 1024;
const maxMetadata = 128 * MiB;
const maxWorktree = 32 * MiB;
const maxFile = 2 * MiB;
const maxPaths = 4000;
const objectId = '[a-f0-9]{40}';
const gitError = message => new ProjectError(409, message);
const decoder = new TextDecoder('utf-8', {fatal: true});

async function gitExecutable() {
  const candidates = process.platform === 'win32'
    ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
      .filter(dir => /^[A-Za-z]:[\\/]/.test(dir))
      .map(dir => path.join(dir, 'Git', 'cmd', 'git.exe'))
    : ['/usr/bin/git', '/usr/local/bin/git'];
  for (const candidate of candidates) {
    const resolved = await realpath(candidate).catch(() => null);
    if (resolved && (process.platform !== 'win32' || resolved.toLowerCase() === candidate.toLowerCase())) return resolved;
  }
  throw new ProjectError(503, 'Git was not found in a supported system installation directory.');
}

function isolatedGit(executable, scratch, gitDir, worktree, signal) {
  const windows = process.platform === 'win32';
  const env = {
    ...(windows ? {SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', WINDIR: process.env.WINDIR ?? 'C:\\Windows'} : {}),
    HOME: scratch, USERPROFILE: scratch, XDG_CONFIG_HOME: scratch, TEMP: scratch, TMP: scratch, TMPDIR: scratch,
    LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
    GIT_ATTR_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
  };
  const hooks = path.join(scratch, 'empty-hooks');
  const args = ['--no-pager', '--no-optional-locks', `--git-dir=${gitDir}`, `--work-tree=${worktree}`,
    '-c', `core.hooksPath=${hooks}`, '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
    '-c', 'core.filemode=false', '-c', 'core.autocrlf=false', '-c', 'core.protectNTFS=true', '-c', 'gc.auto=0'];
  const commands = {
    index: ['ls-files', '--stage', '-z'],
    tree: ['ls-tree', '-r', '-z', '--full-tree', 'HEAD'],
    status: ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all', '--no-renames'],
    workDiff: ['diff', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--no-renames', '--'],
    stagedDiff: ['diff', '--cached', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--no-renames', '--'],
  };
  return async name => {
    try {
      const {stdout} = await run(executable, [...args, ...commands[name]], {
        cwd: scratch, env, shell: false, windowsHide: true, signal,
        encoding: 'buffer', maxBuffer: 4 * MiB, timeout: 5000,
      });
      return decoder.decode(stdout);
    } catch {
      throw gitError('Git could not inspect this repository snapshot. It may be unsupported, damaged, or over the inspection limit.');
    }
  };
}

async function snapshotHead(source) {
  const head = await source.metadata('HEAD', 1024);
  const value = head && decoder.decode(head).trim();
  const symbolic = value?.match(/^ref: (refs\/heads\/[A-Za-z0-9._/-]+)$/);
  if (symbolic && safeGitPath(symbolic[1]) && !symbolic[1].includes('..') && !symbolic[1].endsWith('.lock')) {
    const ref = symbolic[1];
    const loose = await source.metadata(ref, 1024);
    let oid = loose && decoder.decode(loose).trim();
    if (loose === null) {
      const packed = await source.metadata('packed-refs', 2 * MiB);
      const record = packed && decoder.decode(packed).split('\n').find(line => line.trimEnd().split(' ')[1] === ref);
      oid = record ? record.split(' ')[0] : null;
    }
    if (oid !== null && !new RegExp(`^${objectId}$`).test(oid)) throw gitError('Unsupported Git branch reference.');
    return {value: `ref: ${ref}`, ref, oid, branch: ref.slice('refs/heads/'.length)};
  }
  if (value && new RegExp(`^${objectId}$`).test(value)) return {value, ref: null, oid: value, branch: null};
  throw gitError('Unsupported Git HEAD. Select a standard SHA-1 repository.');
}

async function writeSnapshot(root, relative, contents) {
  if (!safeGitPath(relative)) throw gitError('Git contains an unsupported path.');
  const target = path.join(root, ...relative.split('/'));
  await mkdir(path.dirname(target), {recursive: true});
  await writeFile(target, contents, {flag: 'wx'});
}

function trackedPaths(index, tree) {
  const tracked = new Map();
  function add(line, format) {
    const match = line.match(format);
    if (!match || !safeGitPath(match[3])) throw gitError('Git contains an unsupported index or tree path.');
    const [, mode, kind, file] = match;
    const eligible = /^100(?:644|755)$/.test(mode) && (kind === '0' || kind === 'blob');
    tracked.set(file, (tracked.get(file) ?? true) && eligible);
  }
  for (const row of index.split('\0').filter(Boolean)) add(row, /^([0-7]{6}) [a-f0-9]{40} ([0-3])\t(.+)$/s);
  for (const row of tree.split('\0').filter(Boolean)) add(row, /^([0-7]{6}) (blob|tree|commit) [a-f0-9]{40}\t(.+)$/s);
  return tracked;
}

function diffSummary(output, verified) {
  const counts = {files: 0, added: 0, deleted: 0, binary: 0};
  for (const row of output.split('\0').filter(Boolean)) {
    const match = row.match(/^([0-9]+|-)\t([0-9]+|-)\t(.+)$/s);
    if (!match || !verified.has(match[3])) continue;
    counts.files++;
    if (match[1] === '-' || match[2] === '-') counts.binary++;
    else {
      counts.added += Number(match[1]);
      counts.deleted += Number(match[2]);
    }
  }
  return counts;
}

export async function inspectProjectGit(project, clientSignal) {
  const source = gitSnapshotSource(project);
  const signal = AbortSignal.any([AbortSignal.timeout(20000), ...(clientSignal ? [clientSignal] : [])]);
  const executable = await gitExecutable();
  const temp = await realpath(tmpdir());
  const scratch = await mkdtemp(path.join(temp, 'nexus-git-'));
  const gitDir = path.join(scratch, 'metadata');
  const worktree = path.join(scratch, 'tree');
  try {
    const identity = await source.validate();
    await source.metadata('objects/info/alternates', 0);
    const head = await snapshotHead(source);
    const index = await source.metadata('index', 8 * MiB);
    await Promise.all([mkdir(path.join(gitDir, 'objects'), {recursive: true}),
      mkdir(path.join(gitDir, 'refs'), {recursive: true}), mkdir(worktree)]);
    await writeSnapshot(gitDir, 'HEAD', head.value + '\n');
    if (head.oid && head.ref) await writeSnapshot(gitDir, head.ref, head.oid + '\n');
    if (index) await writeSnapshot(gitDir, 'index', index);

    let repositoryBytes = 0;
    let objects = 0;
    for (const directory of await source.objectDirectories()) {
      for (const name of await source.objectDirectories(directory)) {
        signal.throwIfAborted();
        if (++objects > 12000) throw new ProjectError(413, 'The Git object store exceeds the inspection limit.');
        const relative = `objects/${directory}/${name}`;
        const data = await source.metadata(relative, Math.min(64 * MiB, maxMetadata - repositoryBytes));
        if (!data) throw gitError('The Git object store changed during inspection.');
        repositoryBytes += data.length;
        await writeSnapshot(gitDir, relative, data);
      }
    }

    const command = isolatedGit(executable, scratch, gitDir, worktree, signal);
    const tracked = trackedPaths(await command('index'), head.oid ? await command('tree') : '');
    if (tracked.size > maxPaths) throw new ProjectError(413, 'There are too many tracked paths for Git inspection.');
    const verified = new Set();
    let omitted = 0;
    let bytes = 0;
    for (const [relative, eligible] of tracked) {
      signal.throwIfAborted();
      if (!eligible) { omitted++; continue; }
      let data;
      try { data = await source.workFile(relative, Math.min(maxFile, maxWorktree - bytes)); }
      catch (error) {
        if (error instanceof ProjectError) { omitted++; continue; }
        throw error;
      }
      if (data) {
        bytes += data.length;
        await writeSnapshot(worktree, relative, data);
      }
      verified.add(relative);
    }

    const folders = [''];
    let scanned = 0;
    let limited = false;
    while (folders.length && scanned < maxPaths && !signal.aborted) {
      const directory = folders.pop();
      try {
        const pass = await source.workEntries(directory, async entry => {
          if (entry.kind === 'directory') { folders.push(entry.path); return; }
          if (tracked.has(entry.path)) return;
          let data;
          try { data = await source.workFile(entry.path, Math.min(maxFile, maxWorktree - bytes)); }
          catch (error) {
            if (error instanceof ProjectError) { omitted++; return; }
            throw error;
          }
          if (!data) { omitted++; return; }
          bytes += data.length;
          await writeSnapshot(worktree, entry.path, data);
          verified.add(entry.path);
        }, Math.min(2000, maxPaths - scanned), () => !signal.aborted);
        scanned += pass.scanned;
        omitted += pass.unavailable;
        limited ||= pass.truncated;
      } catch (error) {
        if (!directory || !(error instanceof ProjectError)) throw error;
        omitted++;
      }
    }
    signal.throwIfAborted();
    await source.checkIdentity(identity);
    const currentIndex = await source.metadata('index', 8 * MiB);
    if (JSON.stringify(await snapshotHead(source)) !== JSON.stringify(head) ||
        (index === null ? currentIndex !== null : !currentIndex || !index.equals(currentIndex))) {
      throw gitError('Git HEAD or the index changed during inspection. Try again.');
    }

    const changes = (await command('status')).split('\0').flatMap(row => {
      const relative = row.slice(3);
      return verified.has(relative) ? [{path: relative, index: row[0], worktree: row[1]}] : [];
    });
    const staged = diffSummary(await command('stagedDiff'), verified);
    const unstaged = diffSummary(await command('workDiff'), verified);
    return {branch: head.branch, commit: head.oid, changes: changes.slice(0, 500), staged, unstaged,
      omitted, limited: limited || folders.length > 0 || changes.length > 500};
  } catch (error) {
    if (signal.aborted) throw new ProjectError(503, 'Git inspection was cancelled or exceeded its time limit.');
    if (error instanceof ProjectError) throw error;
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw gitError('The selected root is not a standard Git repository.');
    throw gitError('Unable to inspect this Git repository snapshot.');
  } finally {
    if (await realpath(scratch).catch(() => null) === scratch && path.dirname(scratch) === temp) {
      await rm(scratch, {recursive: true, force: true});
    }
  }
}
