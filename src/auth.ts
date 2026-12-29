import { audit, body, type Env, HttpError, json } from './lib/http.ts';

// Catatan: Workers membatasi PBKDF2 maks 100.000 iterasi, dan paket gratis punya
// batas CPU 10 ms per request. 30.000 iterasi adalah kompromi; angka disimpan di
// dalam hash sehingga bisa dinaikkan nanti tanpa merusak password lama.
const ITER = 30000;
const SESSION_DAYS = 30;
const enc = new TextEncoder();

const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(password: string, salt: Uint8Array, iter: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${ITER}$${b64(salt)}$${b64(await pbkdf2(password, salt, ITER))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [iter, salt, hash] = stored.split('$');
  const calc = new Uint8Array(await pbkdf2(password, unb64(salt), Number(iter)));
  const exp = unb64(hash);
  if (calc.length !== exp.length) return false;
  let diff = 0;
  for (let i = 0; i < calc.length; i++) diff |= calc[i] ^ exp[i];
  return diff === 0;
}

async function sha256(s: string): Promise<string> {
  return b64(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

export interface User {
  id: number;
  email: string;
  name: string;
  role: 'headadmin' | 'user';
  status: 'pending' | 'active' | 'suspended';
}

export interface AuthContext {
  user: User;
  features: Set<string>;
  license: { plan: string; expires_at: string } | null;
}

function getCookie(req: Request, name: string): string | null {
  const c = req.headers.get('Cookie') ?? '';
  for (const part of c.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

function sessionCookie(token: string, maxAge: number, req: Request): string {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `sid=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export async function loadAuth(req: Request, env: Env): Promise<AuthContext | null> {
  const token = getCookie(req, 'sid');
  if (!token) return null;
  const hashed = await sha256(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.status, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > datetime('now')`,
  )
    .bind(hashed)
    .first<User & { last_seen_at: string | null }>();
  if (!row) return null;
  const { last_seen_at, ...user } = row;
  // Catat "terakhir aktif" paling sering 1x per menit agar hemat kuota tulis D1.
  if (!last_seen_at || Date.now() - Date.parse(last_seen_at + 'Z') > 60_000) {
    await env.DB.batch([
      env.DB.prepare("UPDATE sessions SET last_seen_at = datetime('now') WHERE token = ?").bind(hashed),
      env.DB.prepare("UPDATE users SET last_seen_at = datetime('now') WHERE id = ?").bind(user.id),
    ]);
  }
  const features = new Set<string>();
  let license: AuthContext['license'] = null;
  if (user.role === 'headadmin') {
    const all = await env.DB.prepare('SELECT code FROM features').all<{ code: string }>();
    all.results.forEach((f) => features.add(f.code));
  } else if (user.status === 'active') {
    const rows = await env.DB.prepare(
      `SELECT pf.feature_code, p.name AS plan, l.expires_at FROM licenses l
       JOIN plans p ON p.id = l.plan_id
       JOIN plan_features pf ON pf.plan_id = p.id
       WHERE l.user_id = ? AND l.status = 'active' AND l.starts_at <= datetime('now') AND l.expires_at > datetime('now')
       ORDER BY l.expires_at DESC`,
    )
      .bind(user.id)
      .all<{ feature_code: string; plan: string; expires_at: string }>();
    for (const r of rows.results) {
      features.add(r.feature_code);
      if (!license) license = { plan: r.plan, expires_at: r.expires_at };
    }
  }
  return { user, features, license };
}

export function requireAuth(ctx: AuthContext | null): AuthContext {
  if (!ctx) throw new HttpError(401, 'Silakan login terlebih dahulu');
  if (ctx.user.status === 'suspended') throw new HttpError(403, 'Akun Anda dinonaktifkan');
  return ctx;
}

export function requireFeature(ctx: AuthContext | null, feature: string): AuthContext {
  const c = requireAuth(ctx);
  if (!c.features.has(feature)) throw new HttpError(403, `Fitur "${feature}" belum termasuk lisensi Anda. Hubungi headadmin.`);
  return c;
}

export function requireAdmin(ctx: AuthContext | null): AuthContext {
  const c = requireAuth(ctx);
  if (c.user.role !== 'headadmin') throw new HttpError(403, 'Hanya headadmin');
  return c;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function register(req: Request, env: Env): Promise<Response> {
  let { email, name, password } = await body<{ email: string; name?: string; password: string }>(req);
  const em = String(email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(em)) throw new HttpError(400, 'Email tidak valid');
  // Nama boleh kosong: dipakai bagian depan email.
  name = String(name ?? '').trim() || em.split('@')[0];
  if (!password || String(password).length < 6) throw new HttpError(400, 'Password minimal 6 karakter');
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(em).first();
  if (exists) throw new HttpError(409, 'Email sudah terdaftar');
  // Headadmin: email = ADMIN_EMAIL, atau (jika ADMIN_EMAIL kosong) orang pertama yang mendaftar.
  const adminEmail = String(env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const hasAdmin = await env.DB.prepare("SELECT 1 FROM users WHERE role = 'headadmin' LIMIT 1").first();
  // Hanya boleh satu headadmin: jika sudah ada, pendaftar baru selalu menjadi user biasa.
  const isAdmin = !hasAdmin && (adminEmail ? em === adminEmail : true);
  const res = await env.DB.prepare('INSERT INTO users (email, name, password_hash, role, status) VALUES (?, ?, ?, ?, ?)')
    .bind(em, String(name).trim(), await hashPassword(String(password)), isAdmin ? 'headadmin' : 'user', isAdmin ? 'active' : 'pending')
    .run();
  const newId = Number(res.meta.last_row_id);
  await audit(env, newId, 'register', em);
  // Trial otomatis (diatur headadmin; 0 = tanpa trial).
  if (!isAdmin) {
    const st = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('trial_days','trial_plan')").all<{ key: string; value: string }>();
    const days = Number(st.results.find((r) => r.key === 'trial_days')?.value ?? 0);
    const planCode = st.results.find((r) => r.key === 'trial_plan')?.value ?? 'basic';
    if (days > 0) {
      const plan = await env.DB.prepare('SELECT id FROM plans WHERE code = ?').bind(planCode).first<{ id: number }>();
      if (plan) {
        await env.DB.batch([
          env.DB.prepare(`INSERT INTO licenses (user_id, plan_id, expires_at, paid_idr, payment_ref) VALUES (?, ?, datetime('now', ?), 0, 'trial')`).bind(newId, plan.id, `+${Math.min(30, days)} days`),
          env.DB.prepare("UPDATE users SET status = 'active' WHERE id = ?").bind(newId),
        ]);
        await audit(env, newId, 'license.trial', { days, plan: planCode });
      }
    }
  }
  return createSession(req, env, newId);
}

export async function login(req: Request, env: Env): Promise<Response> {
  const { email, password } = await body<{ email: string; password: string }>(req);
  const who = String(email ?? '').trim().toLowerCase();
  // "headadmin" = nama masuk untuk satu-satunya akun Headadmin; email aslinya tetap berlaku
  const u = await env.DB.prepare(who === 'headadmin' ? "SELECT id, password_hash, status FROM users WHERE role = ? LIMIT 1" : 'SELECT id, password_hash, status FROM users WHERE email = ?')
    .bind(who)
    .first<{ id: number; password_hash: string; status: string }>();
  if (!u || !(await verifyPassword(String(password ?? ''), u.password_hash))) throw new HttpError(401, 'Email atau password salah');
  if (u.status === 'suspended') throw new HttpError(403, 'Akun Anda dinonaktifkan');
  return createSession(req, env, u.id);
}

async function createSession(req: Request, env: Env, userId: number): Promise<Response> {
  const raw = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' })[c]!);
  const cf = (req as any).cf ?? {};
  // Lokasi kira-kira (negara/kota) dari Cloudflare; alamat IP tidak disimpan.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO sessions (token, user_id, expires_at, last_seen_at, user_agent, country, city)
       VALUES (?, ?, datetime('now', '+${SESSION_DAYS} days'), datetime('now'), ?, ?, ?)`,
    ).bind(await sha256(raw), userId, (req.headers.get('User-Agent') ?? '').slice(0, 200), String(cf.country ?? ''), String(cf.city ?? '')),
    env.DB.prepare("UPDATE users SET last_login_at = datetime('now'), last_seen_at = datetime('now'), login_count = login_count + 1 WHERE id = ?").bind(userId),
  ]);
  await audit(env, userId, 'login', String(cf.city ?? '') + (cf.country ? ', ' + cf.country : ''));
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(raw, SESSION_DAYS * 86400, req) });
}

export async function logout(req: Request, env: Env): Promise<Response> {
  const token = getCookie(req, 'sid');
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(await sha256(token)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('', 0, req) });
}
