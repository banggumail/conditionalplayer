import type { JSONContent } from "@tiptap/core";
import type { EntryText } from "./site-settings.ts";

type Span = NonNullable<EntryText["spans"]>[number];

export function entryTextColor(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(value)) return `#${[...value.slice(1)].map(char => char + char).join("")}`.toLowerCase();
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(value);
  if (rgb && rgb.slice(1).every(channel => Number(channel) <= 255)) {
    return `#${rgb.slice(1).map(channel => Number(channel).toString(16).padStart(2, "0")).join("")}`;
  }
}

// Only plain text and the four supported marks are persisted, never HTML.
export function entryTextDocument(text: Pick<EntryText, "content" | "spans">): JSONContent {
  const paragraphs: JSONContent[] = [{ type: "paragraph", content: [] }];
  for (const span of text.spans ?? [{ text: text.content }]) {
    const marks: NonNullable<JSONContent["marks"]> = [];
    if (span.bold) marks.push({ type: "bold" });
    if (span.italic) marks.push({ type: "italic" });
    if (span.underline) marks.push({ type: "underline" });
    const color = entryTextColor(span.color);
    if (color) marks.push({ type: "textStyle", attrs: { color } });
    span.text.split("\n").forEach((part, index) => {
      if (index) paragraphs.push({ type: "paragraph", content: [] });
      if (part) paragraphs[paragraphs.length - 1].content!.push({ type: "text", text: part, ...(marks.length ? { marks } : {}) });
    });
  }
  return { type: "doc", content: paragraphs };
}

export function entryTextFromDocument(document: JSONContent): Pick<EntryText, "content" | "spans"> {
  const spans: Span[] = [];
  function append(text: string, style: Omit<Span, "text"> = {}) {
    if (!text) return;
    const previous = spans[spans.length - 1];
    if (previous && previous.bold === style.bold && previous.italic === style.italic &&
        previous.underline === style.underline && previous.color === style.color) previous.text += text;
    else spans.push({ text,
      ...(style.bold ? { bold: true } : {}), ...(style.italic ? { italic: true } : {}),
      ...(style.underline ? { underline: true } : {}), ...(style.color ? { color: style.color } : {}),
    });
  }
  for (const [index, paragraph] of (document.content ?? []).entries()) {
    if (index) append("\n");
    for (const node of paragraph.content ?? []) {
      if (node.type === "hardBreak") { append("\n"); continue; }
      if (node.type !== "text") continue;
      const style: Omit<Span, "text"> = {};
      for (const mark of node.marks ?? []) {
        if (mark.type === "bold" || mark.type === "italic" || mark.type === "underline") style[mark.type] = true;
        if (mark.type === "textStyle") {
          const color = entryTextColor(mark.attrs?.color);
          if (color) style.color = color;
        }
      }
      append(node.text ?? "", style);
    }
  }
  const content = spans.map(span => span.text).join("");
  return spans.some(span => span.bold || span.italic || span.underline || span.color) ? { content, spans } : { content };
}
