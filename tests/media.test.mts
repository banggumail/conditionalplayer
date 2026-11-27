import { test } from "node:test";
import assert from "node:assert/strict";
import { detectVideoType, parseByteRange, readUpload } from "../lib/media.ts";
const MAX_BODY_BYTES = 4096;

test("uploads are checked by file signature, including renamed non-video files", () => {
  assert.equal(detectVideoType(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50])), "video/mp4");
  assert.equal(detectVideoType(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])), "video/webm");
  assert.equal(detectVideoType(new TextEncoder().encode("<script>not a video</script>")), null);
  assert.equal(detectVideoType(new Uint8Array()), null);
});

test("video byte ranges support seeking, open-ended reads, and suffixes", () => {
  assert.deepEqual(parseByteRange("bytes=0-99", 1000), { offset: 0, length: 100 });
  assert.deepEqual(parseByteRange("bytes=800-", 1000), { offset: 800, length: 200 });
  assert.deepEqual(parseByteRange("bytes=-100", 1000), { offset: 900, length: 100 });
  assert.deepEqual(parseByteRange("bytes=900-2000", 1000), { offset: 900, length: 100 });
  assert.equal(parseByteRange(null, 1000), null);
  for (const header of ["bytes=1000-", "bytes=100-0", "bytes=-0", "bytes=1-2,4-5", "bytes=-", "garbage"]) {
    assert.throws(() => parseByteRange(header, 1000));
  }
});

test("small JSON request limits are checked before and during body reading", async () => {
  await assert.rejects(readUpload(new Request("http://localhost", { method: "POST", headers: { "Content-Length": String(MAX_BODY_BYTES + 1) }, body: "x" }), MAX_BODY_BYTES), /UPLOAD_TOO_LARGE/);
  await assert.rejects(readUpload(new Request("http://localhost", { method: "POST", body: "" }), MAX_BODY_BYTES), /EMPTY_UPLOAD/);
  const body = new Uint8Array([1, 2, 3]);
  assert.deepEqual(await readUpload(new Request("http://localhost", { method: "POST", body }), MAX_BODY_BYTES), body);
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(MAX_BODY_BYTES));
    controller.enqueue(new Uint8Array(1));
    controller.close();
  } });
  await assert.rejects(readUpload(new Request("http://localhost", { method: "POST", body: stream, duplex: "half" } as RequestInit), MAX_BODY_BYTES), /UPLOAD_TOO_LARGE/);
});
