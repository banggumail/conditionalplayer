import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireWorker, claimDayJob, processDayJob } from '../lib/day-hls.ts';
import { getDatabase, closeDatabase } from '../lib/storage.ts';

const owner = randomUUID(), controller = new AbortController();
for (const event of ['SIGINT', 'SIGTERM']) process.on(event, () => controller.abort());
let processing = false;
const heartbeat = setInterval(() => {
  try { if (processing && !acquireWorker(owner)) controller.abort(); }
  catch { controller.abort(); }
}, 4000);
try {
  while (!controller.signal.aborted) {
    if (acquireWorker(owner)) {
      const job = claimDayJob(owner);
      if (job) {
        processing = true;
        await processDayJob(job, owner, controller.signal);
        processing = false;
        continue;
      }
    }
    await delay(1000, undefined, { signal: controller.signal }).catch(() => {});
  }
} finally {
  clearInterval(heartbeat);
  getDatabase().prepare("DELETE FROM hls_worker WHERE id='main' AND owner=?").run(owner);
  closeDatabase();
}
