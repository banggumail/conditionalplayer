"use client";

import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Mark } from "@tiptap/pm/model";
import type { EntryText } from "@/lib/site-settings.ts";
import { createEntryTextEditor } from "@/lib/entry-text-editor.ts";
import { entryTextColor, entryTextDocument, entryTextFromDocument } from "@/lib/entry-text-format.ts";
import PasswordDeleteButton from "./password-delete-button";

function EntryTextItem({ text, index, disabled, onChange, onDelete }: {
  text: EntryText; index: number; disabled: boolean;
  onChange: (patch: Partial<EntryText>) => void; onDelete: () => void;
}) {
  const element = useRef<HTMLDivElement>(null), editor = useRef<Editor | null>(null);
  const label = `Text ${index + 1}`;
  const initial = useRef({ text, disabled, label });
  const change = useRef(onChange);
  const colorSelection = useRef<{ from: number; to: number; marks: readonly Mark[] | null } | null>(null);
  const [selection, setSelection] = useState({ bold: false, italic: false, underline: false, color: "#000000" });
  useEffect(() => { change.current = onChange; }, [onChange]);
  useEffect(() => {
    if (!element.current) return;
    const instance = createEntryTextEditor({ element: element.current, ...initial.current,
      label: `${initial.current.label} 내용`,
      onChange: patch => change.current({ ...patch, spans: patch.spans }),
      onSelection: instance => setSelection({
        bold: instance.isActive("bold"), italic: instance.isActive("italic"), underline: instance.isActive("underline"),
        color: entryTextColor(instance.getAttributes("textStyle").color) ?? "#000000" }),
    });
    editor.current = instance;
    return () => { editor.current = null; instance.destroy(); };
  }, []);
  useEffect(() => {
    const instance = editor.current;
    if (!instance) return;
    const document = entryTextDocument(text);
    if (JSON.stringify(entryTextFromDocument(instance.getJSON())) !== JSON.stringify(entryTextFromDocument(document))) {
      instance.commands.setContent(document, { emitUpdate: false });
    }
  }, [text]);
  useEffect(() => { editor.current?.setEditable(!disabled, false); }, [disabled]);
  useEffect(() => {
    const instance = editor.current;
    if (instance) instance.setOptions({ editorProps: { ...instance.options.editorProps,
      attributes: { ...instance.options.editorProps.attributes, "aria-label": `${label} 내용` } } });
  }, [label]);

  function toggle(mark: "bold" | "italic" | "underline") {
    const instance = editor.current;
    if (!instance || disabled) return;
    instance.view.dispatch(closeHistory(instance.state.tr));
    instance.chain().focus().toggleMark(mark).run();
  }
  function rememberColorSelection() {
    const instance = editor.current;
    if (!instance) return;
    const range = instance.state.selection;
    colorSelection.current = { from: range.from, to: range.to,
      marks: range.empty ? instance.state.storedMarks ?? range.$from.marks() : null };
    instance.view.dispatch(closeHistory(instance.state.tr));
  }
  return <fieldset className="entry-text-item" disabled={disabled}>
    <legend>{label}</legend>
    <div className="admin-field" ref={element} />
    <div className="entry-text-options">
      <div className="entry-text-format-options">
        <label>Font size <input type="number" min={12} max={240} step={1} required
          aria-label={`${label} Font size`} value={text.fontSize || ""}
          onChange={event => onChange({ fontSize: Number(event.target.value) })} /> px</label>
        <span className="entry-text-divider" aria-hidden="true">|</span>
        <div className="entry-text-toolbar" role="group" aria-label={`${label} 글자 서식`}>
          {(["bold", "italic", "underline"] as const).map((mark, index) => <button key={mark} type="button"
            className={`admin-action-button entry-text-format-button entry-text-${mark}`} aria-label={`${label} ${["Bold", "Italic", "Underline"][index]}`}
            title={["굵게", "기울임", "밑줄"][index]}
            aria-pressed={selection[mark]} disabled={disabled}
            onMouseDown={event => event.preventDefault()} onClick={() => toggle(mark)}>{mark === "bold" ? <strong>B</strong> : ["B", "I", "U"][index]}</button>)}
          <span className="entry-text-divider" aria-hidden="true">|</span>
          <label className="entry-text-color">Color <input type="color" value={selection.color}
            aria-label={`${label} Color`} title="글자 색상" disabled={disabled}
            onPointerDown={rememberColorSelection} onFocus={rememberColorSelection}
            onChange={event => {
              const instance = editor.current, range = colorSelection.current;
              if (!instance || disabled || !range) return;
              const chain = instance.chain().focus().setTextSelection({ from: range.from, to: range.to });
              if (range.from === range.to) chain.command(({ tr }) => { tr.setStoredMarks(range.marks); return true; });
              chain.setColor(event.target.value).run();
            }} /></label>
        </div>
      </div>
      <PasswordDeleteButton title="Delete text" description={`${label}을 삭제합니다.`}
        aria-label={`Delete ${label}`} disabled={disabled} onDelete={onDelete} />
    </div>
  </fieldset>;
}

export default function EntryTextSettings({ texts, disabled, onChange, onSubmit, actions }: {
  texts: EntryText[]; disabled: boolean; onChange: (texts: EntryText[]) => void;
  onSubmit: (event: SyntheticEvent) => void; actions: ReactNode;
}) {
  const [entryKeys, setEntryKeys] = useState(() => texts.map((_, index) => index));
  const nextKey = useRef(texts.length);
  function update(index: number, patch: Partial<EntryText>) {
    onChange(texts.map((text, i) => {
      if (i !== index) return text;
      const updated = { ...text, ...patch };
      if (!updated.spans) delete updated.spans;
      return updated;
    }));
  }
  return <form className="admin-card entry-text-card" aria-labelledby="entry-text-heading" onSubmit={onSubmit}>
    <div className="entry-text-heading">
      <h2 id="entry-text-heading">Text</h2>
      <button type="button" className="admin-action-button" disabled={disabled} aria-label="Add text"
        onClick={() => {
          const key = nextKey.current++;
          setEntryKeys(keys => [...keys, key]);
          onChange([...texts, { content: `text ${texts.length + 1}`, fontSize: 14 }]);
        }}>Add</button>
    </div>
    <div className="entry-text-list">
      {texts.map((text, index) => <EntryTextItem key={entryKeys[index] ?? `external-${index}`} text={text} index={index} disabled={disabled}
        onChange={patch => update(index, patch)} onDelete={() => {
          setEntryKeys(keys => keys.filter((_, i) => i !== index));
          onChange(texts.filter((_, i) => i !== index));
        }} />)}
    </div>
    <p className="admin-help">{texts.length ? "텍스트를 순서대로 모두 클릭하면 영상이 소리와 함께 재생됩니다." : "텍스트가 없으면 영상이 음소거로 재생되며, 화면을 클릭하거나 터치하면 소리가 켜집니다."}</p>
    {actions}
  </form>;
}
