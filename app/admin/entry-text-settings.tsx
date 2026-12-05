"use client";

import type { ReactNode, SyntheticEvent } from "react";
import type { EntryText } from "@/lib/site-settings.ts";
import PasswordDeleteButton from "./password-delete-button";

export default function EntryTextSettings({ texts, disabled, onChange, onSubmit, actions }: {
  texts: EntryText[]; disabled: boolean; onChange: (texts: EntryText[]) => void;
  onSubmit: (event: SyntheticEvent) => void; actions: ReactNode;
}) {
  function update(index: number, patch: Partial<EntryText>) {
    onChange(texts.map((text, i) => i === index ? { ...text, ...patch } : text));
  }

  return <form className="admin-card entry-text-card" aria-labelledby="entry-text-heading" onSubmit={onSubmit}>
    <div className="entry-text-heading">
      <h2 id="entry-text-heading">Text</h2>
      <button type="button" className="admin-action-button" disabled={disabled} aria-label="Add text"
        onClick={() => onChange([...texts, { content: `text ${texts.length + 1}`, fontSize: 14 }])}>Add</button>
    </div>
    <div className="entry-text-list">
      {texts.map((text, index) => <fieldset className="entry-text-item" key={index} disabled={disabled}>
        <legend>Text {index + 1}</legend>
        <label className="admin-field">
          <span className="sr-only">Text {index + 1} 내용</span>
          <textarea value={text.content} maxLength={1000} required rows={1}
            onChange={event => update(index, { content: event.target.value })} />
        </label>
        <div className="entry-text-options">
          <label>Font size <input type="number" min={12} max={240} step={1} required
            aria-label={`Text ${index + 1} Font size`} value={text.fontSize || ""}
            onChange={event => update(index, { fontSize: Number(event.target.value) })} /> px</label>
          <PasswordDeleteButton title="Delete text" description={`Text ${index + 1}을 삭제합니다.`}
            aria-label={`Delete Text ${index + 1}`} disabled={disabled} onDelete={() => onChange(texts.filter((_, i) => i !== index))} />
        </div>
      </fieldset>)}
    </div>
    <p className="admin-help">{texts.length ? "텍스트를 순서대로 모두 클릭하면 영상이 소리와 함께 재생됩니다." : "텍스트가 없으면 영상이 음소거로 재생되며, 화면을 클릭하거나 터치하면 소리가 켜집니다."}</p>
    {actions}
  </form>;
}
