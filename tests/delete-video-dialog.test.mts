import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { JSDOM } from "jsdom";
import { transpileModule, JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { act, createElement } from "react";

test("submitting a password-confirmed delete in a portal does not also Apply Videos", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div><div id="portal"></div></body></html>', { url: "http://localhost" });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  await mkdir("work", { recursive: true });
  const directory = await mkdtemp(resolve("work/delete-dialog-test-"));
  const { createRoot } = await import("react-dom/client");
  const { createPortal } = await import("react-dom");
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    const source = await readFile("app/admin/delete-video-dialog.tsx", "utf8");
    const { outputText } = transpileModule(source, { fileName: "delete-video-dialog.tsx", compilerOptions: {
      jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, target: ScriptTarget.ES2022,
    } });
    const file = join(directory, "dialog.mjs"); await writeFile(file, outputText);
    const { default: DeleteDialog } = await import(pathToFileURL(file).href);
    let applies = 0, deletes = 0;
    const video = { url: "/api/media/test.mp4", name: "test.mp4", mime: "video/mp4", size: 1 };
    await act(async () => {
      root.render(createElement("form", { onSubmit: (event: { preventDefault: () => void }) => { event.preventDefault(); applies++; } },
        createPortal(createElement(DeleteDialog, { video, busy: false, onCancel: () => {}, onDelete: async (_video: unknown, password: string) => {
          assert.equal(password, "test-password"); deletes++;
        } }), dom.window.document.getElementById("portal")!)));
    });
    const input = dom.window.document.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "test-password");
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    assert.equal(dom.window.document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled, false);
    await act(async () => {
      dom.window.document.querySelector("dialog form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
    });
    assert.equal(deletes, 1, "Delete must run once");
    assert.equal(applies, 0, "The portal must not submit the ancestor Videos form");
  } finally {
    await act(async () => root.unmount());
    dom.window.close(); await rm(directory, { recursive: true, force: true });
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
