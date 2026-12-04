import {logProviderError, ProviderError} from './provider-errors.mjs';
import {performance} from 'node:perf_hooks';

const checkNames = ['reachability', 'authentication', 'modelIdentifier', 'streamingCompletion'];
const checksWithState = state => Object.fromEntries(checkNames.map(check => [check, state]));

export function connectionDiagnostics(registry, db, {beforeTest, record} = {}) {
  const pending = new Map();
  const insert = db.prepare(`INSERT INTO connection_tests (provider_id, model_id, verified, report)
    VALUES (?, ?, ?, ?)`);
  const historyQuery = db.prepare(`SELECT report FROM connection_tests
    WHERE provider_id = ? AND model_id = ? ORDER BY id DESC LIMIT 50`);
  const lastSuccessQuery = db.prepare(`SELECT report FROM connection_tests
    WHERE provider_id = ? AND model_id = ? AND verified = 1 ORDER BY id DESC LIMIT 1`);

  function getAdapter(id) {
    const adapter = registry.get(id);
    if (!adapter) throw new Error('Unknown provider.');
    return adapter;
  }

  async function run({provider, model, probe}) {
    const started = performance.now();
    let usage;
    const checks = checksWithState('Unknown');
    const returnedModels = new Set();
    let providerHttpStatus = null;
    let error = null;
    let startedStreaming = false;
    try {
      await probe({
        onStatus(status) {
          providerHttpStatus = status;
          checks.reachability = 'Verified';
          if (status >= 200 && status < 300) checks.authentication = 'Verified';
          if (status === 401 || status === 403) checks.authentication = 'Failed';
        },
        onModel(id) { returnedModels.add(id); },
        onUsage(value) { usage = value; },
        onStreamStart() { startedStreaming = true; },
      });
      checks.streamingCompletion = 'Verified';
    } catch (failure) {
      const safe = failure instanceof ProviderError ? failure : new ProviderError('connection_failed');
      error = safe.details();
      if (providerHttpStatus === null && safe.code !== 'credentials_missing') checks.reachability = 'Failed';
      if (startedStreaming || checks.authentication === 'Verified') checks.streamingCompletion = 'Failed';
      logProviderError(provider.id, 'connection-test', safe);
    }

    if (returnedModels.size) {
      checks.modelIdentifier = returnedModels.size === 1 && returnedModels.has(model.id) ? 'Verified' : 'Failed';
    }
    const verified = Object.values(checks).every(state => state === 'Verified');
    const report = {
      providerId: provider.id,
      providerName: provider.name,
      modelId: model.id,
      checkedAt: new Date().toISOString(),
      checks,
      providerHttpStatus,
      returnedModelIds: [...returnedModels],
      error,
    };
    insert.run(provider.id, model.id, Number(verified), JSON.stringify(report));
    record?.({operation: 'connection-test', outcome: verified ? 'success' : 'failed', httpStatus: providerHttpStatus,
      errorCode: error?.code ?? (verified ? null : checks.modelIdentifier === 'Failed' ? 'model_mismatch' : 'verification_incomplete'),
      usage, latencyMs: Math.round(performance.now() - started)});
    return report;
  }

  return {
    test(id) {
      beforeTest?.();
      const adapter = getAdapter(id);
      if (!pending.has(id)) {
        pending.set(id, run(adapter).finally(() => pending.delete(id)));
      }
      return pending.get(id);
    },
    status(id) {
      const {provider, model} = getAdapter(id);
      const history = historyQuery.all(id, model.id).map(row => JSON.parse(row.report));
      const lastVerification = history[0] ?? null;
      const success = lastSuccessQuery.get(id, model.id);
      return {
        providerId: id,
        providerName: provider.name,
        modelId: model.id,
        checks: pending.has(id) ? checksWithState('Pending') : lastVerification?.checks ?? checksWithState('Unknown'),
        lastVerification,
        lastSuccessfulVerification: success ? JSON.parse(success.report) : null,
        history,
      };
    },
  };
}
