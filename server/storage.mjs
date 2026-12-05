import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

export function openStorage(root) {
  const directory = join(root, '.nexus');
  mkdirSync(directory, {recursive: true});
  const db = new DatabaseSync(join(directory, 'nexus.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS nexus_admin_sessions (
      token_hash TEXT PRIMARY KEY, credential_id TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS saved_chats (
      id TEXT PRIMARY KEY, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS saved_chat_options (
      chat_id TEXT PRIMARY KEY REFERENCES saved_chats(id),
      title TEXT, pinned INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS saved_chat_turns (
      id INTEGER PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES saved_chats(id),
      prompt TEXT NOT NULL, reply TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS saved_chat_turns_chat ON saved_chat_turns(chat_id, id);
    CREATE TABLE IF NOT EXISTS saved_chat_projects (
      chat_id TEXT PRIMARY KEY REFERENCES saved_chats(id),
      root TEXT NOT NULL, root_device TEXT NOT NULL, root_inode TEXT NOT NULL,
      after_turn INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS long_term_memory (
      id INTEGER PRIMARY KEY CHECK (id = 1), profile TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_notepad (
      id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS saved_chat_activity (
      id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES saved_chats(id),
      tool TEXT NOT NULL, relative_path TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS saved_chat_activity_chat ON saved_chat_activity(chat_id, id);
  `);
  return db;
}
