import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '../config.js';
import { logger } from '../logger.js';

mkdirSync(dirname(config.db.path), { recursive: true });

export const db = new Database(config.db.path);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reviews (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      owner           TEXT    NOT NULL,
      repo            TEXT    NOT NULL,
      pr_number       INTEGER NOT NULL,
      head_sha        TEXT    NOT NULL,
      title           TEXT,
      author          TEXT,
      decision        TEXT    NOT NULL,
      summary         TEXT    NOT NULL,
      concerns_count  INTEGER NOT NULL DEFAULT 0,
      highlights_count INTEGER NOT NULL DEFAULT 0,
      model           TEXT    NOT NULL,
      tokens_input    INTEGER,
      tokens_output   INTEGER,
      duration_ms     INTEGER,
      raw_response    TEXT,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
      UNIQUE(owner, repo, pr_number, head_sha)
    );

    CREATE INDEX IF NOT EXISTS reviews_repo_created
      ON reviews(owner, repo, created_at DESC);

    CREATE INDEX IF NOT EXISTS reviews_pr
      ON reviews(owner, repo, pr_number);
  `);
  logger.info({ path: config.db.path }, 'SQLite schema initialized');
}
