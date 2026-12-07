export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ADMIN_EMAIL: string;
  BATCH_SIZE?: string;
  LEARNING_URL?: string;
  PUBLIC_URL?: string;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

export async function body<T = any>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new HttpError(400, 'Body JSON tidak valid');
  }
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export async function audit(env: Env, userId: number | null, action: string, detail: unknown = '') {
  await env.DB.prepare('INSERT INTO audit_log (user_id, action, detail) VALUES (?, ?, ?)')
    .bind(userId, action, typeof detail === 'string' ? detail : JSON.stringify(detail))
    .run();
}
