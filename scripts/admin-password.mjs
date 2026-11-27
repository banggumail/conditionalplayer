import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { getCredentials, hashPassword } from '../lib/auth.ts';
import { writeAdminAccount } from '../lib/storage.ts';
import { rememberDisplayPassword } from '../lib/password-display.ts';
import path from 'node:path';
import { setup } from './setup.mjs';

const { envPath, dataDir } = setup();
async function promptHidden(label) {
  if (!process.stdin.isTTY) throw new Error('Run this command in an interactive terminal.');
  process.stdout.write(label);
  process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    function done() { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', input); process.stdout.write('\n'); }
    function input(chunk) {
      for (const char of chunk) {
        if (char === '\u0003') { done(); reject(new Error('Cancelled.')); return; }
        if (char === '\r' || char === '\n') { done(); resolve(value); return; }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    }
    process.stdin.on('data', input);
  });
}
try {
  const password = await promptHidden('New administrator password (4–128 characters): ');
  const confirmation = await promptHidden('Confirm password: ');
  if (password !== confirmation) throw new Error('Passwords do not match.');
  if (password.length < 4 || password.length > 128) throw new Error('Use 4–128 characters.');
  const credentials = getCredentials();
  const hash = hashPassword(password);
  writeAdminAccount(credentials?.username || process.env.ADMIN_USERNAME || 'admin', hash);
  const updatedCredentials = getCredentials();
  if (updatedCredentials) await rememberDisplayPassword(password, updatedCredentials);
  let env = readFileSync(envPath, 'utf8');
  env = env.replace(/^ADMIN_PASSWORD_HASH=.*$/m, `ADMIN_PASSWORD_HASH=${JSON.stringify(hash)}`);
  writeFileSync(envPath, env, { mode: 0o600 });
  const initialPath = path.join(dataDir, 'initial-admin-password.txt');
  if (existsSync(initialPath)) unlinkSync(initialPath);
  console.log('Password changed. Log in again; the new password applies immediately.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
