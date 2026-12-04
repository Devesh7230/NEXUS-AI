import {createHmac, randomBytes} from 'node:crypto';
import {ProviderError} from './provider-errors.mjs';

export function configurationReview(db, config, settings, monitoring) {
  const read = db.prepare('SELECT * FROM configuration_review WHERE id = 1');
  const initialize = db.prepare('INSERT INTO configuration_review VALUES (1, ?, ?, ?, ?, 0)');
  const update = db.prepare('UPDATE configuration_review SET trusted = ?, observed = ?, fields = ?, revision = ? WHERE id = 1');
  const admin = db.prepare('SELECT salt, password_hash FROM administrator WHERE id = 1');
  const audit = db.prepare('INSERT INTO administrator_audit (action, target, details) VALUES (?, ?, ?)');
  const encode = JSON.stringify;

  function snapshot(salt) {
    const fingerprint = value => createHmac('sha256', salt).update(encode(value)).digest('hex');
    let credential;
    try {
      credential = [settings.secrets.source(config.provider.id), settings.secrets.get(config.provider.id)];
    } catch {
      credential = ['unreadable'];
    }
    const model = settings.models.get();
    const {id, baseUrl} = config.provider;
    return {
      provider: fingerprint(id),
      endpoint: fingerprint(baseUrl),
      model: fingerprint([model.id, model.active, model.maxTokens, model.enableThinking]),
      credential: fingerprint(credential),
      administrator: fingerprint(admin.get() ?? null),
    };
  }

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function inspect() {
    let row = read.get();
    if (!row) {
      const salt = randomBytes(32).toString('hex');
      const value = encode(snapshot(salt));
      initialize.run(salt, value, value, '[]');
      row = read.get();
    }
    const current = snapshot(row.salt);
    const observed = JSON.parse(row.observed);
    const changed = Object.keys(current).filter(field => current[field] !== observed[field]);
    const fields = [...new Set([...JSON.parse(row.fields), ...changed])];
    if (changed.length) {
      update.run(row.trusted, encode(current), encode(fields), ++row.revision);
      audit.run('unexpected-configuration-change', 'provider-operations', encode({fields: changed}));
      monitoring.securityNotice(`Unexpected configuration change detected (${changed.join(', ')}). Provider operations are paused.`);
    }
    return {paused: fields.length > 0, fields, revision: row.revision};
  }

  return {
    check() { return transaction(inspect); },
    requireApproved() {
      if (transaction(inspect).paused) throw new ProviderError('review_required');
    },
    // Called within the authenticated mutation's transaction.
    approveFields(fields) {
      const row = read.get();
      if (!row) return;
      const trusted = JSON.parse(row.trusted);
      const observed = JSON.parse(row.observed);
      const current = snapshot(row.salt);
      for (const field of fields) trusted[field] = observed[field] = current[field];
      update.run(encode(trusted), encode(observed), row.fields, row.revision);
    },
    review(revision) {
      return transaction(() => {
        const state = inspect();
        if (!state.paused || state.revision !== revision) return false;
        const row = read.get();
        update.run(row.observed, row.observed, '[]', row.revision + 1);
        audit.run('configuration-reviewed', 'provider-operations', encode({fields: state.fields}));
        return true;
      });
    },
  };
}
