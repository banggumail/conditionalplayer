import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { JSDOM } from "jsdom";
import { transpileModule, JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { act, createElement, useState } from "react";
import type { EntryText } from "../lib/site-settings.ts";

test("Text editor adds numbered entries, edits content and size independently, and removes entries", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "http://localhost" });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string, init: RequestInit) => {
      assert.equal(url, "/api/admin/verify-password");
      assert.deepEqual(JSON.parse(String(init.body)), { password: "delete-password" });
      return Response.json({ verified: true });
    } };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  await mkdir("work", { recursive: true });
  const directory = await mkdtemp(resolve("work/text-editor-test-"));
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    for (const name of ["password-delete-button", "entry-text-settings"]) {
    const source = await readFile(`app/admin/${name}.tsx`, "utf8");
    const { outputText } = transpileModule(source, { fileName: `${name}.tsx`, compilerOptions: {
      jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, target: ScriptTarget.ES2022,
    } });
    await writeFile(join(directory, `${name}.mjs`), outputText.replace('"./password-delete-button"', '"./password-delete-button.mjs"'));
    }
    const { default: Editor } = await import(pathToFileURL(join(directory, "entry-text-settings.mjs")).href);
    let draft: EntryText[] = [], submitted: EntryText[] | null = null;
    function Harness() {
      const [texts, setTexts] = useState<EntryText[]>([]);
      draft = texts;
      return createElement(Editor, { texts, disabled: false, onChange: setTexts,
        onSubmit: (event: { preventDefault: () => void }) => { event.preventDefault(); submitted = texts; },
        actions: createElement("button", { type: "submit" }, "Apply") });
    }
    await act(async () => root.render(createElement(Harness)));
    const findButton = (label: string) => dom.window.document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    const remove = async (label: string) => {
      const before = draft.length;
      await act(async () => findButton(label).click());
      assert.equal(draft.length, before, "Delete must wait for password confirmation");
      const input = dom.window.document.querySelector<HTMLInputElement>('dialog input[type="password"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "delete-password");
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
      await act(async () => dom.window.document.querySelector("dialog form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
    };
    for (let index = 1; index <= 3; index++) {
      await act(async () => findButton("Add text").click());
      assert.equal(dom.window.document.querySelectorAll("legend")[index - 1].textContent, `Text ${index}`);
      assert.equal(draft[index - 1].content, `text ${index}`);
    }
    assert.equal(findButton("Add text").textContent, "Add");
    assert.equal(findButton("Delete Text 1").textContent, "Delete");
    const contents = dom.window.document.querySelectorAll("textarea");
    assert.equal(contents[0].rows, 1);
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(contents[1], "나만의 두 번째 문구");
      contents[1].dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      const size = dom.window.document.querySelector<HTMLInputElement>('input[aria-label="Text 2 Font size"]')!;
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(size, "64");
      size.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    assert.deepEqual(draft[1], { content: "나만의 두 번째 문구", fontSize: 64 });
    assert.deepEqual(draft[0], { content: "text 1", fontSize: 14 });
    await act(async () => dom.window.document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
    assert.deepEqual(submitted, draft);
    await remove("Delete Text 2");
    assert.equal(draft.length, 2);
    assert.equal(draft[1].content, "text 3");
    await remove("Delete Text 2");
    assert.equal(draft.length, 1);
    assert.equal(findButton("Delete Text 1").disabled, false);
    await remove("Delete Text 1");
    assert.deepEqual(draft, []);
    assert.equal(dom.window.document.querySelectorAll("textarea").length, 0);
    await act(async () => dom.window.document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
    assert.deepEqual(submitted, [], "The empty sequence can be applied");
    await act(async () => findButton("Add text").click());
    assert.deepEqual(draft, [{ content: "text 1", fontSize: 14 }]);
  } finally {
    await act(async () => root.unmount());
    dom.window.close(); await rm(directory, { recursive: true, force: true });
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
