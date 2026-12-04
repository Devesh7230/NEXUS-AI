export const specialistSlots = [
  {id: 'image-generation', label: 'Image generation'},
  {id: 'image-understanding', label: 'Image understanding'},
  {id: 'speech-to-text', label: 'Speech-to-text'},
  {id: 'text-to-speech', label: 'Text-to-speech'},
];

export function modelSettings(db, primary) {
  const read = db.prepare('SELECT * FROM model_settings WHERE model_id = ?');
  const list = db.prepare('SELECT * FROM model_settings WHERE model_id <> ? ORDER BY model_id');
  const insert = db.prepare('INSERT OR IGNORE INTO model_settings VALUES (?, ?, ?, ?)');
  const update = db.prepare('UPDATE model_settings SET max_tokens = ?, enable_thinking = ?, active = ? WHERE model_id = ?');
  const savePrimary = db.prepare(`INSERT INTO model_settings VALUES (?, ?, ?, 1)
    ON CONFLICT(model_id) DO UPDATE SET max_tokens = excluded.max_tokens,
      enable_thinking = excluded.enable_thinking, active = 1`);
  const remove = db.prepare('DELETE FROM model_settings WHERE model_id = ?');

  function fromRow(row) {
    return {
      id: row.model_id, capability: 'chat', maxTokens: row.max_tokens,
      enableThinking: Boolean(row.enable_thinking), active: Boolean(row.active),
      primary: row.model_id === primary.id,
    };
  }

  function primaryModel() {
    const row = read.get(primary.id);
    return row ? fromRow(row) : {...primary, active: true, primary: true};
  }

  function validated(input) {
    return Number.isInteger(input?.maxTokens) && input.maxTokens >= 1 && input.maxTokens <= 32768 &&
      typeof input.enableThinking === 'boolean' && typeof input.active === 'boolean';
  }

  return {
    get(id = primary.id) {
      if (id === primary.id) return primaryModel();
      const row = read.get(id);
      return row ? fromRow(row) : undefined;
    },
    list() {
      return [primaryModel(), ...list.all(primary.id).map(fromRow)];
    },
    create(input) {
      const id = input?.id;
      if (typeof id !== 'string' || id.length > 200 ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id) || !validated(input)) {
        return 400;
      }
      if (id === primary.id || !insert.run(id, input.maxTokens, Number(input.enableThinking), Number(input.active)).changes) return 409;
      return 201;
    },
    update(id, input) {
      if (!validated(input) || (id === primary.id && !input.active)) return 400;
      if (id === primary.id) {
        savePrimary.run(id, input.maxTokens, Number(input.enableThinking));
      } else if (!update.run(input.maxTokens, Number(input.enableThinking), Number(input.active), id).changes) {
        return 404;
      }
      return 200;
    },
    delete(id) {
      if (id === primary.id) return 409;
      return remove.run(id).changes ? 204 : 404;
    },
  };
}
