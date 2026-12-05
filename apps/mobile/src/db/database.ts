import { Platform } from "react-native";
import * as SQLite from "expo-sqlite";
import type { SQLiteDatabase } from "expo-sqlite";

/**
 * Minimal SQLite subset required by sync functions in `src/sync/sync.ts`.
 * Matches `expo-sqlite`'s `SQLiteDatabase` directly while staying easy to test.
 */
export type SqliteDb = Pick<
  SQLiteDatabase,
  "execAsync" | "runAsync" | "getFirstAsync" | "getAllAsync"
>;

export const DEFAULT_DB_NAME = "fieldsync_n1.db";
export const DEFAULT_ENUMERATOR_ID = "enum-sita";
export const DEFAULT_API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_BASE_URL?.trim() ||
  (Platform.OS === "android"
    ? "http://10.0.2.2:3001"
    : "http://localhost:3001")
).replace(/\/+$/, "");

let dbPromise: Promise<SQLiteDatabase> | null = null;

export async function getDatabase(): Promise<SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync(DEFAULT_DB_NAME);
      await initDatabase(db);
      return db;
    })();
  }
  return dbPromise;
}

export async function initDatabase(db: SqliteDb): Promise<void> {
  await db.execAsync(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS local_submissions (
      submission_id TEXT PRIMARY KEY NOT NULL,
      form_id TEXT NOT NULL,
      enumerator_id TEXT NOT NULL,
      status TEXT NOT NULL,
      current_revision INTEGER NOT NULL DEFAULT 1,
      answers_json TEXT NOT NULL,
      revisions_json TEXT NOT NULL,
      review_note TEXT NULL,
      reviewer_id TEXT NULL,
      delivered_at TEXT NULL,
      acknowledged_at TEXT NULL,
      idempotency_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      conflict_json TEXT NULL
    );

    CREATE TABLE IF NOT EXISTS outbox_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'PENDING',
      last_error TEXT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_outbox_submission_id
      ON outbox_queue (submission_id, id);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );
  `);
}

export async function getSetting(
  db: SqliteDb,
  key: string,
  fallback: string
): Promise<string> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_settings WHERE key = ?",
    [key]
  );
  return row?.value ?? fallback;
}

export async function setSetting(
  db: SqliteDb,
  key: string,
  value: string
): Promise<void> {
  await db.runAsync(
    `
      INSERT INTO app_settings (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `,
    [key, value]
  );
}
