// Menyiapkan tabel database otomatis saat aplikasi pertama kali jalan,
// supaya deploy bisa dilakukan dari HP tanpa menjalankan perintah migrasi.
import schema from '../migrations/0001_init.sql';
import type { Env } from './lib/http.ts';

let ready: Promise<void> | null = null;

export function splitSql(sql: string): string[] {
  return sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function migrate(env: Env) {
  const t = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'").first();
  if (t) return;
  await env.DB.batch([
    ...splitSql(schema).map((s) => env.DB.prepare(s)),
    env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)',
    ),
    env.DB.prepare("INSERT OR IGNORE INTO d1_migrations (name) VALUES ('0001_init.sql')"),
  ]);
}

export function ensureSchema(env: Env): Promise<void> {
  if (!ready) ready = migrate(env).catch((e) => ((ready = null), Promise.reject(e)));
  return ready;
}
