import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { JSDOM } from "jsdom";
import { transpileModule, JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { act, createElement } from "react";

for (const verify of [true, false]) test(`password deletion (${verify ? "draft" : "API"}) rejects incorrect passwords and does not submit its parent form`, async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "http://localhost" });
  let verifications = 0, deletions = 0, applies = 0;
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string, init: RequestInit) => {
      assert.equal(url, "/api/admin/verify-password"); verifications++;
      return JSON.parse(String(init.body)).password === "correct-password"
        ? Response.json({ verified: true }) : Response.json({ error: "비밀번호가 올바르지 않습니다." }, { status: 400 });
    } };
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  await mkdir("work", { recursive: true });
  const directory = await mkdtemp(resolve("work/password-delete-test-"));
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root")!);
  try {
    const source = await readFile("app/admin/password-delete-button.tsx", "utf8");
    const { outputText } = transpileModule(source, { fileName: "password-delete-button.tsx", compilerOptions: {
      jsx: JsxEmit.ReactJSX, module: ModuleKind.ESNext, target: ScriptTarget.ES2022,
    } });
    await writeFile(join(directory, "button.mjs"), outputText);
    const { default: Button } = await import(pathToFileURL(join(directory, "button.mjs")).href);
    await act(async () => root.render(createElement("main", { className: "admin-shell" },
      createElement("form", { onSubmit: (event: { preventDefault: () => void }) => { event.preventDefault(); applies++; } },
        createElement(Button, { title: "Delete", description: "선택 항목을 삭제합니다.", verify, "aria-label": "Delete item",
          onDelete: async (password: string) => {
            if (!verify && password !== "correct-password") throw new Error("비밀번호가 올바르지 않습니다.");
            assert.equal(password, "correct-password"); deletions++;
          } })))));
    const open = async () => act(async () => dom.window.document.querySelector<HTMLButtonElement>('[aria-label="Delete item"]')!.click());
    const submit = async (password: string) => {
      const input = dom.window.document.querySelector<HTMLInputElement>('dialog input[type="password"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, password);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
      await act(async () => dom.window.document.querySelector("dialog form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
    };
    await open();
    assert.equal(deletions, 0);
    assert.equal(dom.window.document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.disabled, true);
    await submit("incorrect-password");
    assert.equal(deletions, 0);
    assert.ok(dom.window.document.querySelector('[role="alert"]')!.textContent!.includes("비밀번호"));
    assert.equal(dom.window.document.querySelector<HTMLInputElement>("dialog input")!.value, "");
    await submit("correct-password");
    assert.equal(deletions, 1);
    assert.equal(verifications, verify ? 2 : 0, "API deletion verifies once at the deletion endpoint");
    assert.equal(applies, 0);
    assert.equal(dom.window.document.querySelector("dialog"), null);
    await open();
    assert.equal(dom.window.document.querySelector<HTMLInputElement>("dialog input")!.value, "");
    await act(async () => dom.window.document.querySelector<HTMLButtonElement>('dialog button[type="button"]')!.click());
    assert.equal(deletions, 1);
    assert.equal(dom.window.document.querySelector("dialog"), null);
  } finally {
    await act(async () => root.unmount()); dom.window.close();
    await rm(directory, { recursive: true, force: true });
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  }
});
