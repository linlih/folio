import fs from "node:fs";
import path from "node:path";
import { Editor } from "@tiptap/core";
import { UndoManager } from "loro-crdt";
import { beforeEach, describe, expect, it } from "vitest";
import { initCard } from "../src/docs/card";
import { extractIndex } from "../src/docs/index";
import { isRemoteTx, LoroBinding } from "../src/editor/binding";
import { baseExtensions } from "../src/editor/extensions";
import { initI18n } from "../src/i18n";
import { bind, device, press, settle, sync, typeText } from "./helpers";

async function cardEditor(doc = device(1n)) {
  initCard(doc, "note", "Card", 1);
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...baseExtensions(isRemoteTx, "", "document"), LoroBinding(doc, new UndoManager(doc, { mergeInterval: 0 }))],
  });
  await settle();
  return { editor, doc };
}

describe("Callout blocks and semantic UI token hygiene", () => {
  beforeEach(async () => {
    await initI18n("en");
  });

  it("creates callouts from markdown shortcuts, cycles tone on badge click, syncs via Loro, and extracts index text", async () => {
    const a = device(1n);
    const b = device(2n);
    const { editor } = await cardEditor(a);
    editor.commands.setContent("<p></p>");
    editor.commands.setTextSelection(1);

    typeText(editor, "[!tip] Helpful note");
    await settle();
    expect(editor.getHTML()).toContain('data-type="callout"');
    expect(editor.getHTML()).toContain('data-tone="tip"');
    expect(editor.getHTML()).toContain("Helpful note");

    // Clicking the badge cycles tip -> warn -> danger -> info.
    const badge = editor.view.dom.querySelector<HTMLButtonElement>(".callout-badge");
    expect(badge).not.toBeNull();
    badge!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(editor.getHTML()).toContain('data-tone="warn"');

    // Sync to replica B and bind another editor to confirm Loro roundtrip + index extraction.
    sync(a, b);
    const { editor: editorB } = await bind(b);
    expect(editorB.getHTML()).toContain('data-tone="warn"');
    expect(editorB.getHTML()).toContain("Helpful note");

    const extracted = extractIndex(b);
    expect(extracted.blocks.some((blk) => blk.text === "Helpful note")).toBe(true);

    // Double-Enter at trailing empty paragraph lifts out of callout cleanly.
    editor.commands.insertCallout("danger");
    typeText(editor, "Danger line");
    press(editor, "Enter");
    press(editor, "Enter");
    typeText(editor, "After callout");
    expect(editor.getHTML()).toMatch(/<p[^>]*>After callout<\/p>/);
    expect(editor.getHTML()).not.toContain("After callout</p></div>");

    // Backspace at start of sole paragraph unwraps a callout back to paragraph.
    editor.commands.setContent('<div data-type="callout" data-tone="info"><p>Inner</p></div>');
    editor.commands.setTextSelection(2);
    press(editor, "Backspace");
    expect(editor.getHTML()).toMatch(/^<p[^>]*>Inner<\/p>$/);
    expect(editor.getHTML()).not.toContain('data-type="callout"');

    // Callouts inside an outline item (journal) nest under the item and extract with its bid as parent.
    const jDoc = device(3n);
    initCard(jDoc, "journal", "2026-12-31", 1);
    const { editor: jEditor } = await bind(jDoc);
    jEditor.commands.setContent("<ul><li><p>Parent item</p></li></ul>");
    jEditor.commands.setTextSelection(5);
    jEditor.commands.insertCallout("warn");
    typeText(jEditor, "Outline note");
    await settle();
    expect(jEditor.getHTML()).toContain('data-type="callout"');
    expect(jEditor.getHTML()).toContain('data-tone="warn"');
    const jExtracted = extractIndex(jDoc);
    const parentBlock = jExtracted.blocks.find((blk) => blk.text === "Parent item");
    const calloutBlock = jExtracted.blocks.find((blk) => blk.text === "Outline note");
    expect(parentBlock).toBeDefined();
    expect(calloutBlock?.parent).toBe(parentBlock?.bid);

    // `!! ` markdown prefix works at the start of an empty outline item too.
    jEditor.commands.setContent("<ul><li><p></p></li></ul>");
    jEditor.commands.setTextSelection(3);
    typeText(jEditor, "!! Quick callout");
    await settle();
    expect(jEditor.getHTML()).toContain('data-tone="info"');
    expect(jEditor.getHTML()).toContain("Quick callout");

    jEditor.destroy();
    editor.destroy();
    editorB.destroy();
  });

  it("keeps Ember Paper palette intact, danger colors tokenized, and touch rules complete", () => {
    const srcRoot = path.resolve(import.meta.dirname, "../src");
    const tokens = fs.readFileSync(path.join(srcRoot, "design/tokens.css"), "utf8");
    expect(tokens).toContain("--paper: #fdfaf6;");
    expect(tokens).toContain("--danger: #b5523f;");
    expect(tokens).toContain("--danger: #ef7461;");

    const cssFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith(".css")) cssFiles.push(p);
      }
    };
    walk(srcRoot);

    for (const file of cssFiles) {
      const rel = path.relative(srcRoot, file);
      if (rel === "design/tokens.css" || rel === "print/print.css") continue;
      const lines = fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => !l.includes("--code-"));
      expect(lines.join("\n"), `hardcoded danger hex in ${rel}`).not.toMatch(/#(?:b5523f|c9524a|9a4434|c0392b)/i);
    }

    const phoneCss = fs.readFileSync(path.join(srcRoot, "shell/phone.css"), "utf8");
    expect(phoneCss).toContain(".tag-chip-remove");
    expect(phoneCss).toContain(".tag-add");
    expect(phoneCss).toContain(".tab-close");
  });
});
