import {statfsSync} from 'node:fs';
import {cpus, freemem, totalmem} from 'node:os';
import {dirname} from 'node:path';
import {performance} from 'node:perf_hooks';
import {ProviderError} from './provider-errors.mjs';
import {configurationReview} from './config-review.mjs';
import {connectionDiagnostics} from './connection-diagnostics.mjs';

const defaults = {
  enabled: true, intervalSeconds: 60, monthlyTokenLimit: null,
  usageThresholds: [25, 50, 75, 90, 100],
  cpuThreshold: 90, ramThreshold: 90, diskThreshold: 90,
  preferences: {usage: true, provider: true, infrastructure: true},
};

const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const utc = value => new Date(value).toISOString();
const percent = (used, total) => total > 0 ? Math.round(used / total * 1000) / 10 : null;

function cpuTotals() {
  return cpus().reduce(({idle, total}, {times}) => ({
    idle: idle + times.idle, total: total + Object.values(times).reduce((sum, time) => sum + time, 0),
  }), {idle: 0, total: 0});
}

export function hostMetrics(directory, previousCpu) {
  const cpu = cpuTotals();
  const elapsed = cpu.total - (previousCpu?.total ?? cpu.total);
  const ramTotal = totalmem();
  let disk = null;
  try {
    const stats = statfsSync(directory);
    const total = stats.blocks * stats.bsize;
    disk = {used: total - stats.bavail * stats.bsize, total};
  } catch {
    // CPU and memory can still be reported if volume statistics are unavailable.
  }
  return {
    cpu,
    cpuPercent: elapsed > 0 ? percent(elapsed - (cpu.idle - previousCpu.idle), elapsed) : null,
    ram: {used: ramTotal - freemem(), total: ramTotal},
    disk,
  };
}

function validate(input) {
  const {enabled, intervalSeconds, monthlyTokenLimit, usageThresholds, cpuThreshold, ramThreshold, diskThreshold, preferences} = input ?? {};
  if (typeof enabled !== 'boolean' || !integer(intervalSeconds, 15, 3600) ||
      !(monthlyTokenLimit === null || integer(monthlyTokenLimit, 1, Number.MAX_SAFE_INTEGER)) ||
      !Array.isArray(usageThresholds) || !usageThresholds.length || usageThresholds.length > 100 ||
      usageThresholds.some(value => !integer(value, 1, 100)) ||
      ![cpuThreshold, ramThreshold, diskThreshold].every(value => integer(value, 1, 100)) ||
      !['usage', 'provider', 'infrastructure'].every(key => typeof preferences?.[key] === 'boolean')) return null;
  return {enabled, intervalSeconds, monthlyTokenLimit, usageThresholds: [...new Set(usageThresholds)].sort((a, b) => a - b),
    cpuThreshold, ramThreshold, diskThreshold,
    preferences: {usage: preferences.usage, provider: preferences.provider, infrastructure: preferences.infrastructure}};
}

export function createMonitoring(db, databasePath, {now = Date.now, sampleHost = hostMetrics, registry, providerId,
  checkConfiguration} = {}) {
  const settingsRow = db.prepare('SELECT settings FROM monitoring_settings WHERE id = 1');
  const save = db.prepare('INSERT OR REPLACE INTO monitoring_settings VALUES (1, ?)');
  const getSettings = () => JSON.parse(settingsRow.get()?.settings ?? JSON.stringify(defaults));
  const enter = db.prepare('INSERT OR IGNORE INTO notification_state VALUES (?)');
  const leave = db.prepare('DELETE FROM notification_state WHERE event = ?');
  const addNotice = db.prepare('INSERT INTO notifications (created_at, severity, event, message) VALUES (?, ?, ?, ?)');
  const insert = db.prepare(`INSERT INTO provider_requests (finished_at, operation, outcome, http_status, latency_ms,
    error_code, input_tokens, output_tokens, total_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const aggregate = db.prepare(`SELECT count(*) AS requests, count(total_tokens) AS reportedTotals,
    count(input_tokens) AS reportedInputs, count(output_tokens) AS reportedOutputs,
    sum(input_tokens) AS inputTokens, sum(output_tokens) AS outputTokens, sum(total_tokens) AS totalTokens
    FROM provider_requests WHERE finished_at >= ? AND finished_at <= ?`);
  const recent = db.prepare(`SELECT finished_at AS finishedAt, operation, outcome, http_status AS httpStatus,
    latency_ms AS latencyMs, error_code AS errorCode, input_tokens AS inputTokens, output_tokens AS outputTokens,
    total_tokens AS totalTokens FROM provider_requests ORDER BY id DESC LIMIT 100`);
  const last = db.prepare(`SELECT finished_at AS finishedAt, http_status AS httpStatus, error_code AS errorCode
    FROM provider_requests WHERE outcome = ? ORDER BY id DESC LIMIT 1`);
  const latest = db.prepare(`SELECT outcome FROM provider_requests WHERE outcome <> 'cancelled' ORDER BY id DESC LIMIT 1`);
  const infrastructureStats = db.prepare(`SELECT count(CASE WHEN outcome = 'failed' THEN 1 END) AS failures,
    round(avg(latency_ms)) AS meanLatencyMs FROM provider_requests`);
  const getNotices = db.prepare(`SELECT id, created_at AS createdAt, severity, event, message, read_at AS readAt
    FROM notifications ORDER BY id DESC LIMIT 100`);
  const mark = db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL');
  const markAll = db.prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL');
  const clear = db.prepare('DELETE FROM notifications');
  let timer;
  let cpu;
  let sample = null;
  let active = false;
  const directory = dirname(databasePath);

  function signal(event, severity, message, condition) {
    if (!condition) { leave.run(event); return; }
    if (enter.run(event).changes) addNotice.run(utc(now()), severity, event, message);
  }

  function totals() {
    const end = utc(now());
    return {
      daily: aggregate.get(end.slice(0, 10), end),
      monthly: aggregate.get(end.slice(0, 7), end),
    };
  }

  function usageAlert(settings) {
    if (!settings.enabled || !settings.preferences.usage || !settings.monthlyTokenLimit) return;
    const used = totals().monthly.totalTokens;
    if (used === null) return;
    for (const threshold of settings.usageThresholds) {
      if (used / settings.monthlyTokenLimit * 100 < threshold) continue;
      signal(`usage-${utc(now()).slice(0, 7)}-${threshold}`, threshold >= 90 ? 'high' : 'warning',
        `Confirmed usage reached ${threshold}% of the configured monthly token limit.`, true);
    }
  }

  function providerAlerts(settings, operation, outcome, code, status) {
    if (!settings.enabled || !settings.preferences.provider || outcome === 'cancelled') return;
    if (operation === 'connection-test') signal('verification-failed', 'warning', 'A connection verification did not pass all checks.', outcome === 'failed');
    if (outcome === 'success') {
      for (const event of ['provider-disconnected', 'provider-authentication', 'model-unavailable']) leave.run(event);
      return;
    }
    if (code === 'connection_failed' || code === 'timed_out' || status >= 500) {
      signal('provider-disconnected', 'high', 'The provider request failed to connect, timed out, or returned a server error.', true);
    }
    if (code === 'access_denied' || code === 'credentials_missing') {
      signal('provider-authentication', 'high', 'Provider credentials are missing or access was rejected.', true);
    }
    if (status === 404 || code === 'model_mismatch') signal('model-unavailable', 'high', 'The configured model or endpoint was unavailable, or the provider reported a different model.', true);
  }

  function record({operation, outcome, httpStatus = null, latencyMs = null, errorCode = null, usage = {}}) {
    if (!['chat', 'connection-test'].includes(operation)) throw new Error('Unknown provider operation');
    const token = value => integer(value, 0, Number.MAX_SAFE_INTEGER) ? value : null;
    insert.run(utc(now()), operation, outcome, httpStatus, latencyMs, errorCode,
      token(usage.prompt_tokens), token(usage.completion_tokens), token(usage.total_tokens));
    const settings = getSettings();
    providerAlerts(settings, operation, outcome, errorCode, httpStatus);
    usageAlert(settings);
  }

  function sampleOnce() {
    const settings = getSettings();
    if (!settings.enabled) return;
    try {
      checkConfiguration?.();
      const {cpu: next, cpuPercent, ram, disk} = sampleHost(directory, cpu);
      cpu = next;
      sample = {sampledAt: utc(now()), health: disk ? 'Healthy' : 'Degraded', cpuPercent,
        ram: {...ram, percent: percent(ram.used, ram.total)}, disk: disk && {...disk, percent: percent(disk.used, disk.total)}};
      if (settings.preferences.infrastructure) {
        signal('server-health', 'high', 'The local backend could not collect disk metrics.', !disk);
        for (const [kind, value, threshold] of [
          ['CPU', cpuPercent, settings.cpuThreshold], ['RAM', sample.ram.percent, settings.ramThreshold],
          ['Disk', sample.disk?.percent ?? null, settings.diskThreshold],
        ]) {
          if (value !== null) signal(kind.toLowerCase(), 'warning', `${kind} usage reached the configured warning threshold.`, value >= threshold);
        }
      }
    } catch {
      sample = {sampledAt: utc(now()), health: 'Degraded', cpuPercent: null, ram: null, disk: null};
      if (settings.preferences.infrastructure) signal('server-health', 'high', 'The local backend could not collect infrastructure metrics.', true);
    }
  }

  function schedule() {
    clearInterval(timer);
    timer = undefined;
    const settings = getSettings();
    if (!active || !settings.enabled) { cpu = undefined; sample = null; return; }
    sampleOnce();
    timer = setInterval(sampleOnce, settings.intervalSeconds * 1000);
    timer.unref();
  }

  function observe(adapter) {
    return {
      ...adapter,
      async *stream(messages, observer = {}) {
        const started = performance.now();
        let httpStatus = null;
        let usage = {};
        let errorCode = null;
        let outcome = 'cancelled';
        try {
          yield* adapter.stream(messages, {...observer,
            onStatus(status) { httpStatus = status; observer.onStatus?.(status); },
            onUsage(value) { usage = value; },
            onModel(id) {
              if (id !== adapter.model.id) errorCode = 'model_mismatch';
              observer.onModel?.(id);
            },
          });
          outcome = errorCode ? 'failed' : 'success';
        } catch (error) {
          if (!observer.signal?.aborted) {
            outcome = 'failed';
            errorCode = error instanceof ProviderError ? error.code : 'connection_failed';
          }
          throw error;
        } finally {
          try {
            record({operation: 'chat', outcome, httpStatus, errorCode, usage, latencyMs: Math.round(performance.now() - started)});
          } catch {
            console.warn('[monitoring] Unable to store provider request telemetry.');
          }
        }
      },
    };
  }

  return {
    start() { active = true; schedule(); },
    stop() { active = false; schedule(); },
    getSettings,
    updateSettings(input) {
      const value = validate(input);
      if (!value) return null;
      save.run(JSON.stringify(value));
      schedule();
      usageAlert(value);
      return value;
    },
    record,
    signal,
    securityNotice(message) { addNotice.run(utc(now()), 'high', 'configuration-change', message); },
    observe,
    notices() { return getNotices.all(); },
    markRead(id) { return mark.run(utc(now()), id).changes; },
    markAllRead() { markAll.run(utc(now())); },
    clearNotices() { clear.run(); },
    dashboard() {
      const settings = getSettings();
      const {provider, model} = registry.get(providerId);
      const lastFailure = last.get('failed') ?? null;
      const usage = totals();
      return {
        provider: {name: provider.name, model: model.id, endpoint: provider.baseUrl + '/chat/completions',
          status: latest.get()?.outcome === 'success' ? 'Connected' : latest.get() ? 'Request failed' : 'Unknown',
          lastSuccess: last.get('success') ?? null, lastFailure,
          latestError: lastFailure?.errorCode ? new ProviderError(lastFailure.errorCode).message : null},
        usage: {...usage, history: recent.all(), source: 'provider-reported'},
        quota: {provider: null, localMonthlyLimit: settings.monthlyTokenLimit,
          localPercent: settings.monthlyTokenLimit && usage.monthly.totalTokens !== null
            ? percent(usage.monthly.totalTokens, settings.monthlyTokenLimit) : null},
        infrastructure: {enabled: settings.enabled, sample, uptimeSeconds: Math.floor(process.uptime()),
          ...infrastructureStats.get()},
      };
    },
  };
}

export function providerOperations(db, config, settings, registry) {
  const providerId = config.provider.id;
  const monitoring = createMonitoring(db, config.databasePath, {
    registry, providerId, checkConfiguration: () => review.check(),
  });
  const review = configurationReview(db, config, settings, monitoring);
  review.check();
  const diagnostics = connectionDiagnostics(registry, db, {
    beforeTest: () => review.requireApproved(),
    record: entry => {
      try { monitoring.record(entry); }
      catch { console.warn('[monitoring] Unable to store connection test telemetry.'); }
    },
  });
  return {monitoring, review, diagnostics, providerId};
}
