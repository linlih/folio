import { Editor } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import { UndoManager } from "loro-crdt";
import { describe, expect, it } from "vitest";
import { initCard } from "../src/docs/card";
import { isRemoteTx, LoroBinding } from "../src/editor/binding";
import { baseExtensions } from "../src/editor/extensions";
import { bind, device, press, typeText } from "./helpers";

async function card(html = "<p></p>") {
  const doc = device(1n);
  initCard(doc, "note", "", 1);
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...baseExtensions(isRemoteTx, "", "document"), LoroBinding(doc, new UndoManager(doc, {}))],
  });
  await Promise.resolve();
  editor.commands.setContent(html);
  editor.commands.setTextSelection(1);
  return editor;
}

async function journal(html = "<ul><li><p></p></li></ul>") {
  const doc = device(1n);
  initCard(doc, "journal", "", 1);
  const { editor } = await bind(doc);
  editor.commands.setContent(html);
  editor.commands.setTextSelection(3);
  return editor;
}

function simulateCompositionCommit(e: Editor, text: string) {
  const view = e.view;
  const from = view.state.selection.from;
  view.dispatch(view.state.tr.insertText(text, from, from));
  view.dom.dispatchEvent(new CompositionEvent("compositionend", { data: text }));
}

function pastePlain(e: Editor, text: string) {
  const event = {
    clipboardData: {
      getData: (t: string) => (t === "text/plain" ? text : ""),
    },
  } as unknown as ClipboardEvent;
  const slice = new Slice(e.schema.nodes.paragraph.create(null, text ? e.schema.text(text) : null).content, 0, 0);
  const handled = e.view.someProp("handlePaste", (f) => f(e.view, event, slice));
  if (!handled) e.view.dispatch(e.state.tr.replaceSelection(slice).setMeta("paste", true).setMeta("uiEvent", "paste"));
}

describe("Markdown input & rendering audit", () => {
  it("bolds **AA** AA in document and outline modes when typed char-by-char", async () => {
    const docEditor = await card();
    typeText(docEditor, "**AA** AA");
    expect(docEditor.getHTML()).toContain("<strong>AA</strong> AA");

    const jEditor = await journal();
    typeText(jEditor, "**AA** AA");
    expect(jEditor.getHTML()).toContain("<strong>AA</strong> AA");
  });

  it("bolds **AA** and __AA__ after CJK text or punctuation without leading space", async () => {
    const e1 = await card();
    typeText(e1, "这是**AA**测试");
    expect(e1.getHTML()).toContain("这是<strong>AA</strong>测试");

    const e2 = await card();
    typeText(e2, "(**AA**)");
    expect(e2.getHTML()).toContain("(<strong>AA</strong>)");

    const e3 = await card();
    typeText(e3, "这是__AA__测试");
    expect(e3.getHTML()).toContain("这是<strong>AA</strong>测试");
  });

  it("converts bold when IME compositionend commits **AA** AA or **AA** at once", async () => {
    const e1 = await card();
    simulateCompositionCommit(e1, "**AA** AA");
    await new Promise((r) => setTimeout(r, 10));
    expect(e1.getHTML()).toContain("<strong>AA</strong> AA");

    const e2 = await card();
    simulateCompositionCommit(e2, "中文**加粗**测试");
    await new Promise((r) => setTimeout(r, 10));
    expect(e2.getHTML()).toContain("中文<strong>加粗</strong>测试");

    // Multi-character insertText (e.g. macOS IME insertText: without compositionend)
    const e3 = await card();
    const { from } = e3.state.selection;
    expect(e3.view.someProp("handleTextInput", (f) => f(e3.view, from, from, "**AA** AA", () => e3.state.tr.insertText("**AA** AA", from, from)))).toBe(true);
    expect(e3.getHTML()).toContain("<strong>AA</strong> AA");
  });

  it("supports *italic*, _italic_, ***bold italic***, and ~~strike~~ with CJK/punctuation, without breaking **bold** or snake_case", async () => {
    const e1 = await card();
    typeText(e1, "这是*斜体*测试");
    expect(e1.getHTML()).toContain("这是<em>斜体</em>测试");

    const e2 = await card();
    typeText(e2, "这是_斜体_测试");
    expect(e2.getHTML()).toContain("这是<em>斜体</em>测试");

    const e3 = await card();
    typeText(e3, "这是~~删除~~测试");
    expect(e3.getHTML()).toContain("这是<s>删除</s>测试");

    const e4 = await card();
    typeText(e4, "***粗斜***");
    expect(e4.getHTML()).toMatch(/<strong><em>粗斜<\/em><\/strong>|<em><strong>粗斜<\/strong><\/em>/);

    // Negative cases: identifiers & URLs with underscores must stay literal.
    const neg = await card();
    typeText(neg, "foo_bar_baz foo__bar__baz https://a.com/x_y_z");
    expect(neg.getHTML()).not.toContain("<em>");
    expect(neg.getHTML()).not.toContain("<strong>");
  });

  it("supports [text](url) link syntax on typing without breaking [[card]] links", async () => {
    const e1 = await card();
    typeText(e1, "see [Folio](https://example.com) now");
    expect(e1.getHTML()).toContain('<a ');
    expect(e1.getHTML()).toContain('href="https://example.com"');
    expect(e1.getHTML()).toContain(">Folio</a>");

    const e2 = await journal();
    typeText(e2, "see [[Card]]");
    expect(e2.getHTML()).not.toContain("<a ");
  });

  it("supports $x^2$ inline math while ignoring currency like $100 and $200", async () => {
    const e1 = await card();
    typeText(e1, "formula $x^2$ here");
    expect(e1.getHTML()).toContain('data-type="inline-math"');
    expect(e1.getHTML()).toContain('data-latex="x^2"');

    const e2 = await card();
    typeText(e2, "costs $100 and $200 total");
    expect(e2.getHTML()).not.toContain('data-type="inline-math"');
  });

  it("supports > quote and --- horizontal rule in outline mode as well as document mode", async () => {
    const jQuote = await journal();
    typeText(jQuote, "> quoted line");
    expect(jQuote.getHTML()).toMatch(/data-display="quote"|<blockquote/);

    const jHr = await journal();
    typeText(jHr, "---");
    expect(jHr.getHTML()).toContain("<hr");
  });

  it("pastes inline Markdown in a single line even adjacent to CJK text", async () => {
    const e = await card();
    pastePlain(e, "这是**AA**测试和*BB*和~~CC~~和***DD***和$x^2$");
    expect(e.getHTML()).toContain("<strong>AA</strong>");
    expect(e.getHTML()).toContain("<em>BB</em>");
    expect(e.getHTML()).toContain("<s>CC</s>");
    expect(e.getHTML()).toMatch(/<strong><em>DD<\/em><\/strong>|<em><strong>DD<\/strong><\/em>/);
    expect(e.getHTML()).toContain('data-latex="x^2"');
  });

  it("supports ```code fences inside outline items and preserves Backspace shortcut undo", async () => {
    const jCode = await journal();
    typeText(jCode, "```ts ");
    expect(jCode.getHTML()).toContain("<pre ");
    expect(jCode.getHTML()).toContain('class="language-ts"');

    // Backspace right after **AA** restores literal **AA**; subsequent IME commit elsewhere leaves it literal.
    const e = await card();
    typeText(e, "**AA**");
    expect(e.getHTML()).toContain("<strong>AA</strong>");
    press(e, "Backspace");
    expect(e.getHTML()).not.toContain("<strong>");
    expect(e.getText()).toBe("**AA**");
    simulateCompositionCommit(e, " 测试");
    await new Promise((r) => setTimeout(r, 10));
    expect(e.getText()).toBe("**AA** 测试");
    expect(e.getHTML()).not.toContain("<strong>");
  });
});
