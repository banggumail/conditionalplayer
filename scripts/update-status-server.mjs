// Built-ins only: this endpoint stays available while Next.js and dependencies are replaced.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { SESSION_COOKIE, verifySession } from '../lib/admin-session.ts';
import { readUpdateJob } from '../lib/server-update.ts';

export async function startUpdateStatusServer({ port, host, commit, environment = process.env, getJob = readUpdateJob }) {
  function credentials() {
    const file = resolve(environment.DATA_DIR || 'data', 'app.sqlite');
    let account;
    if (existsSync(file)) {
      const db = new DatabaseSync(file, { readOnly: true });
      try { account = db.prepare("SELECT username,password_hash FROM admin_account WHERE id='main'").get(); }
      finally { db.close(); }
    }
    const passwordHash = account?.password_hash ?? environment.ADMIN_PASSWORD_HASH;
    const secret = environment.SESSION_SECRET;
    if (!secret || secret.length < 32 || !/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash ?? '')) return null;
    return { username: account?.username ?? environment.ADMIN_USERNAME ?? 'admin', passwordHash, secret };
  }
  const server = createServer((request, response) => {
    const json = (code, body) => {
      response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      response.end(JSON.stringify(body));
    };
    let pathname;
    try { pathname = new URL(request.url, 'http://localhost').pathname; }
    catch { return json(400, { error: '올바르지 않은 요청입니다.' }); }
    if (pathname !== '/api/admin/updates') {
      response.setHeader('Retry-After', '5');
      return json(503, { error: '업데이트 중입니다. 잠시 후 다시 접속해주세요.' });
    }
    try {
      const account = credentials();
      const cookie = request.headers.cookie?.split(';').map(value => value.trim()).find(value => value.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
      if (!account || !verifySession(cookie, account)) return json(401, { error: '관리자로 로그인해주세요.' });
      if (request.method !== 'GET') return json(409, { error: '업데이트가 이미 진행 중입니다.' });
      return json(200, { status: 'available', commit, automatic: { enabled: true, reason: null }, job: getJob() });
    } catch {
      return json(503, { error: '업데이트 상태를 확인하고 있습니다. 잠시 후 다시 시도해주세요.' });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.removeListener('error', reject); resolve(); });
  });
  return {
    server,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
