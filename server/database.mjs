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
      CREATE TABLE IF NOT EXISTS administrator (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        salt TEXT NOT NULL,
        password_hash TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS administrator_sessions (
        token_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS administrator_rate_limits (
        scope TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS model_settings (
        model_id TEXT PRIMARY KEY,
        max_tokens INTEGER NOT NULL CHECK (max_tokens BETWEEN 1 AND 32768),
        enable_thinking INTEGER NOT NULL CHECK (enable_thinking IN (0, 1)),
        active INTEGER NOT NULL CHECK (active IN (0, 1))
      );
      CREATE TABLE IF NOT EXISTS provider_secrets (
        provider_id TEXT PRIMARY KEY,
        ciphertext TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS administrator_audit (
        id INTEGER PRIMARY KEY,
        occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        action TEXT NOT NULL,
        target TEXT,
        details TEXT
      );
    `);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
