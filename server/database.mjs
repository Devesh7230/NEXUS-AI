import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export function openDatabase(path) {
  mkdirSync(dirname(path), {recursive: true});
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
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
      CREATE TABLE IF NOT EXISTS provider_requests (
        id INTEGER PRIMARY KEY,
        finished_at TEXT NOT NULL,
        operation TEXT NOT NULL CHECK (operation IN ('chat', 'connection-test')),
        outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failed', 'cancelled')),
        http_status INTEGER,
        latency_ms INTEGER,
        error_code TEXT,
        input_tokens INTEGER,
        output_tokens INTEGER,
        total_tokens INTEGER
      );
      CREATE INDEX IF NOT EXISTS provider_requests_time ON provider_requests (finished_at);
      CREATE TABLE IF NOT EXISTS monitoring_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        settings TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at TEXT NOT NULL,
        severity TEXT NOT NULL,
        event TEXT NOT NULL,
        message TEXT NOT NULL,
        read_at TEXT
      );
      CREATE TABLE IF NOT EXISTS notification_state (
        event TEXT PRIMARY KEY
      );
      CREATE TABLE IF NOT EXISTS configuration_review (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        salt TEXT NOT NULL,
        trusted TEXT NOT NULL,
        observed TEXT NOT NULL,
        fields TEXT NOT NULL,
        revision INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        root TEXT NOT NULL,
        root_key TEXT NOT NULL UNIQUE,
        root_device TEXT NOT NULL,
        root_inode TEXT NOT NULL,
        registered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        availability TEXT NOT NULL DEFAULT 'available',
        UNIQUE (root_device, root_inode)
      );
      CREATE TABLE IF NOT EXISTS project_selection (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL
      );
      CREATE TABLE IF NOT EXISTS project_ai_policies (
        project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        file_reads INTEGER NOT NULL CHECK (file_reads IN (0, 1)),
        file_drafts INTEGER NOT NULL CHECK (file_drafts IN (0, 1)),
        git_summary INTEGER NOT NULL CHECK (git_summary IN (0, 1)),
        revision INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL DEFAULT 'New conversation',
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TABLE IF NOT EXISTS conversation_selection (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL
      );
      CREATE TABLE IF NOT EXISTS conversation_turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        mode TEXT NOT NULL CHECK (mode IN ('chat', 'inspection')),
        prompt TEXT NOT NULL,
        reply TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('pending', 'complete', 'interrupted'))
      );
      CREATE INDEX IF NOT EXISTS conversation_turns_by_conversation
        ON conversation_turns (conversation_id, id);
      CREATE TABLE IF NOT EXISTS conversation_projects (
        conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS conversation_project_turns (
        turn_id INTEGER PRIMARY KEY REFERENCES conversation_turns(id) ON DELETE CASCADE,
        project_id INTEGER NOT NULL,
        policy_revision INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS diagnostic_runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        instance_id TEXT NOT NULL,
        proposal TEXT NOT NULL,
        digest TEXT NOT NULL,
        state TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        exit_code INTEGER,
        duration_ms INTEGER,
        truncated INTEGER
      );
    `);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('conversation_project_turns') WHERE name = 'policy_revision'").get()) {
      db.exec('ALTER TABLE conversation_project_turns ADD COLUMN policy_revision INTEGER NOT NULL DEFAULT 0');
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
