import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes, scryptSync } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAdminAccount } from '../lib/storage.ts';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));
export function setup() {
  const envPath = path.join(projectRoot, '.env.local');
  let text = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  const values = {};
  const add = (key, value) => {
    if (!process.env[key]) {
      const line = new RegExp(`^${key}=.*$`, 'm');
      const entry = `${key}=${JSON.stringify(value)}`;
      text = line.test(text) ? text.replace(line, () => entry) : `${text.trimEnd()}\n${entry}\n`;
      process.env[key] = value;
      values[key] = value;
    }
  };
  const legacyPath = path.join(projectRoot, '.dev.vars');
  if (!process.env.KMA_SERVICE_KEY && existsSync(legacyPath)) {
    const match = readFileSync(legacyPath, 'utf8').match(/^KMA_SERVICE_KEY=(.*)$/m);
    if (match?.[1]?.trim()) add('KMA_SERVICE_KEY', match[1].trim().replace(/^['"]|['"]$/g, ''));
  }
  add('APP_ORIGIN', 'http://localhost:5173');
  add('HOST', '0.0.0.0');
  add('PORT', '5173');
  add('DATA_DIR', './data');
  add('UPLOAD_DIR', './uploads');
  add('ADMIN_USERNAME', 'admin');
  add('SESSION_SECRET', randomBytes(32).toString('hex'));
  const dataDir = path.resolve(projectRoot, process.env.DATA_DIR);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(path.resolve(projectRoot, process.env.UPLOAD_DIR), { recursive: true, mode: 0o700 });
  if (!process.env.ADMIN_PASSWORD_HASH && !readAdminAccount()) {
    const password = randomBytes(18).toString('base64url');
    const salt = randomBytes(16).toString('hex');
    add('ADMIN_PASSWORD_HASH', `scrypt:${salt}:${scryptSync(password, salt, 64).toString('hex')}`);
    const credentialsPath = path.join(dataDir, 'initial-admin-password.txt');
    writeFileSync(credentialsPath, `Username: ${process.env.ADMIN_USERNAME}\nPassword: ${password}\n\nChange this password with: npm run admin:password\n`, { mode: 0o600 });
    console.log(`Initial administrator credentials saved to ${credentialsPath}`);
  }
  if (Object.keys(values).length || !existsSync(envPath)) {
    writeFileSync(envPath, text.trimStart(), { mode: 0o600 });
    chmodSync(envPath, 0o600);
  }
  return { envPath, dataDir };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  setup();
  console.log('Node.js environment is ready. Secret values were not printed.');
}
