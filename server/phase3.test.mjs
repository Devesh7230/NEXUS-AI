import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import express from 'express';
import {localRequest} from './admin-auth.mjs';
import {openDatabase} from './database.mjs';
import {createProviderRegistry, storedProviderSettings} from './providers.mjs';
import {settingsApi} from './settings-api.mjs';

const password = 'a local test passphrase';
const modelId = 'nvidia/nemotron-3-ultra-550b-a55b';
const configuration = {maxTokens: 900, enableThinking: false, active: true};

test('administrator setup, scope, expiry, rate limits, encrypted credentials and model lifecycle', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-admin-'));
  const databasePath = join(directory, 'nexus.sqlite');
  const keyPath = join(directory, 'provider.key');
  const config = {
    databasePath,
    provider: {id: 'nvidia-build', name: 'NVIDIA Build', baseUrl: 'https://integrate.api.nvidia.com/v1', timeoutMs: 1000},
    model: {...configuration, id: modelId, capability: 'chat'},
    getNvidiaApiKey: () => 'environment-test-key',
  };
  const db = openDatabase(databasePath);
  const settings = storedProviderSettings(config, db);
  let calls = 0;
  let expectedCredential = config.getNvidiaApiKey();
  const registry = createProviderRegistry(config, async (_url, init) => {
    calls++;
    assert.equal(init.headers.Authorization, 'Bearer ' + expectedCredential);
    const request = JSON.parse(init.body);
    assert.equal(request.model, modelId);
    assert.equal(request.max_tokens, expectedCredential === config.getNvidiaApiKey() ? 900 : 1100);
    const event = JSON.stringify({model: modelId, choices: [{delta: {content: 'ready'}}]});
    return new Response(`data: ${event}\n\ndata: [DONE]\n\n`, {headers: {'Content-Type': 'text/event-stream'}});
  }, settings);
  let timestamp = 1_795_000_000_000;
  const app = express();
  app.use('/api/admin', settingsApi(db, registry, settings, () => timestamp));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    for (const path of [keyPath, databasePath]) rmSync(path, {force: true});
    rmdirSync(directory);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  const request = (path, method = 'GET', body, headers = {}) =>
    fetch(origin + '/api/admin/' + path, {
      method,
      headers: {
        ...(cookie ? {Cookie: cookie} : {}),
        ...(method === 'GET' ? {} : {Origin: origin, 'Content-Type': 'application/json'}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const status = () => request('status').then(response => response.json());
  assert.deepEqual(await status(), {setupRequired: true, authenticated: false});
  assert.equal((await request('settings')).status, 401);
  assert.equal((await request('audit')).status, 401);
  assert.equal((await request('setup', 'POST', {password}, {Origin: 'http://example.test'})).status, 403);
  assert.equal((await request('setup', 'POST', {password: 'too short'})).status, 400);

  const setups = await Promise.all([request('setup', 'POST', {password}), request('setup', 'POST', {password})]);
  assert.deepEqual(setups.map(response => response.status).sort(), [201, 409]);
  const setup = setups.find(response => response.status === 201);
  const header = setup.headers.get('set-cookie');
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Strict/i);
  assert.match(header, /Path=\/api\/admin/i);
  assert.match(header, /Max-Age=28800/i);
  cookie = header.split(';')[0];
  assert.equal((await status()).authenticated, true);
  const row = db.prepare('SELECT salt, password_hash FROM administrator').get();
  assert.match(row.salt, /^[a-f0-9]{32}$/);
  assert.match(row.password_hash, /^[a-f0-9]{128}$/);
  assert.doesNotMatch(JSON.stringify(row), new RegExp(password));
  assert.ok(!readFileSync(databasePath).includes(Buffer.from(cookie.split('=')[1])));

  for await (const text of registry.get('nvidia-build').stream([{role: 'user', content: 'hello'}])) assert.equal(text, 'ready');
  const initial = await (await request('settings')).json();
  assert.equal(initial.providers[0].models[0].id, modelId);
  assert.equal(initial.providers[0].credentialSource, 'environment');
  assert.equal(initial.specialistSlots.length, 4);
  assert.ok(!JSON.stringify(initial).includes(expectedCredential));
  const primaryPath = 'models/' + encodeURIComponent(modelId);
  assert.equal((await request(primaryPath, 'DELETE', {})).status, 409);
  assert.equal((await request(primaryPath, 'PUT', {...configuration, active: false})).status, 400);
  assert.equal((await request(primaryPath, 'PUT', {...configuration, maxTokens: 1100})).status, 200);
  const extraId = 'example/saved-chat-config';
  const extraPath = 'models/' + encodeURIComponent(extraId);
  assert.equal((await request('models', 'POST', {id: extraId, ...configuration, maxTokens: 0})).status, 400);
  assert.equal((await request('models', 'POST', {id: extraId, ...configuration})).status, 201);
  assert.equal((await request('models', 'POST', {id: extraId, ...configuration})).status, 409);
  assert.equal((await request(extraPath, 'PUT', {...configuration, active: false})).status, 200);
  assert.equal(registry.get('nvidia-build', extraId), undefined);
  assert.equal((await request(extraPath, 'PUT', configuration)).status, 200);
  assert.equal(registry.get('nvidia-build', extraId).model.id, extraId);
  assert.equal((await request(extraPath, 'DELETE', {})).status, 204);
  assert.equal((await request(extraPath, 'DELETE', {})).status, 404);

  const credential = 'providers/nvidia-build/credential';
  const newKey = 'replacement-test-key';
  assert.equal((await request(credential, 'PUT', {password: 'incorrect credential confirmation', apiKey: newKey})).status, 403);
  assert.equal((await request(credential, 'PUT', {password, apiKey: newKey})).status, 204);
  assert.equal(settings.secrets.get('nvidia-build'), newKey);
  const anotherConnection = openDatabase(databasePath);
  try {
    const persisted = storedProviderSettings(config, anotherConnection);
    assert.equal(persisted.secrets.get('nvidia-build'), newKey);
    assert.equal(persisted.models.get().maxTokens, 1100);
  } finally {
    anotherConnection.close();
  }
  assert.ok(!readFileSync(databasePath).includes(Buffer.from(newKey)));
  assert.equal(readFileSync(keyPath).length, 32);
  const updated = await (await request('settings')).json();
  assert.equal(updated.providers[0].credentialSource, 'encrypted');
  assert.ok(!JSON.stringify(updated).includes(newKey));
  expectedCredential = newKey;
  for await (const text of registry.get('nvidia-build').stream([{role: 'user', content: 'hello'}])) assert.equal(text, 'ready');
  assert.equal(calls, 2);
  const audit = await (await request('audit')).json();
  assert.ok(audit.events.some(event => event.action === 'provider-credential-updated'));
  assert.ok(audit.events.some(event => event.details?.current?.maxTokens === 1100));
  assert.ok(!JSON.stringify(audit).includes(newKey));

  timestamp += 8 * 60 * 60 * 1000;
  assert.equal((await status()).authenticated, false);
  assert.equal((await request('settings')).status, 401);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await request('login', 'POST', {password: 'an incorrect password'})).status, 401);
  }
  const throttled = await request('login', 'POST', {password});
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get('retry-after'), '900');
  timestamp += 15 * 60 * 1000;
  const login = await request('login', 'POST', {password});
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('logout', 'POST', {})).status, 204);
  assert.equal((await request('settings')).status, 401);
});

test('a LAN peer is denied even with a forged localhost Host header', () => {
  const req = {headers: {host: '127.0.0.1:3000'}, socket: {remoteAddress: '192.168.1.10'}, method: 'GET'};
  const res = {
    status(code) {assert.equal(code, 403); return this;},
    json(value) {assert.match(value.error, /local connection/);},
  };
  localRequest(req, res, () => assert.fail('LAN peer reached administrator middleware'));
});
