import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { setup, projectRoot } from './setup.mjs';

const command = process.argv[2];
if (!['dev', 'start'].includes(command)) throw new Error('Expected dev or start.');
process.chdir(projectRoot);
setup();
const require = createRequire(import.meta.url);
let worker, workerRestart, stopping = false;
function startWorker() {
  worker = spawn(process.execPath, ['scripts/hls-worker.mjs'], { stdio: 'inherit', env: process.env });
  worker.on('error', () => console.error('HLS worker could not be started.'));
  worker.on('close', () => {
    if (!stopping) {
      console.error('HLS worker stopped; restarting in 5 seconds.');
      workerRestart = setTimeout(startWorker, 5000);
    }
  });
}
function stopWorker(signal = 'SIGTERM') {
  stopping = true; clearTimeout(workerRestart); worker?.kill(signal);
}
startWorker();
const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), command,
  '--hostname', process.env.HOST || '0.0.0.0', '--port', process.env.PORT || '5173',
  ...(command === 'dev' ? ['--webpack'] : []), ...process.argv.slice(3)], { stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopWorker(signal); child.kill(signal); });
child.on('exit', (code) => { stopWorker(); process.exit(code ?? 0); });
