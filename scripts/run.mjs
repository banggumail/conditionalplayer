// This launcher uses only Node built-ins so dependencies can be replaced safely.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const command = process.argv[2];
if (!['dev', 'start'].includes(command)) throw new Error('Expected dev or start.');
const root = fileURLToPath(new URL('../', import.meta.url));
let child, stopping = false;
function launch() {
  child = spawn(process.execPath, ['scripts/serve.mjs', command, ...process.argv.slice(3)], {
    cwd: root, stdio: 'inherit', env: { ...process.env, APP_MANAGED_START: '1' },
  });
  child.once('error', () => process.exit(1));
  child.once('exit', code => {
    if (!stopping && code === 75) launch();
    else process.exit(stopping ? 0 : code ?? 1);
  });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; child?.kill(signal); });
launch();
