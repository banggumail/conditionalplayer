import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { transpileModule, JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { parseVideoMetadata } from "../lib/video-metadata.ts";

test("video rows show actual metadata, discard stale responses, and keep upload details on inspection failure", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const pending: Array<{ url: string; signal?: AbortSignal; finish: (response: Response) => void }> = [];
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    fetch: (url: string, options: RequestInit) => new Promise<Response>(finish => pending.push({ url, signal: options.signal ?? undefined, finish })) };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  await mkdir("work", { recursive: true });
  const directory = await mkdtemp(resolve("work/video-metadata-ui-"));
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root")!);
  let availableWidth = 300;
  Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", { configurable: true,
    get() { return this.classList.contains("video-metadata-line") ? availableWidth : 0; } });
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return new dom.window.DOMRect(0, 0, this.classList.contains("video-technical-metadata") ? 500 : 350, 15);
  };
  try {
    const source = await readFile("app/admin/video-metadata.tsx", "utf8");
    const { outputText } = transpileModule(source, { compilerOptions: { jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, target: ScriptTarget.ES2022 } });
    await writeFile(join(directory, "metadata.mjs"), outputText.replace('"@/lib/video-metadata"', JSON.stringify(pathToFileURL(resolve("lib/video-metadata.ts")).href)));
    const { default: Metadata } = await import(pathToFileURL(join(directory, "metadata.mjs")).href);
    const render = (videoUrl: string, day = false) => act(async () => root.render(createElement(Metadata, {
      size: 1024 * 1024, uploadedAt: "2026-12-05T00:00:00Z", videoUrl, day,
    })));
    const text = () => dom.window.document.body.textContent!;
    const metadata = parseVideoMetadata({ format: { format_name: "mov,mp4", duration: "65" }, streams: [
      { codec_type: "video", codec_name: "h264", width: 1920, height: 1080, avg_frame_rate: "24/1" },
      { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2, bit_rate: "320000" },
    ] });
    await render("/api/media/first.mp4");
    assert.match(text(), /미디어 정보 확인 중/);
    assert.equal(new URL(pending[0].url, "http://localhost").searchParams.get("url"), "/api/media/first.mp4");
    await act(async () => pending[0].finish(Response.json(metadata)));
    assert.match(text(), /1920 × 1080MP4H\.26424 fpsAAC · 48 kHz · Stereo 2ch · 320 kbps1 track/);
    assert.match(text(), /1.0 MBDuration 01:05Uploaded 2026-12-05 09:00/);
    const lines = dom.window.document.querySelectorAll<HTMLElement>(".video-metadata-line");
    assert.equal(lines.length, 2);
    assert.match(lines[0].textContent!, /1920.*1 track/);
    assert.doesNotMatch(lines[0].textContent!, /MB|Duration|Uploaded/);
    assert.match(lines[1].textContent!, /1.0 MB.*Duration.*Uploaded/);
    assert.equal((lines[0].firstElementChild as HTMLElement).style.transform, "scale(0.599)", "The complete technical line fits within a narrow row");
    assert.equal((lines[1].firstElementChild as HTMLElement).style.transform, `scale(${299.5 / 350})`);
    availableWidth = 650;
    dom.window.dispatchEvent(new dom.window.Event("resize"));
    assert.equal((lines[0].firstElementChild as HTMLElement).style.transform, "", "A wider row restores the original text size");
    availableWidth = 300;
    await render("/api/media/slow.mp4");
    assert.doesNotMatch(text(), /1920|AAC|Duration/);
    await render("/api/media/current.mp4", true);
    assert.equal(pending[1].signal!.aborted, true);
    await act(async () => pending[1].finish(Response.json(metadata)));
    assert.doesNotMatch(text(), /1920|AAC/);
    await act(async () => pending[2].finish(Response.json({ ...metadata, source: "hls" })));
    assert.match(text(), /MP4 → HLS.*≈320 kbps/);
    assert.match(dom.window.document.querySelector(".video-technical-metadata")!.getAttribute("title")!, /HLS.*추정값/);
    await render("/api/media/broken.mp4");
    await act(async () => pending[3].finish(Response.json({}, { status: 422 })));
    assert.match(text(), /미디어 정보 확인 불가.*1.0 MB.*Uploaded/);
    assert.doesNotMatch(text(), /AAC|320|1920/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    await rm(directory, { recursive: true, force: true });
  }
});
