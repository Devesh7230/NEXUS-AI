import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import express from 'express';
import {chatHandler} from './chat.mjs';
import {loadConfig} from './config.mjs';
import {connectionDiagnostics} from './connection-diagnostics.mjs';
import {openDatabase} from './database.mjs';
import {createProviderRegistry} from './providers.mjs';

const key = 'mock-key-for-test';
const providerId = 'nvidia-build';
const modelId = 'nvidia/nemotron-3-ultra-550b-a55b';
const config = {
  provider: {id: providerId, name: 'NVIDIA Build', baseUrl: 'https://integrate.api.nvidia.com/v1', timeoutMs: 5000},
  model: {id: modelId, capability: 'chat', maxTokens: 4096, enableThinking: true},
  getNvidiaApiKey: () => key,
};

function streamResponse(model = modelId, done = true) {
  const event = {model, choices: [{delta: {content: 'Héllo', reasoning_content: 'private'}}]};
  const bytes = new TextEncoder().encode(`data: ${JSON.stringify(event)}\r\n\r\n${done ? 'data: [DONE]\n\n' : ''}`);
  return new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), {headers: {'Content-Type': 'text/event-stream'}});
}

test('configuration validates settings without printing credentials', () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-config-'));
  const envPath = join(root, '.env');
  const previous = ['NVIDIA_API_KEY', 'NVIDIA_MAX_TOKENS', 'NVIDIA_ENABLE_THINKING'].map(name => [name, process.env[name]]);
  try {
    for (const [name] of previous) delete process.env[name];
    writeFileSync(envPath, `NVIDIA_API_KEY=${key}\nNVIDIA_MAX_TOKENS=512\nNVIDIA_ENABLE_THINKING=false\n`);
    const loaded = loadConfig('development', root);
    assert.equal(loaded.getNvidiaApiKey(), key);
    assert.equal(loaded.model.maxTokens, 512);
    assert.equal(loaded.model.enableThinking, false);
    assert.ok(!JSON.stringify(loaded).includes(key));
    assert.deepEqual(loadConfig('development', root).model, loaded.model);
    process.env.NVIDIA_API_KEY = `invalid ${key}`;
    assert.throws(() => loadConfig('development', root), error =>
      error.message.includes('NVIDIA_API_KEY') && !error.message.includes(key));
    process.env.NVIDIA_API_KEY = key;
    process.env.NVIDIA_MAX_TOKENS = '0';
    assert.throws(() => loadConfig('development', root), /NVIDIA_MAX_TOKENS/);
    process.env.NVIDIA_MAX_TOKENS = '512';
    process.env.NVIDIA_ENABLE_THINKING = 'no';
    assert.throws(() => loadConfig('development', root), /NVIDIA_ENABLE_THINKING/);
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(envPath, {force: true});
    rmdirSync(root);
  }
});

test('connection evidence is coalesced, sanitized and persisted across reopening SQLite', async t => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-diagnostics-'));
  const path = join(root, 'nexus.sqlite');
  let db = openDatabase(path);
  t.after(() => {
    db.close();
    rmSync(path);
    rmdirSync(root);
  });
  let response = streamResponse;
  let requests = 0;
  const registry = createProviderRegistry(config, async (url, options) => {
    requests++;
    assert.equal(url, 'https://integrate.api.nvidia.com/v1/chat/completions');
    assert.equal(options.headers.Authorization, `Bearer ${key}`);
    assert.deepEqual(JSON.parse(options.body), {
      model: modelId, messages: [{role: 'user', content: 'Reply with one word.'}],
      max_tokens: 4096, stream: true, chat_template_kwargs: {enable_thinking: true},
    });
    return response();
  });
  let diagnostics = connectionDiagnostics(registry, db);
  assert.equal(diagnostics.status(providerId).checks.reachability, 'Unknown');
  const inProgress = diagnostics.test(providerId);
  assert.equal(diagnostics.status(providerId).checks.reachability, 'Pending');
  assert.equal(diagnostics.test(providerId), inProgress);
  const success = await inProgress;
  assert.equal(requests, 1);
  assert.equal(success.providerHttpStatus, 200);
  assert.deepEqual(Object.values(success.checks), Array(4).fill('Verified'));
  assert.deepEqual(success.returnedModelIds, [modelId]);

  response = () => new Response(key, {status: 401});
  const logging = t.mock.method(console, 'warn', () => {});
  const denied = await diagnostics.test(providerId);
  assert.equal(denied.providerHttpStatus, 401);
  assert.deepEqual(Object.values(denied.checks), ['Verified', 'Failed', 'Unknown', 'Unknown']);
  assert.ok(!JSON.stringify(logging.mock.calls[0].arguments).includes(key));
  db.close();
  db = openDatabase(path);
  diagnostics = connectionDiagnostics(registry, db);
  const status = diagnostics.status(providerId);
  assert.deepEqual(status.lastVerification, denied);
  assert.deepEqual(status.lastSuccessfulVerification, success);
  assert.equal(status.history.length, 2);
  assert.ok(!JSON.stringify(status).includes(key));
  assert.ok(!readFileSync(path).includes(Buffer.from(key)));

  response = () => streamResponse('nvidia/other-model', false);
  const truncated = await diagnostics.test(providerId);
  assert.equal(truncated.checks.modelIdentifier, 'Failed');
  assert.equal(truncated.checks.streamingCompletion, 'Failed');
  response = () => streamResponse(key);
  const absentModel = await diagnostics.test(providerId);
  assert.equal(absentModel.checks.modelIdentifier, 'Unknown');
  assert.equal(absentModel.checks.streamingCompletion, 'Verified');
  assert.ok(!JSON.stringify(absentModel).includes(key));
  response = () => {throw new Error(key);};
  const offline = await diagnostics.test(providerId);
  assert.equal(offline.checks.reachability, 'Failed');
  assert.equal(offline.providerHttpStatus, null);
  assert.ok(!JSON.stringify(offline).includes(key));
});

test('existing chat endpoint streams completion text and sanitizes provider failures', async t => {
  let response = streamResponse;
  const app = express();
  const registry = createProviderRegistry(config, () => response());
  app.post('/api/chat', express.json(), chatHandler(registry.get(providerId)));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = messages => fetch(`http://127.0.0.1:${server.address().port}/api/chat`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({messages}),
  });
  const messages = [{role: 'user', content: 'Hello'}];
  const completed = await post(messages);
  assert.equal(completed.status, 200);
  assert.equal(completed.headers.get('content-type'), 'application/x-ndjson');
  assert.equal(await completed.text(), '{"text":"Héllo"}\n{"done":true}\n');
  assert.equal((await post([])).status, 400);

  const logging = t.mock.method(console, 'warn', () => {});
  response = () => new Response(key, {status: 429});
  const limited = await post(messages);
  assert.equal(limited.status, 429);
  assert.ok(!(await limited.text()).includes(key));
  assert.deepEqual(logging.mock.calls[0].arguments[1], {
    providerId, operation: 'chat', code: 'rate_limited', httpStatus: 429,
  });
});
