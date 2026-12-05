import { appendFileSync, closeSync, existsSync, openSync, readSync, statSync, writeFileSync } from "node:fs";

export const UPDATE_LOG_LIMIT_BYTES = 2 * 1024 * 1024;
export function appendUpdateLog(file: string, bytes: Uint8Array | string) {
  const incoming = Buffer.from(bytes);
  const size = existsSync(file) ? statSync(file).size : 0;
  if (size + incoming.length <= UPDATE_LOG_LIMIT_BYTES) appendFileSync(file, incoming, { mode: 0o600 });
  else {
    const previous = Buffer.alloc(Math.min(size, Math.max(0, UPDATE_LOG_LIMIT_BYTES - incoming.length)));
    if (previous.length) {
      const fd = openSync(file, "r");
      try { readSync(fd, previous, 0, previous.length, size - previous.length); }
      finally { closeSync(fd); }
    }
    writeFileSync(file, Buffer.concat([previous, incoming]).subarray(-UPDATE_LOG_LIMIT_BYTES), { mode: 0o600 });
  }
}
