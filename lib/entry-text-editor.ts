import { Editor, Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import { entryTextDocument, entryTextFromDocument } from "./entry-text-format.ts";
import type { EntryText } from "./site-settings.ts";

const lengthLimit = Extension.create({
  name: "entryTextLengthLimit",
  addProseMirrorPlugins() {
    return [new Plugin({ filterTransaction: transaction => !transaction.docChanged ||
      transaction.doc.textBetween(0, transaction.doc.content.size, "\n", "\n").length <= 1000 })];
  },
});

export function createEntryTextEditor({ element, text, label, disabled, onChange, onSelection }: {
  element: HTMLElement; text: EntryText; label: string; disabled: boolean;
  onChange: (patch: Pick<EntryText, "content" | "spans">) => void;
  onSelection: (editor: Editor) => void;
}) {
  return new Editor({
    element, content: entryTextDocument(text), editable: !disabled,
    extensions: [StarterKit.configure({ blockquote: false, bulletList: false, code: false, codeBlock: false,
      dropcursor: false, gapcursor: false, heading: false, horizontalRule: false, link: false,
      listItem: false, listKeymap: false, orderedList: false, strike: false, trailingNode: false }),
    TextStyle, Color, lengthLimit],
    editorProps: { attributes: { role: "textbox", "aria-label": label, "aria-multiline": "true", "aria-required": "true", class: "entry-text-editor" } },
    onUpdate: ({ editor }) => onChange(entryTextFromDocument(editor.getJSON())),
    onTransaction: ({ editor }) => onSelection(editor),
  });
}
