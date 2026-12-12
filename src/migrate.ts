// Menyiapkan / memperbarui tabel database otomatis saat aplikasi jalan,
// supaya deploy bisa dilakukan dari HP tanpa menjalankan perintah migrasi.
// Format pencatatan sama dengan `wrangler d1 migrations` (tabel d1_migrations).
import m0001 from '../migrations/0001_init.sql';
import m0002 from '../migrations/0002_single_headadmin.sql';
import m0003 from '../migrations/0003_history_details.sql';
import m0004 from '../migrations/0004_market_context.sql';
import m0005 from '../migrations/0005_activity_settings.sql';
import m0006 from '../migrations/0006_foreign_flow.sql';
import m0007 from '../migrations/0007_learning.sql';
import m0008 from '../migrations/0008_intraday_archive.sql';
import m0009 from '../migrations/0009_online_learning.sql';
import m0010 from '../migrations/0010_reresolve_old_signals.sql';
import m0011 from '../migrations/0011_visits.sql';
import m0012 from '../migrations/0012_orders_inbox.sql';
import m0013 from '../migrations/0013_crypto.sql';
import m0014 from '../migrations/0014_algo_changes.sql';
import m0015 from '../migrations/0015_drop_events.sql';
import m0016 from '../migrations/0016_shadow_signals.sql';
import m0017 from '../migrations/0017_drop_pred.sql';
import m0018 from '../migrations/0018_trend_calls.sql';
import m0019 from '../migrations/0019_swing_calls.sql';
import type { Env } from './lib/http.ts';

const MIGRATIONS: [string, string][] = [
  ['0001_init.sql', m0001],
  ['0002_single_headadmin.sql', m0002],
  ['0003_history_details.sql', m0003],
  ['0004_market_context.sql', m0004],
  ['0005_activity_settings.sql', m0005],
  ['0006_foreign_flow.sql', m0006],
  ['0007_learning.sql', m0007],
  ['0008_intraday_archive.sql', m0008],
  ['0009_online_learning.sql', m0009],
  ['0010_reresolve_old_signals.sql', m0010],
  ['0011_visits.sql', m0011],
  ['0012_orders_inbox.sql', m0012],
  ['0013_crypto.sql', m0013],
  ['0014_algo_changes.sql', m0014],
  ['0015_drop_events.sql', m0015],
  ['0016_shadow_signals.sql', m0016],
  ['0017_drop_pred.sql', m0017],
  ['0018_trend_calls.sql', m0018],
  ['0019_swing_calls.sql', m0019],
];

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
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)',
  ).run();
  const done = new Set((await env.DB.prepare('SELECT name FROM d1_migrations').all<{ name: string }>()).results.map((r) => r.name));
  for (const [name, sql] of MIGRATIONS) {
    if (done.has(name)) continue;
    await env.DB.batch([...splitSql(sql).map((s) => env.DB.prepare(s)), env.DB.prepare('INSERT INTO d1_migrations (name) VALUES (?)').bind(name)]);
  }
}

export function ensureSchema(env: Env): Promise<void> {
  if (!ready) ready = migrate(env).catch((e) => ((ready = null), Promise.reject(e)));
  return ready;
}
