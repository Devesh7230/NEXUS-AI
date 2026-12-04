import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import express from 'express';
import {openDatabase} from './database.mjs';
import {createMonitoring, hostMetrics, providerOperations} from './monitoring.mjs';
import {createProviderRegistry, storedProviderSettings} from './providers.mjs';
import {settingsApi} from './settings-api.mjs';

const providerId = 'nvidia-build';
const modelId = 'nvidia/nemotron-3-ultra-550b-a55b';
const makeConfig = (databasePath, credential = () => 'local-test-key') => ({
  databasePath, provider: {id: providerId, name: 'NVIDIA Build', baseUrl: 'https://integrate.api.nvidia.com/v1', timeoutMs: 3000},
  model: {id: modelId, capability: 'chat', maxTokens: 4096, enableThinking: true},
  getNvidiaApiKey: credential,
});

function temporaryDatabase() {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-phase4-'));
  const path = join(directory, 'nexus.sqlite');
  function cleanup() {
    for (const name of ['nexus.sqlite', 'provider.key']) rmSync(join(directory, name), {force: true});
    rmdirSync(directory);
  }
  return {directory, path, cleanup};
}

test('provider-reported usage persists, aggregates by UTC, and leaves provider quota unavailable', async t => {
  const {path, cleanup} = temporaryDatabase();
  const config = makeConfig(path);
  let now = Date.parse('2026-11-30T23:59:59Z');
  let withUsage = true;
  const registry = createProviderRegistry(config, () => {
    const content = JSON.stringify({model: modelId, choices: [{delta: {content: 'ok'}}]});
    const usage = withUsage ? 'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n' : '';
    return new Response(`data: ${content}\n\n${usage}data: [DONE]\n\n`, {headers: {'content-type': 'text/event-stream'}});
  });
  let db = openDatabase(path);
  t.after(() => { db.close(); cleanup(); });
  let store = createMonitoring(db, path, {now: () => now, registry, providerId});
  async function chat() {
    const stream = store.observe(registry.get(providerId)).stream([{role: 'user', content: 'test prompt'}]);
    for await (const value of stream) assert.equal(value, 'ok');
  }
  await chat();
  now = Date.parse('2026-12-01T23:59:59Z');
  await chat();
  now = Date.parse('2026-12-02T00:00:00Z');
  withUsage = false;
  await chat();
  db.close();
  db = openDatabase(path);
  store = createMonitoring(db, path, {now: () => now, registry, providerId});
  const dashboard = store.dashboard();
  assert.equal(dashboard.usage.daily.requests, 1);
  assert.equal(dashboard.usage.daily.totalTokens, null);
  assert.equal(dashboard.usage.monthly.requests, 2);
  assert.equal(dashboard.usage.monthly.reportedTotals, 1);
  assert.deepEqual([dashboard.usage.monthly.inputTokens, dashboard.usage.monthly.outputTokens,
    dashboard.usage.monthly.totalTokens], [3, 2, 5]);
  assert.equal(dashboard.usage.history.length, 3);
  assert.equal(dashboard.quota.provider, null);
  assert.equal(dashboard.quota.localMonthlyLimit, null);
  assert.equal(dashboard.quota.localPercent, null);
  assert.ok(!JSON.stringify(dashboard).includes('test prompt'));
});

test('local monitoring, thresholds, deduplication, unread state and disable settings', t => {
  const {directory, path, cleanup} = temporaryDatabase();
  const real = hostMetrics(directory);
  assert.ok(real.ram.total > 0);
  assert.ok(real.disk.total > 0);
  assert.equal(real.cpuPercent, null);
  const db = openDatabase(path);
  const config = makeConfig(path);
  let samples = 0;
  let now = Date.parse('2026-12-01T02:00:00Z');
  let unhealthy = false;
  const store = createMonitoring(db, path, {registry: createProviderRegistry(config), providerId, now: () => now,
    sampleHost() {
      samples++;
      if (unhealthy) throw new Error('private diagnostic details');
      return {cpu: {idle: 5, total: 100}, cpuPercent: 95, ram: {used: 90, total: 100}, disk: {used: 96, total: 100}};
    }});
  t.after(() => { store.stop(); db.close(); cleanup(); });
  store.start();
  assert.equal(store.dashboard().infrastructure.sample.disk.percent, 96);
  assert.deepEqual(store.notices().map(item => item.event).sort(), ['cpu', 'disk', 'ram']);
  const {id} = store.notices()[0];
  store.markRead(id);
  assert.ok(store.notices().find(item => item.id === id).readAt);
  store.markAllRead();
  assert.ok(store.notices().every(item => item.readAt));
  assert.equal(store.updateSettings({...store.getSettings(), intervalSeconds: 1}), null);
  store.updateSettings({...store.getSettings(), enabled: false, monthlyTokenLimit: 100});
  assert.equal(samples, 1);
  assert.equal(store.dashboard().infrastructure.sample, null);
  store.record({operation: 'chat', outcome: 'success', usage: {total_tokens: 26}});
  assert.equal(store.notices().length, 3);
  unhealthy = true;
  store.updateSettings({...store.getSettings(), enabled: true});
  assert.equal(samples, 2);
  assert.ok(store.notices().some(item => item.event === 'server-health'));
  assert.ok(!JSON.stringify(store.notices()).includes('private diagnostic'));
  store.record({operation: 'chat', outcome: 'success', usage: {total_tokens: 74}});
  const usageEvents = () => store.notices().filter(item => item.event.startsWith('usage-'));
  assert.equal(usageEvents().length, 5);
  store.record({operation: 'chat', outcome: 'success', usage: {total_tokens: 74}});
  assert.equal(usageEvents().length, 5);
  store.clearNotices();
  store.record({operation: 'chat', outcome: 'success', usage: {total_tokens: 90}});
  assert.equal(store.notices().length, 0);
  now = Date.parse('2027-01-01T02:00:00Z');
  store.record({operation: 'chat', outcome: 'success', usage: {total_tokens: 26}});
  assert.deepEqual(usageEvents().map(item => item.event), ['usage-2027-01-25']);
});

test('administrator endpoints review drift, preserve trusted edits, and sanitize provider errors', async t => {
  const {path, cleanup} = temporaryDatabase();
  const db = openDatabase(path);
  const password = 'phase four test password';
  let credential = 'initial-local-key';
  const config = makeConfig(path, () => credential);
  const settings = storedProviderSettings(config, db);
  let requests = 0;
  const registry = createProviderRegistry(config, () => {
    requests++;
    return new Response(credential, {status: 401});
  }, settings);
  const operations = providerOperations(db, config, settings, registry);
  const app = express().use('/api/admin', settingsApi(db, registry, settings, undefined, operations));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
    cleanup();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  let cookie;
  const request = (path, method = 'GET', body = {}) => fetch(origin + '/api/admin/' + path, {
    method, headers: {Origin: origin, ...(cookie ? {Cookie: cookie} : {}),
      ...(method === 'GET' ? {} : {'Content-Type': 'application/json'})},
    body: method === 'GET' ? undefined : JSON.stringify(body),
  });
  assert.equal((await request('usage')).status, 401);
  assert.equal((await request('notifications')).status, 401);
  assert.equal((await request('usage/test', 'POST')).status, 401);
  const setup = await request('setup', 'POST', {password});
  assert.equal(setup.status, 201);
  cookie = setup.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('models/' + encodeURIComponent(modelId), 'PUT',
    {maxTokens: 1000, enableThinking: false, active: true})).status, 200);
  const status = async () => (await request('usage')).json();
  assert.equal((await status()).configurationReview.paused, false);
  credential = 'unexpected-local-key';
  const observed = await status();
  assert.equal(observed.configurationReview.paused, true);
  assert.deepEqual(observed.configurationReview.fields, ['credential']);
  assert.throws(() => operations.review.requireApproved(), /paused/);
  assert.equal((await request('usage/test', 'POST')).status, 503);
  assert.equal(requests, 0);
  const audit = await (await request('audit')).json();
  assert.equal(audit.events.filter(event => event.action === 'unexpected-configuration-change').length, 1);
  const revision = observed.configurationReview.revision;
  assert.equal((await request('usage/review', 'POST', {password, revision: revision - 1})).status, 409);
  assert.equal((await request('usage/review', 'POST', {password, revision})).status, 204);
  assert.equal((await status()).configurationReview.paused, false);
  assert.equal((await request('usage/test', 'POST')).status, 200);
  assert.equal(requests, 1);
  const dashboard = await status();
  assert.equal(dashboard.diagnostics.checks.authentication, 'Failed');
  assert.equal(dashboard.provider.lastFailure.httpStatus, 401);
  assert.equal(dashboard.infrastructure.failures, 1);
  const {notifications} = await (await request('notifications')).json();
  assert.deepEqual(notifications.map(item => item.event).sort(),
    ['configuration-change', 'provider-authentication', 'verification-failed']);
  for (const value of [dashboard, audit, notifications]) assert.ok(!JSON.stringify(value).includes(credential));
  assert.equal((await request('notifications', 'DELETE')).status, 400);
  assert.equal((await request('notifications', 'DELETE', {confirm: true})).status, 204);
  assert.deepEqual((await (await request('notifications')).json()).notifications, []);
});
