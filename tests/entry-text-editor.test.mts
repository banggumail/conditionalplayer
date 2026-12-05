import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { JSDOM } from "jsdom";
import { transpileModule, JsxEmit, ModuleKind, ScriptTarget } from "typescript";
import { act, createElement, useState } from "react";
import type { EntryText } from "../lib/site-settings.ts";
import type { Editor } from "@tiptap/core";
import { entryTextDocument } from "../lib/entry-text-format.ts";

test("Text editor adds numbered entries, edits content and size independently, and removes entries", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: "http://localhost", pretendToBeVisual: true });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true,
    Node: dom.window.Node, Element: dom.window.Element, Text: dom.window.Text,
    DOMParser: dom.window.DOMParser, MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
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
    const source = (await readFile(`app/admin/${name}.tsx`, "utf8"))
      .replace('"@/lib/entry-text-editor.ts"', JSON.stringify(pathToFileURL(resolve("lib/entry-text-editor.ts")).href))
      .replace('"@/lib/entry-text-format.ts"', JSON.stringify(pathToFileURL(resolve("lib/entry-text-format.ts")).href));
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
    const contents = dom.window.document.querySelectorAll<HTMLElement & { editor: Editor }>('[role="textbox"]');
    for (const content of contents) content.editor.view.setProps({ handleScrollToSelection: () => true });
    await act(async () => {
      contents[1].editor.commands.setContent(entryTextDocument({ content: "나만의 두 번째 문구" }));
    });
    await act(async () => {
      const size = dom.window.document.querySelector<HTMLInputElement>('input[aria-label="Text 2 Font size"]')!;
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(size, "64");
      size.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    assert.deepEqual(draft[1], { content: "나만의 두 번째 문구", fontSize: 64 });
    assert.deepEqual(draft[0], { content: "text 1", fontSize: 14 });
    await act(async () => dom.window.document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
    assert.deepEqual(submitted, draft);
    const second = contents[1].editor;
    const selectedText = (): EntryText => draft[1];
    assert.equal(findButton("Text 2 Bold").disabled, false, "Formatting is available at the caret");
    assert.ok(findButton("Text 2 Bold").querySelector("strong"));
    const color = dom.window.document.querySelector<HTMLInputElement>('input[aria-label="Text 2 Color"]')!;
    assert.equal(color.value, "#000000");
    const item = contents[1].closest("fieldset")!;
    assert.deepEqual([...item.querySelectorAll(".entry-text-divider")].map(divider => divider.textContent), ["|", "|"]);
    const plainContent = selectedText().content;
    await act(async () => { second.commands.setTextSelection(second.state.doc.content.size - 1); });
    for (const mark of ["Bold", "Italic", "Underline"]) {
      await act(async () => findButton(`Text 2 ${mark}`).click());
      assert.equal(findButton(`Text 2 ${mark}`).getAttribute("aria-pressed"), "true");
    }
    assert.equal(selectedText().content, plainContent, "Changing typing format must not change existing text");
    await act(async () => color.focus());
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(color, "#123abc");
      color.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => { second.commands.insertContent("새글자"); });
    assert.deepEqual(selectedText().spans, [
      { text: plainContent }, { text: "새글자", bold: true, italic: true, underline: true, color: "#123abc" },
    ], "Color changes at the caret retain the other typing styles");
    await act(async () => { second.commands.setTextSelection(1); });
    assert.equal(findButton("Text 2 Bold").getAttribute("aria-pressed"), "false", "Toolbar follows the caret's text style");
    assert.equal(color.value, "#000000");
    await act(async () => { second.commands.setContent(entryTextDocument({ content: plainContent })); });
    await act(async () => { second.commands.setTextSelection({ from: 1, to: 4 }); });
    for (const mark of ["Bold", "Italic", "Underline"]) {
      assert.equal(findButton(`Text 2 ${mark}`).disabled, false);
      await act(async () => findButton(`Text 2 ${mark}`).click());
    }
    await act(async () => color.focus());
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(color, "#cc3300");
      color.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    assert.deepEqual(draft[1].spans, [
      { text: "나만의", bold: true, italic: true, underline: true, color: "#cc3300" },
      { text: " 두 번째 문구" },
    ]);
    for (const selector of ["strong", "em", "u", 'span[style*="color"]']) {
      assert.equal(contents[1].querySelector(selector)?.textContent, "나만의");
    }
    assert.deepEqual(draft[0], { content: "text 1", fontSize: 14 }, "Formatting cannot affect another entry");
    await act(async () => dom.window.document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
    assert.deepEqual(submitted, draft, "Apply saves selection-level formatting");
    await act(async () => { second.commands.setTextSelection({ from: 1, to: 4 }); });
    await act(async () => findButton("Text 2 Bold").click());
    assert.equal(selectedText().spans![0].bold, undefined, "Clicking an active mark removes only that mark");
    assert.equal(selectedText().spans![0].italic, true);
    await act(async () => { second.commands.undo(); });
    assert.equal(selectedText().spans![0].bold, true, "Undo restores the selected formatting");
    await act(async () => { second.commands.setTextSelection(second.state.doc.content.size - 1); second.commands.splitBlock(); });
    assert.equal(draft[1].content, "나만의 두 번째 문구\n", "Enter creates another line without losing selected formatting");
    assert.equal(contents[1].querySelectorAll("p").length, 2);
    await act(async () => { second.commands.setContent(entryTextDocument({ content: "x".repeat(1000) })); });
    await act(async () => { second.commands.insertContentAt(1001, "y"); });
    assert.equal(draft[1].content.length, 1000, "Typing and pasting cannot exceed the saved text limit");
    await act(async () => { second.commands.setContent('<p onclick="alert(1)"><strong>Safe</strong><img src=x onerror="alert(1)"></p>'); });
    assert.deepEqual(draft[1].spans, [{ text: "Safe", bold: true }]);
    assert.equal(contents[1].querySelector("img,script,[onclick],[onerror]"), null);
    await remove("Delete Text 2");
    assert.equal(draft.length, 2);
    assert.equal(draft[1].content, "text 3");
    const remaining = dom.window.document.querySelectorAll<HTMLElement & { editor: Editor }>('[role="textbox"]')[1];
    assert.equal(remaining.getAttribute("aria-label"), "Text 2 내용");
    await act(async () => { remaining.editor.commands.undo(); });
    assert.equal(draft[1].content, "text 3", "A remaining entry cannot undo into a deleted entry's content");
    await remove("Delete Text 2");
    assert.equal(draft.length, 1);
    assert.equal(findButton("Delete Text 1").disabled, false);
    await remove("Delete Text 1");
    assert.deepEqual(draft, []);
    assert.equal(dom.window.document.querySelectorAll('[role="textbox"]').length, 0);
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
