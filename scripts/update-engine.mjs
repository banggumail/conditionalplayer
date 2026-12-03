import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, copyFileSync, rmSync, chmodSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const hash = value => /^[a-f0-9]{40}$/.test(value);
const protectedPath = name => /^(?:\.env(?:\.|$)|data(?:\/|$)|uploads(?:\/|$)|\.update-backup(?:\/|$))/.test(name) && name !== '.env.example';
const activeCommands = new Set();
process.once('exit', () => { for (const kill of activeCommands) kill(); });

export function commandRunner(root, log, signal) {
  return (command, args, timeout = 60_000) => new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', NEXT_DIST_DIR: '.next' }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let output = '', expired = false;
    const capture = bytes => { output = (output + bytes).slice(-2_000_000); log?.(bytes); };
    child.stdout.on('data', capture); child.stderr.on('data', capture);
    const kill = () => {
      try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL'); } catch { /* Already stopped. */ }
    };
    activeCommands.add(kill);
    const timer = setTimeout(() => { expired = true; kill(); }, timeout);
    signal?.addEventListener('abort', kill, { once: true });
    if (signal?.aborted) kill();
    const cleanup = () => { activeCommands.delete(kill); clearTimeout(timer); signal?.removeEventListener('abort', kill); };
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', code => { cleanup(); if (code === 0 && !expired && !signal?.aborted) resolve(output.trim()); else reject(new Error(`${command} failed${expired ? ' (timeout)' : ''}`)); });
  });
}

function journalPath(root) { return join(root, '.update-backup', 'active.json'); }
function saveJournal(root, value) {
  mkdirSync(join(root, '.update-backup'), { recursive: true, mode: 0o700 });
  const temporary = `${journalPath(root)}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 }); renameSync(temporary, journalPath(root));
}

function finishBackup(root) {
  const directory = join(root, '.update-backup');
  if (existsSync(join(directory, 'current'))) {
    rmSync(join(directory, 'previous'), { recursive: true, force: true });
    renameSync(join(directory, 'current'), join(directory, 'previous'));
  }
  rmSync(journalPath(root), { force: true });
}

export async function recoverUpdate(root, run = commandRunner(root)) {
  if (!existsSync(journalPath(root))) return false;
  const journal = JSON.parse(readFileSync(journalPath(root), 'utf8'));
  if (!hash(journal.commit) || !journal.database || !String(journal.database).endsWith('app.sqlite')) throw new Error('Invalid recovery journal');
  if (journal.committed) { finishBackup(root); return 'completed'; }
  const backup = join(root, '.update-backup', 'current');
  await run('git', ['reset', '--hard', journal.commit]);
  for (const name of ['node_modules', '.next']) {
    if (!existsSync(join(backup, name))) continue;
    rmSync(join(root, name), { recursive: true, force: true });
    renameSync(join(backup, name), join(root, name));
  }
  if (existsSync(join(backup, '.env.local'))) copyFileSync(join(backup, '.env.local'), join(root, '.env.local'));
  if (existsSync(join(backup, 'app.sqlite'))) {
    for (const suffix of ['-wal', '-shm']) rmSync(`${journal.database}${suffix}`, { force: true });
    copyFileSync(join(backup, 'app.sqlite'), journal.database);
  }
  // Keep the journal until every restore step has succeeded. A reboot retries recovery.
  finishBackup(root);
  return true;
}

export async function performUpdate({ root, dataDir, repository, branch, baseCommit, stop, start, healthy, report, run = commandRunner(root) }) {
  let stopped = false, changed = false;
  try {
    report('preparing', '새 코드를 확인하고 있습니다.');
    if (!hash(baseCommit) || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[\w][\w./-]*$/.test(branch) || branch.includes('..')) throw new Error('Invalid update configuration');
    if (await run('git', ['status', '--porcelain', '--untracked-files=normal'])) throw new Error('Local changes must be saved before updating');
    const head = await run('git', ['rev-parse', 'HEAD']);
    if (head !== baseCommit) throw new Error('Running build and checkout differ');
    const origin = await run('git', ['remote', 'get-url', 'origin']);
    if (![ `https://github.com/${repository}.git`, `https://github.com/${repository}`, `git@github.com:${repository}.git` ].includes(origin)) throw new Error('Repository origin differs');
    if (await run('git', ['branch', '--show-current']) !== branch) throw new Error('Checkout branch differs');
    await run('git', ['fetch', '--no-tags', 'origin', branch], 120_000);
    const target = await run('git', ['rev-parse', 'FETCH_HEAD']);
    if (!hash(target) || target === baseCommit) throw new Error('No new update');
    await run('git', ['merge-base', '--is-ancestor', baseCommit, target]);
    const files = await run('git', ['ls-tree', '-rz', '--name-only', target]);
    const persistent = [dataDir, process.env.UPLOAD_DIR || 'uploads'].map(path => relative(root, resolve(root, path)).replaceAll('\\', '/')).filter(path => !path.startsWith('../'));
    if (files.split('\0').filter(Boolean).some(name => protectedPath(name) || persistent.some(path => !path || name === path || name.startsWith(`${path}/`)))) throw new Error('Update contains persistent data paths');
    if (!existsSync(join(root, '.next', 'BUILD_ID')) || !existsSync(join(root, 'node_modules'))) throw new Error('Existing production build is required');
    report('backing-up', '현재 버전과 설정을 백업하고 있습니다.');
    await stop(); stopped = true;
    const backup = join(root, '.update-backup', 'current');
    mkdirSync(backup, { recursive: true, mode: 0o700 });
    const database = resolve(dataDir, 'app.sqlite');
    // Record recovery before moving any files or changing the checkout.
    saveJournal(root, { commit: baseCommit, database, committed: false }); changed = true;
    if (existsSync(join(root, '.env.local'))) copyFileSync(join(root, '.env.local'), join(backup, '.env.local'));
    if (existsSync(database)) {
      const db = new DatabaseSync(database);
      try {
        db.exec(`VACUUM INTO '${join(backup, 'app.sqlite.tmp').replaceAll("'", "''")}'`);
        chmodSync(join(backup, 'app.sqlite.tmp'), 0o600);
        renameSync(join(backup, 'app.sqlite.tmp'), join(backup, 'app.sqlite'));
      }
      finally { db.close(); }
    }
    report('backing-up', '현재 버전의 백업을 마무리하고 있습니다.', 20);
    for (const name of ['.next', 'node_modules']) renameSync(join(root, name), join(backup, name));
    await run('git', ['merge', '--ff-only', target]);
    report('installing', '필요한 파일을 설치하고 있습니다.');
    await run('npm', ['ci', '--include=dev'], 1_200_000);
    report('building', '새 버전을 빌드하고 있습니다. 잠시 기다려주세요.');
    await run('npm', ['run', 'build'], 1_800_000);
    report('restarting', '서버를 다시 시작하고 있습니다.');
    await start();
    if (!await healthy()) throw new Error('Updated server health check failed');
    saveJournal(root, { commit: baseCommit, database, committed: true });
    finishBackup(root);
    report('completed', '업데이트가 완료되었습니다.');
    return { changed: true, restart: true };
  } catch (error) {
    if (stopped) await stop();
    if (changed) await recoverUpdate(root, run);
    report('failed', changed ? '업데이트에 실패해 이전 버전으로 복구했습니다.' : '업데이트를 시작하지 못했습니다. 서버의 Git 상태와 업데이트 로그를 확인해주세요.');
    return { changed: false, restart: stopped, error };
  }
}
