import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

export const supportsProjectFileCreate = process.platform === 'win32' && process.arch === 'x64' && Boolean(process.env.SystemRoot);
const encode = text => Buffer.from(text, 'utf8').toString('base64');
const trustedSource = fileURLToPath(new URL('../native/ProjectFileCreate.cs', import.meta.url)).replaceAll("'", "''");

export async function createProjectFile(proposal, stagingRoot, authorize, signal) {
  if (!supportsProjectFileCreate) return 'blocked';
  // Only the trusted, fixed application source goes into the program. Proposal fields are stdin data.
  const command = Buffer.from(`$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition ([IO.File]::ReadAllText('${trustedSource}'))
[NexusProjectFileCreate]::Run()`, 'utf16le').toString('base64');
  const systemRoot = process.env.SystemRoot;
  const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise(resolve => {
    const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
      shell: false, windowsHide: true, timeout: 15000, cwd: path.join(systemRoot, 'System32'), signal,
      env: {SystemRoot: systemRoot, WINDIR: systemRoot, TEMP: tmpdir(), TMP: tmpdir()},
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let ready = false;
    let stagingAuthorized = false;
    let staged = false;
    let committed = false;
    let final;
    let failed = false;
    let closed = false;
    const lines = createInterface({input: child.stdout});
    child.on('error', () => { failed = true; });
    child.stdin.on('error', () => { failed = true; });
    lines.on('line', line => {
      if (line === 'ready' && !ready && !final) {
        ready = true;
        Promise.resolve().then(() => authorize('ready')).then(allowed => {
          if (closed || failed || final) return;
          stagingAuthorized = allowed === true;
          if (stagingAuthorized) child.stdin.write('go\n');
          else child.stdin.end('stop\n');
        }).catch(() => { if (!closed) child.stdin.end('stop\n'); });
      } else if (line === 'staged' && stagingAuthorized && !staged && !final) {
        staged = true;
        Promise.resolve().then(() => authorize('staged')).then(allowed => {
          if (closed || failed || final) return;
          committed = allowed === true;
          child.stdin.end(committed ? 'publish\n' : 'stop\n');
        }).catch(() => { if (!closed) child.stdin.end('stop\n'); });
      } else if (!final && (line === 'blocked' || (committed && ['created', 'exists'].includes(line)))) {
        final = line;
      } else {
        failed = true;
        child.kill();
      }
    });
    child.once('close', code => {
      closed = true;
      resolve(!failed && code === 0 && final ? final : committed ? 'unconfirmed' : 'blocked');
    });
    child.stdin.write([encode(proposal.project.root), encode(proposal.path), encode(stagingRoot), proposal.binding.ancestors.join('/'),
      encode(proposal.postimage), proposal.afterHash, proposal.expiresAt, ''].join('\n'));
  });
}
