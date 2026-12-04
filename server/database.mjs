import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export function openDatabase(path) {
  mkdirSync(dirname(path), {recursive: true});
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS connection_tests (
        id INTEGER PRIMARY KEY,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        verified INTEGER NOT NULL CHECK (verified IN (0, 1)),
        report TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS connection_tests_by_model
        ON connection_tests (provider_id, model_id, id DESC);
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
