import {constants} from 'node:fs';
import {access, lstat, open, opendir, realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {ignored, parseIgnore} from './project-ignore.mjs';

const excludedNames = new Set([
  'node_modules', '.git', 'vendor', 'dist', 'build', 'coverage', '.next', '.venv', '__pycache__',
  '.nexus', '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.codex', '.agents',
  'appdata', 'system volume information', '$recycle.bin', '.npmrc', '.pypirc', '.netrc', '_netrc',
  '.git-credentials', '.envrc', 'credentials',
  'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa', 'authorized_keys',
]);
const windows = process.platform === 'win32';
const unsafeName = /[\x00-\x1f<>:"\\|?*]|[ .]$/;
const deviceName = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:[ .]|$)/i;
const binarySample = /[\x00-\x08\x0b\x0e-\x1f]/;
const previewBytes = 1024 * 1024;
const searchFileBytes = 256 * 1024;
const ignoreBytes = 64 * 1024;
const maxIgnoreRules = 256;
const maxInheritedRules = 512;
const maxDirectoryEntries = 2000;
const maxDepth = 40;
const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const bigint = {bigint: true};

export class ProjectError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const blocked = () => new ProjectError(403, 'This path is outside the accessible project files.');
const changed = () => new ProjectError(409, 'The project directory or file changed. Refresh and try again.');
const safeName = name => Boolean(name && name !== '.' && name !== '..' && !unsafeName.test(name) && !deviceName.test(name));
export const safeGitPath = value => Boolean(value && value.length <= 2048 &&
  value.split('/').length <= maxDepth && value.split('/').every(part =>
    safeName(part) && !/^(?:\.git|conin\$|conout\$|clock\$)$/i.test(part)));
const forbiddenName = name => excludedNames.has(name.toLowerCase()) ||
  /^\.nexus-create-/i.test(name) ||
  /^(?:\.env(?:[._-]|$)|env\.local$|(?:.*[._-])?(?:secrets?|credentials?)(?:[._-]|$))|\.(?:pem|key|pfx|p12|jks|kdbx)$/i.test(name);
export const rootKey = value => windows ? value.toLowerCase() : value;
const samePath = (a, b) => rootKey(a) === rootKey(b);
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;

export function absoluteProjectPath(input, platform = process.platform) {
  const win = platform === 'win32';
  const syntax = win ? path.win32 : path.posix;
  if (typeof input !== 'string' || input.length > 4096 || !syntax.isAbsolute(input) ||
      (win && !/^[a-z]:[\\/](?![\\/])/i.test(input))) {
    throw new ProjectError(400, 'Enter an absolute directory path on a local drive.');
  }
  const root = syntax.parse(input).root;
  const parts = input.slice(root.length).replace(win ? /[\\/]+$/ : /\/+$/, '').split(win ? /[\\/]/ : '/');
  if (parts.some(part => !safeName(part))) throw new ProjectError(400, 'Choose a project folder with a valid absolute path.');
  return syntax.normalize(input).replace(win ? /[\\/]+$/ : /\/+$/, '');
}

function relativeParts(value = '') {
  if (value === '') return [];
  if (typeof value !== 'string' || value.length > 2048) throw blocked();
  const parts = value.split('/');
  if (parts.length > maxDepth || parts.some(part => !safeName(part) || forbiddenName(part))) throw blocked();
  return parts;
}

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function checkRootPolicy(target) {
  const drive = path.parse(target).root;
  const segments = target.slice(drive.length).split(path.sep);
  if (segments.some(forbiddenName) ||
      (windows && /^(windows|program files(?: \(x86\))?|programdata|recovery)$/i.test(segments[0]))) throw blocked();
  const home = path.resolve(homedir());
  const system = windows ? [
    process.env.SystemRoot, process.env.ProgramData, process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'], process.env.CommonProgramFiles, process.env.CommonProgramW6432,
  ].filter(Boolean) : ['/etc', '/usr', '/sys', '/proc', '/dev', '/root', '/boot', '/run', '/var', '/bin', '/sbin', '/lib'];
  if (samePath(home, target) || isWithin(target, home) || system.some(directory => {
    const normalized = path.resolve(directory);
    return isWithin(normalized, target) || isWithin(target, normalized);
  })) throw blocked();
}

function fileError(error) {
  if (error instanceof ProjectError) return error;
  if (['ENOENT', 'ENOTDIR'].includes(error.code)) return new ProjectError(404, 'The project path is missing.');
  if (['EACCES', 'EPERM', 'ELOOP', 'ERR_ACCESS_DENIED'].includes(error.code)) {
    return new ProjectError(403, 'The project path is inaccessible.');
  }
  return new ProjectError(503, 'Unable to access the project path.');
}

async function accessibleDirectory(target) {
  await access(target, constants.R_OK | constants.X_OK);
  const directory = await opendir(target);
  await directory.close();
}

export async function registerRoot(input) {
  const requested = absoluteProjectPath(input);
  checkRootPolicy(requested);
  try {
    const before = await lstat(requested, bigint);
    if (!before.isDirectory() || before.isSymbolicLink()) throw new ProjectError(400, 'Choose a regular directory.');
    const root = absoluteProjectPath(await realpath(requested));
    checkRootPolicy(root);
    await accessibleDirectory(root);
    const after = await lstat(root, bigint);
    if (!sameFile(before, after) || !after.isDirectory() || !samePath(root, await realpath(root))) throw changed();
    return {root, device: String(after.dev), inode: String(after.ino)};
  } catch (error) {
    throw fileError(error);
  }
}

async function checkRoot(project) {
  checkRootPolicy(project.root);
  const stats = await lstat(project.root, bigint);
  if (!stats.isDirectory() || String(stats.dev) !== project.root_device || String(stats.ino) !== project.root_inode ||
      !samePath(project.root, await realpath(project.root))) throw changed();
  const confirmed = await lstat(project.root, bigint);
  if (!confirmed.isDirectory() || !sameFile(stats, confirmed)) throw changed();
  return stats;
}

export async function projectAvailability(project) {
  try {
    await checkRoot(project);
    await accessibleDirectory(project.root);
    return 'available';
  } catch (error) {
    const {status} = fileError(error);
    return status === 404 ? 'missing' : status === 409 ? 'changed' : 'inaccessible';
  }
}

async function safeNode(project, parts) {
  let stats = await checkRoot(project);
  const identity = [`${stats.dev}:${stats.ino}`];
  let target = project.root;
  for (const [index, part] of parts.entries()) {
    if (!stats.isDirectory()) throw new ProjectError(404, 'The project path is missing.');
    target = path.join(target, part);
    stats = await lstat(target, bigint);
    if (stats.isSymbolicLink() || !(stats.isDirectory() || stats.isFile())) throw blocked();
    const resolved = await realpath(target);
    if (!isWithin(project.root, resolved) || !samePath(target, resolved)) throw blocked();
    const confirmed = await lstat(target, bigint);
    if (confirmed.isSymbolicLink() || !sameFile(stats, confirmed)) throw changed();
    if (index === parts.length - 1 && stats.isFile() && stats.nlink !== 1n) throw blocked();
    identity.push(`${stats.dev}:${stats.ino}`);
  }
  return {target, stats, identity};
}

async function readBytes(project, parts, node, limit) {
  if (!node.stats.isFile()) throw new ProjectError(400, 'Select a regular file.');
  const tooLarge = () => new ProjectError(413, 'This file exceeds the read limit.');
  if (node.stats.size > BigInt(limit)) throw tooLarge();
  const handle = await open(node.target, openFlags);
  let buffer;
  try {
    const opened = await handle.stat(bigint);
    const confirm = await safeNode(project, parts);
    if (!opened.isFile() || opened.nlink !== 1n || !sameFile(opened, node.stats) || !sameFile(opened, confirm.stats)) throw changed();
    if (opened.size > BigInt(limit)) throw tooLarge();
    const bytes = Buffer.alloc(Number(opened.size) + 1);
    let bytesRead = 0;
    while (bytesRead < bytes.length) {
      const {bytesRead: count} = await handle.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
      if (!count) break;
      bytesRead += count;
    }
    const after = await safeNode(project, parts);
    const final = await handle.stat(bigint);
    if (!sameFile(opened, after.stats) || final.size !== opened.size || final.mtimeNs !== opened.mtimeNs ||
        bytesRead !== Number(opened.size)) throw changed();
    buffer = bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  return buffer;
}

async function readText(project, parts, node, limit) {
  const buffer = await readBytes(project, parts, node, limit);
  const encoding = buffer[0] === 0xff && buffer[1] === 0xfe ? 'utf-16le'
    : buffer[0] === 0xfe && buffer[1] === 0xff ? 'utf-16be' : 'utf-8';
  if (encoding === 'utf-8' && buffer.includes(0)) throw new ProjectError(415, 'This file appears to be binary.');
  let content;
  try { content = new TextDecoder(encoding, {fatal: true}).decode(buffer); }
  catch { throw new ProjectError(415, 'The file uses an unsupported text encoding.'); }
  if (binarySample.test(content)) throw new ProjectError(415, 'This file appears to be binary.');
  return {content, encoding, bytes: buffer.length};
}

function projectAccess(project) {
  const ruleCache = new Map();

  function extend(rules, extra) {
    if (rules.length + extra.length > maxInheritedRules) {
      throw new ProjectError(413, 'The combined project ignore rules exceed the supported limits.');
    }
    return rules.concat(extra);
  }

  async function localRules(parts) {
    const key = parts.join('/');
    if (!ruleCache.has(key)) {
      const ignorePath = [...parts, '.gitignore'];
      let node;
      try {
        node = await safeNode(project, ignorePath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (!node) ruleCache.set(key, []);
      else {
        const {content} = await readText(project, ignorePath, node, ignoreBytes);
        if (content.split('\n').length > maxIgnoreRules + 1 || content.split('\n').some(line => line.length > 512)) {
          throw new ProjectError(413, 'The project ignore rules exceed the supported limits.');
        }
        ruleCache.set(key, parseIgnore(content, parts.length));
      }
    }
    return ruleCache.get(key);
  }

  async function authorizedNode(parts, allowMissing = false) {
    let rules = [];
    let node = await safeNode(project, []);
    for (let index = 0; index < parts.length; index++) {
      const next = parts.slice(0, index + 1);
      rules = extend(rules, await localRules(parts.slice(0, index)));
      try {
        node = await safeNode(project, next);
      } catch (error) {
        if (!allowMissing || error.code !== 'ENOENT') throw error;
        for (let rest = index; rest < parts.length; rest++) {
          if (ignored(rules, parts.slice(0, rest + 1), rest < parts.length - 1)) throw blocked();
        }
        return {node: null, rules};
      }
      if (ignored(rules, next, node.stats.isDirectory())) throw blocked();
    }
    return {node, rules};
  }

  async function entries(parts, onEntry, limit = maxDirectoryEntries, keepGoing = () => true) {
    const {node, rules} = await authorizedNode(parts);
    if (!node.stats.isDirectory()) throw new ProjectError(400, 'Select a directory.');
    const effective = extend(rules, await localRules(parts));
    const directory = await opendir(node.target);
    let scanned = 0;
    let truncated = false;
    let unavailable = 0;
    for await (const entry of directory) {
      if (scanned >= limit || !keepGoing()) { truncated = true; break; }
      scanned++;
      if (!safeName(entry.name) || forbiddenName(entry.name) || entry.isSymbolicLink() ||
          !(entry.isDirectory() || entry.isFile())) continue;
      const next = [...parts, entry.name];
      if (ignored(effective, next, entry.isDirectory())) continue;
      if (next.length > maxDepth) { truncated = true; continue; }
      const verified = await safeNode(project, next).catch(error => {
        if ([403, 404, 409].includes(fileError(error).status)) {
          if (!(error instanceof ProjectError && error.status === 403)) unavailable++;
          return null;
        }
        throw error;
      });
      if (!verified) continue;
      const kind = verified.stats.isDirectory() ? 'directory' : 'file';
      if (await onEntry({name: entry.name, path: next.join('/'), kind, extension: kind === 'file' ? path.extname(entry.name) : ''}, verified) === false) {
        truncated = true;
        break;
      }
    }
    const after = await safeNode(project, parts);
    if (!sameFile(after.stats, node.stats)) throw changed();
    return {truncated, scanned, unavailable};
  }

  return {authorizedNode, entries};
}

export async function listProjectDirectory(project, value) {
  try {
    const parts = relativeParts(value);
    const result = [];
    const deadline = Date.now() + 5000;
    const {truncated} = await projectAccess(project).entries(parts, entry => { result.push(entry); },
      maxDirectoryEntries, () => Date.now() < deadline);
    result.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name));
    return {path: parts.join('/'), entries: result, truncated};
  } catch (error) { throw fileError(error); }
}

export async function readProjectFile(project, value) {
  try {
    const parts = relativeParts(value);
    const {node} = await projectAccess(project).authorizedNode(parts);
    return {path: parts.join('/'), ...await readText(project, parts, node, previewBytes)};
  } catch (error) { throw fileError(error); }
}

export async function fileProposalSnapshot(project, value, operation, limit) {
  try {
    const parts = relativeParts(value);
    if (!parts.length) throw blocked();
    const parent = parts.slice(0, -1);
    const access = projectAccess(project);
    const {node: directory} = await access.authorizedNode(parent);
    if (!directory.stats.isDirectory()) throw blocked();
    const {node} = await access.authorizedNode(parts, operation === 'create');
    if (operation === 'create' && node) throw new ProjectError(409, 'The proposed file already exists.');
    const bytes = node ? await readBytes(project, parts, node, limit) : null;
    const confirmed = await safeNode(project, parent);
    const identity = directory.identity;
    const observed = node ? node.identity.slice(0, -1) : confirmed.identity;
    if (identity.some((id, index) => id !== observed[index] || id !== confirmed.identity[index])) throw changed();
    return {ancestors: identity, file: node?.identity.at(-1) ?? null, bytes};
  } catch (error) { throw fileError(error); }
}

export async function countProjectFiles(project, value, signal) {
  const access = projectAccess(project);
  const folders = [relativeParts(value)];
  const deadline = Date.now() + 12000;
  let total = 0;
  let scanned = 0;
  let unavailable = 0;
  let limited = false;
  const keepGoing = () => scanned < 15000 && Date.now() < deadline && !signal?.aborted;
  while (folders.length && keepGoing()) {
    const parts = folders.shift();
    try {
      const result = await access.entries(parts, entry => {
        if (entry.kind === 'directory') folders.push(entry.path.split('/'));
        else total++;
      }, Math.min(maxDirectoryEntries, 15000 - scanned), keepGoing);
      scanned += result.scanned;
      unavailable += result.unavailable;
      limited ||= result.truncated;
    } catch (error) {
      if (scanned === 0) throw fileError(error);
      unavailable++;
    }
  }
  await checkRoot(project).catch(error => { throw fileError(error); });
  return {total, complete: !limited && !unavailable && !folders.length && !signal?.aborted, unavailable};
}

export async function searchProject(project, input, contents, signal, allowContents = () => true) {
  if (typeof input !== 'string' || !input.trim() || input.length > 120) {
    throw new ProjectError(400, 'Enter search text between 1 and 120 characters.');
  }
  const query = input.trim().toLowerCase();
  const access = projectAccess(project);
  const results = [];
  const folders = [[]];
  const deadline = Date.now() + 5000;
  let scanned = 0;
  let skipped = 0;
  let bytes = 0;
  let truncated = false;
  while (folders.length && scanned < 3000 && results.length < 100 && Date.now() < deadline && !signal?.aborted) {
    const parts = folders.pop();
    const resultStart = results.length;
    const folderStart = folders.length;
    try {
      const directory = await access.entries(parts, async (entry, node) => {
        if (entry.kind === 'directory') { folders.push(entry.path.split('/')); return; }
        const filename = entry.name.toLowerCase().includes(query);
        let match = null;
        if (contents && node.stats.size <= BigInt(searchFileBytes) && bytes + Number(node.stats.size) <= 8 * 1024 * 1024) {
          bytes += Number(node.stats.size);
          try {
            const {content} = await readText(project, entry.path.split('/'), node, searchFileBytes);
            if (!allowContents(content)) { skipped++; return; }
            const offset = content.toLowerCase().indexOf(query);
            if (offset >= 0) {
              const start = content.lastIndexOf('\n', offset - 1) + 1;
              const end = content.indexOf('\n', offset);
              match = {line: content.slice(0, start).split('\n').length,
                text: content.slice(Math.max(start, offset - 80), Math.min(end < 0 ? content.length : end, offset + 160))};
            }
          } catch { skipped++; }
        } else if (contents) skipped++;
        if (filename || match) results.push({path: entry.path, filename, match});
      }, Math.min(3000 - scanned, maxDirectoryEntries), () => results.length < 100 && Date.now() < deadline && !signal?.aborted);
      scanned += directory.scanned;
      truncated ||= directory.truncated;
    } catch (error) {
      if (!parts.length) throw fileError(error);
      results.length = resultStart;
      folders.length = folderStart;
      skipped++;
    }
  }
  await checkRoot(project).catch(error => { throw fileError(error); });
  return {results, scanned, skipped, truncated: truncated || folders.length > 0};
}

// The Git inspector is the only consumer of this view. It can copy selected
// object-database files, never repository configuration or alternate stores.
export function gitSnapshotSource(project) {
  const access = projectAccess(project);
  const metadataPath = value => {
    const parts = value.split('/');
    const allowed = /^(?:HEAD|index|packed-refs|refs\/heads\/[A-Za-z0-9._/-]+|objects\/info\/alternates|objects\/(?:[a-f0-9]{2}\/[a-f0-9]{38}|pack\/pack-[a-f0-9]{40}\.(?:pack|idx)))$/;
    if (!allowed.test(value) || parts.some(part => !safeName(part))) throw blocked();
    return ['.git', ...parts];
  };

  return {
    async metadata(name, limit) {
      const parts = metadataPath(name);
      try {
        const node = await safeNode(project, parts);
        if (name === 'objects/info/alternates') throw new ProjectError(409, 'Alternate Git object stores are unsupported.');
        return await readBytes(project, parts, node, limit);
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw fileError(error);
      }
    },
    async objectDirectories(subdir = '') {
      if (!/^(?:|pack|[a-f0-9]{2})$/.test(subdir)) throw blocked();
      const parts = ['.git', 'objects', ...(subdir ? [subdir] : [])];
      let node;
      try { node = await safeNode(project, parts); }
      catch (error) {
        if (subdir && error.code === 'ENOENT') return [];
        throw fileError(error);
      }
      if (!node.stats.isDirectory()) throw blocked();
      const dir = await opendir(node.target);
      const names = [];
      let count = 0;
      for await (const entry of dir) {
        if (++count > 6000) throw new ProjectError(413, 'The Git object store exceeds the inspection limit.');
        if ((!subdir && /^(?:pack|[a-f0-9]{2})$/.test(entry.name)) ||
            (subdir === 'pack' && /^pack-[a-f0-9]{40}\.(?:pack|idx)$/.test(entry.name)) ||
            (subdir && subdir !== 'pack' && /^[a-f0-9]{38}$/.test(entry.name))) names.push(entry.name);
      }
      if (!sameFile(node.stats, (await safeNode(project, parts)).stats)) throw changed();
      return names;
    },
    async workFile(relative, maxBytes) {
      const parts = relativeParts(relative);
      try {
        const {node} = await access.authorizedNode(parts, true);
        return node ? await readBytes(project, parts, node, maxBytes) : null;
      } catch (error) { throw fileError(error); }
    },
    async workEntries(relative, visit, limit, keepGoing) {
      return access.entries(relativeParts(relative), visit, limit, keepGoing);
    },
    async validate() {
      await checkRoot(project);
      const directory = await safeNode(project, ['.git']);
      if (!directory.stats.isDirectory()) throw new ProjectError(409, 'Select the root of a standard Git repository.');
      return directory.stats;
    },
    async checkIdentity(identity) {
      const directory = await safeNode(project, ['.git']);
      if (!sameFile(directory.stats, identity)) throw changed();
    },
  };
}
