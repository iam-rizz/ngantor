import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { KvStore } from "@ngantor/hub";

// The same key/value contract as Durable Object storage: one row per key, the value as JSON.
export function openStore(path: string): KvStore & { close(): void } {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const select = db.query<{ value: string }, [string]>("SELECT value FROM kv WHERE key = ?");
  const upsert = db.query<unknown, [string, string]>(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );

  return {
    async get<T>(key: string): Promise<T | undefined> {
      const row = select.get(key);
      return row ? (JSON.parse(row.value) as T) : undefined;
    },
    async put(key: string, value: unknown): Promise<void> {
      upsert.run(key, JSON.stringify(value));
    },
    close() {
      db.close();
    },
  };
}
