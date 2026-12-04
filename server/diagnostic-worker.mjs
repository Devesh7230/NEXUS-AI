import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat, readFile, realpath} from 'node:fs/promises';
import path from 'node:path';

export async function verifyDiagnosticWorker(config) {
  if (process.platform !== 'win32' || !/^[a-f0-9]{64}$/.test(config.diagnosticWorkerHash ?? '')) return null;
  const binary = path.join(path.dirname(config.databasePath), 'DiagnosticWorker.exe');
  try {
    const stats = await lstat(binary);
    if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1 || stats.size > 1024 * 1024 ||
        (await realpath(binary)).toLowerCase() !== binary.toLowerCase()) return null;
    const bytes = await readFile(binary);
    return createHash('sha256').update(bytes).digest('hex') === config.diagnosticWorkerHash ? binary : null;
  } catch {
    return null;
  }
}

const validStates = new Set(['exited', 'expired', 'timed-out', 'cancelled']);
const failure = {state: 'unconfirmed', exitCode: null, durationMs: null, stdout: '', stderr: '', truncated: false};

function decodeResult(message) {
  if (!validStates.has(message.state) || !Number.isInteger(message.exitCode) ||
      !Number.isInteger(message.durationMs) || message.durationMs < 0 || typeof message.truncated !== 'boolean') return null;
  const clean = value => {
    if (typeof value !== 'string' || value.length > 10924 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
    const bytes = Buffer.from(value, 'base64');
    return bytes.length <= 8192 ? bytes.toString('utf8').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '') : null;
  };
  const stdout = clean(message.stdout);
  const stderr = clean(message.stderr);
  return stdout === null || stderr === null ? null
    : {state: message.state, exitCode: message.exitCode, durationMs: message.durationMs, truncated: message.truncated, stdout, stderr};
}

export function launchDiagnostic(binary, operation, timeout, expiresAt, {signal, canStart, sessionActive}) {
  return new Promise(resolve => {
    const systemRoot = process.env.SystemRoot;
    let child;
    try {
      child = spawn(binary, [operation, String(timeout), String(expiresAt)], {
        cwd: path.join(systemRoot, 'System32'), windowsHide: true, shell: false,
        env: {SystemRoot: systemRoot, WINDIR: systemRoot},
      });
    } catch { resolve(failure); return; }
    let buffer = '';
    let result = null;
    let ready = false;
    let closed = false;
    let stopKind = null;
    function stop(kind) {
      if (closed || stopKind) return;
      stopKind = kind;
      child.stdin.end('cancel\n');
    }
    const cancel = () => stop('cancelled');
    signal?.addEventListener('abort', cancel, {once: true});
    if (signal?.aborted) cancel();
    const watch = setInterval(() => {
      if (!sessionActive()) stop('expired');
    }, 100);
    const watchdog = setTimeout(() => child.kill(), timeout + 4500);
    child.stdin.on('error', () => {});
    child.on('error', () => { result = null; });
    child.stderr.resume();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 24000) { child.kill(); return; }
      let split;
      while ((split = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, split);
        buffer = buffer.slice(split + 1);
        let frame;
        try { frame = JSON.parse(line); } catch { child.kill(); return; }
        if (!ready && frame?.ready === true) {
          ready = true;
          Promise.resolve().then(canStart).then(approved => {
            if (closed || stopKind) return;
            if (!sessionActive()) stop('expired');
            else if (!approved) stop('approval-invalidated');
            else child.stdin.write('go\n');
          }).catch(() => stop('approval-invalidated'));
        } else if (ready && !result && frame) {
          result = decodeResult(frame);
          if (!result) { child.kill(); return; }
        } else { child.kill(); return; }
      }
    });
    child.once('close', code => {
      closed = true;
      signal?.removeEventListener('abort', cancel);
      clearInterval(watch);
      clearTimeout(watchdog);
      if (code === 0 && result && !buffer.trim()) {
        if (result.state === 'cancelled' && stopKind) result.state = stopKind;
        resolve(result);
      } else resolve(failure);
    });
  });
}
