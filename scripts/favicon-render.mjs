import { renderFavicon } from '../lib/favicon-render.ts';
import { FAVICON_MAX_BYTES } from '../lib/favicon-protocol.ts';

const chunks = []; let size = 0;
try {
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > FAVICON_MAX_BYTES) throw new Error('IMAGE_TOO_LARGE');
    chunks.push(chunk);
  }
  const files = await renderFavicon(Buffer.concat(chunks));
  process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, bytes.toString('base64')]))));
} catch {
  process.exitCode = 1;
}
