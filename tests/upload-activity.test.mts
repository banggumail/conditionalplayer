import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdtemp, rm, mkdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { JSDOM } from "jsdom";
import { transpileModule, JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { act, createElement } from "react";
import type { VideoAsset } from "../lib/site-settings.ts";
import type { VideoActivity } from "../lib/video-activity.ts";

test("upload activity starts before finalization and completes only after the server confirms its save", async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
  const file = new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50])], "scene.mp4", { type: "video/mp4" });
  const id = "00000000-0000-4000-8000-000000000001";
  const video: VideoAsset = { url: `/api/media/${id}.mp4`, name: file.name, size: file.size, mime: "video/mp4" };
  const activities: VideoActivity[] = [], completed: VideoAsset[] = [];
  let finish: (() => void) | undefined;
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string, options: RequestInit) => {
      if (url === "/api/admin/uploads") {
        const body = JSON.parse(String(options.body));
        return Response.json({ ...body, id, offset: file.size, phase: "finalizing", mime: "video/mp4" });
      }
      assert.equal(url, `/api/admin/uploads/${id}`); assert.equal(options.method, "POST");
      await new Promise<void>(resolve => { finish = resolve; });
      return Response.json({ id, name: file.name, size: file.size, offset: file.size, phase: "complete", video });
    } };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  await mkdir("work", { recursive: true });
  const directory = await mkdtemp(resolve("work/upload-activity-"));
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    const source = (await readFile("app/admin/use-video-uploads.ts", "utf8"))
      .replace('"@/lib/upload-protocol"', JSON.stringify(pathToFileURL(resolve("lib/upload-protocol.ts")).href));
    await writeFile(join(directory, "uploads.mjs"), transpileModule(source, { compilerOptions: {
      jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, target: ScriptTarget.ES2022,
    } }).outputText);
    const { useVideoUploads } = await import(pathToFileURL(join(directory, "uploads.mjs")).href);
    function Harness() {
      const uploads = useVideoUploads([], (video: VideoAsset) => completed.push(video), () => {}, "normal",
        (activity: VideoActivity) => activities.push(activity));
      return createElement("button", { onClick: () => uploads.addFiles([file]) }, "Upload");
    }
    await act(async () => root.render(createElement(Harness)));
    await act(async () => {
      dom.window.document.querySelector<HTMLButtonElement>("button")!.click();
      await new Promise(resolve => setImmediate(resolve));
    });
    assert.deepEqual(activities, [{ name: file.name, phase: "uploading" }]);
    assert.ok(finish);
    assert.deepEqual(completed, [], "Transferring all bytes is not a completed upload before finalization commits");
    await act(async () => finish!());
    assert.deepEqual(completed, [video]);
  } finally {
    await act(async () => root.unmount());
    dom.window.close(); await rm(directory, { recursive: true, force: true });
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
