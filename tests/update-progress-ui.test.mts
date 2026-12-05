import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { JSDOM } from "jsdom";
import { transpileModule, JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { act, createElement } from "react";
import type { UpdateJob } from "../lib/update-progress.ts";

for (const initialPhase of [null, "completed", "failed", "resuming", "preview"] as const) test(initialPhase === "preview"
  ? "development preview shows the production dialog and progress without accessing the update API"
  : `the update dialog excludes ${initialPhase ?? "empty"} history, retains active progress offline, and resets on retry`, async () => {
  const preview = initialPhase === "preview";
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "http://localhost", pretendToBeVisual: true });
  let poll: () => Promise<void> = async () => {}, offline = false;
  let job: UpdateJob | null = initialPhase === "completed" || initialPhase === "failed"
    ? { id: "previous-job", phase: initialPhase, progress: initialPhase === "completed" ? 100 : 65, message: "Previous update result", updatedAt: 1 }
    : initialPhase === "resuming" ? { id: "resumed-job", phase: "building", progress: 65, message: "Still building", updatedAt: Date.now() }
    : null;
  if (initialPhase === "resuming") dom.window.localStorage.setItem("conditionalplayer-update", "resumed-job");
  let requests = 0;
  let previewTimer: (() => void) | undefined;
  const nativeTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    setInterval: (callback: () => Promise<void>) => { poll = callback; return 1; }, clearInterval: () => {},
    ...(preview ? {
      setTimeout: (callback: () => void, delay: number) => {
        if (delay === 1200) { previewTimer = callback; return -1; }
        return nativeTimeout(callback, delay);
      },
      clearTimeout: (timer: ReturnType<typeof setTimeout> | number) => {
        if (timer === -1) previewTimer = undefined;
        else nativeClearTimeout(timer);
      },
    } : {}),
    fetch: async (_url: string, options?: { method?: string }) => {
      requests++;
      if (offline) throw new Error("disconnected");
      if (options?.method === "POST") {
        job = { id: "test-job", phase: "queued", progress: 0, message: "Queued", updatedAt: Date.now() };
        return Response.json({ job }, { status: 202 });
      }
      return Response.json({ status: "available", latestVersion: "1.2.0", notesUrl: "https://github.com/banggumail/conditionalplayer/blob/main/CHANGELOG.md",
        commit: "a".repeat(40), automatic: { enabled: true, reason: null }, job });
    },
  };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  await mkdir("work", { recursive: true });
  const directory = await mkdtemp(resolve("work/update-progress-ui-"));
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    const source = (await readFile("app/admin/version-status.tsx", "utf8"))
      .replace('process.env.NODE_ENV === "development"', String(preview))
      .replace('"@/lib/update-progress"', JSON.stringify(pathToFileURL(resolve("lib/update-progress.ts")).href));
    const output = transpileModule(source, { fileName: "version-status.tsx", compilerOptions: {
      jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, target: ScriptTarget.ES2022,
    } }).outputText;
    await writeFile(join(directory, "status.mjs"), output);
    const { default: VersionStatus } = await import(pathToFileURL(join(directory, "status.mjs")).href);
    await act(async () => root.render(createElement(VersionStatus)));
    if (initialPhase === "resuming") {
      assert.equal(dom.window.document.querySelector("dialog h2")!.textContent, "Updating…");
      assert.equal(dom.window.document.querySelector<HTMLProgressElement>("dialog progress")!.value, 65);
      offline = true;
      await act(async () => poll());
      assert.equal(dom.window.document.querySelector<HTMLProgressElement>("dialog progress")!.value, 65);
      offline = false;
      job = { id: "resumed-job", phase: "failed", progress: 65, message: "Resumed update failed", updatedAt: Date.now() };
      await act(async () => poll());
      assert.equal(dom.window.document.querySelector<HTMLProgressElement>("dialog progress")!.value, 65);
      await act(async () => [...dom.window.document.querySelectorAll<HTMLButtonElement>("dialog button")].find(button => button.textContent === "Cancel")!.click());
    }
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>(".app-update")!.click());
    const install = () => [...dom.window.document.querySelectorAll<HTMLButtonElement>("dialog button")].find(button => button.textContent === "Update")!;
    assert.equal(install().disabled, false);
    assert.ok(!dom.window.document.querySelector("dialog")!.textContent!.includes("미리보기만"));
    assert.equal(dom.window.document.querySelector("dialog h2")!.textContent, "Update");
    assert.equal(dom.window.document.querySelector("dialog progress"), null, "Confirmation must not show a previous attempt's progress");
    assert.ok(!dom.window.document.querySelector("dialog")!.textContent!.includes("Previous update result"));
    if (!preview) {
      await act(async () => dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange")));
      assert.equal(dom.window.document.querySelector("dialog progress"), null, "Polling must not bring terminal history back into the confirmation");
    }
    const expectedVersion = preview ? process.env.APP_BUILD_VERSION || "1.0.0" : "1.2.0";
    assert.equal(dom.window.document.querySelector(".update-intro")!.textContent, `최신 버전 (${expectedVersion})로 Update 할까요?`);
    const notes = dom.window.document.querySelector<HTMLAnchorElement>(".update-notes a")!;
    assert.equal(notes.textContent, "update 내용 보기");
    assert.equal(notes.href, "https://github.com/banggumail/conditionalplayer/blob/main/CHANGELOG.md");
    assert.equal(notes.target, "_blank");
    await act(async () => install().click());
    const bar = () => dom.window.document.querySelector<HTMLProgressElement>("dialog progress")!;
    assert.equal(bar().value, 0);
    assert.equal(bar().max, 100);
    if (preview) {
      for (const progress of [5, 15, 25, 65, 95, 100]) {
        assert.ok(previewTimer);
        await act(async () => previewTimer!());
        assert.equal(bar().value, progress);
      }
      await act(async () => previewTimer!());
      assert.equal(dom.window.document.querySelector("dialog"), null);
      assert.equal(requests, 0, "Preview must not poll, install, or restart the real server");
      assert.equal(dom.window.localStorage.length, 0);
      await act(async () => dom.window.document.querySelector<HTMLButtonElement>(".app-update")!.click());
      assert.equal(dom.window.document.querySelector("dialog progress"), null, "Reopening starts with the confirmation screen");
      assert.equal(install().disabled, false);
      return;
    }
    for (const [phase, progress] of [["installing", 25], ["building", 65], ["restarting", 95]] as const) {
      job = { id: "test-job", phase, progress, message: phase, updatedAt: Date.now() };
      await act(async () => poll());
      assert.equal(bar().value, progress);
      assert.ok(dom.window.document.querySelector(".update-progress-label")!.textContent!.includes(`${progress}%`));
    }
    offline = true;
    await act(async () => poll());
    assert.equal(bar().value, 95, "Disconnection must not invent progress or reset the last milestone");
    offline = false;
    job = { id: "test-job", phase: "failed", progress: 95, message: "Restored previous version", updatedAt: Date.now() };
    await act(async () => poll());
    assert.equal(bar().value, 95);
    assert.ok(dom.window.document.querySelector('[role="alert"]')!.textContent!.includes("Restored previous version"));
    await act(async () => [...dom.window.document.querySelectorAll<HTMLButtonElement>("dialog button")].find(button => button.textContent === "Cancel")!.click());
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>(".app-update")!.click());
    assert.equal(dom.window.document.querySelector("dialog progress"), null, "Reopening after failure starts with a fresh confirmation");
    assert.equal(dom.window.document.querySelector('[role="alert"]'), null);
    await act(async () => install().click());
    assert.equal(bar().value, 0, "A new attempt starts at zero");
  } finally {
    await act(async () => root.unmount());
    dom.window.close(); await rm(directory, { recursive: true, force: true });
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
