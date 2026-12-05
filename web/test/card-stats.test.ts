import { describe, expect, it } from "vitest";
import i18n from "../src/i18n";
import { editorWords, formatReadingTime, readingTime, selectionStats } from "../src/card/CardStats";
import { bodyFacts, initCard } from "../src/docs/card";
import { press } from "./helpers";
import { bind, cursorAfter, device, settle } from "./helpers";

describe("readingTime", () => {
  it("categorizes empty, short, and multi-minute reads", () => {
    expect(readingTime(0)).toEqual({ kind: "none", minutes: 0 });
    expect(readingTime(1)).toEqual({ kind: "underOne", minutes: 1 });
    expect(readingTime(299)).toEqual({ kind: "underOne", minutes: 1 });
    expect(readingTime(300)).toEqual({ kind: "minutes", minutes: 1 });
    expect(readingTime(450)).toEqual({ kind: "minutes", minutes: 2 });

    expect(formatReadingTime(i18n.t.bind(i18n), 0)).toBe("0 min");
    expect(formatReadingTime(i18n.t.bind(i18n), 120)).toBe("< 1 min");
    expect(formatReadingTime(i18n.t.bind(i18n), 600)).toBe("2 min");
  });
});

describe("single-card stats", () => {
  it("counts words, non-whitespace chars, headings, tasks, distinct links, and files", async () => {
    const doc = device(11n);
    initCard(doc, "note", "Ignored card title", 1_000);
    const { editor } = await bind(doc);
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1, bid: "h1" }, content: [{ type: "text", text: "Hello 世界" }] },
        {
          type: "paragraph",
          attrs: { bid: "p1" },
          content: [
            { type: "text", text: "See " },
            { type: "cardLink", attrs: { cardId: "c1", title: "Target Card" } },
            { type: "text", text: " and " },
            { type: "cardLink", attrs: { cardId: "c1", title: "Target Card" } },
            { type: "text", text: " " },
            { type: "tag", attrs: { name: "note" } },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "taskItem",
              attrs: { bid: "t1", checked: true },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Done item" }] }],
            },
            {
              type: "taskItem",
              attrs: { bid: "t2", checked: false },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Open item" }] }],
            },
          ],
        },
        { type: "image", attrs: { asset: "abc", src: "folio-asset://abc", alt: "pic" } },
        { type: "file", attrs: { asset: "def", name: "spec.pdf", size: 42 } },
      ],
    });
    await settle();

    const facts = bodyFacts(doc);
    // "Hello 世界" (3) + "See Target Card and Target Card #note" (7) + "Done item" (2) + "Open item" (2) = 14
    expect(facts.words).toBe(14);
    expect(editorWords(editor)).toBe(facts.words);
    expect(facts.chars).toBe("Hello世界SeeTargetCardandTargetCard#noteDoneitemOpenitem".length);
    expect(facts.headings).toEqual([{ bid: "h1", level: 1, text: "Hello 世界" }]);
    expect(facts.tasksDone).toBe(1);
    expect(facts.tasksTotal).toBe(2);
    expect(facts.links).toBe(1);
    expect(facts.files).toBe(2);
    expect(facts.tags).toEqual(["note"]);
  });

  it("matches editorWords with bodyFacts on code blocks, tables, inline math, and block refs", async () => {
    const doc = device(14n);
    initCard(doc, "note", "Rich", 1_000);
    const { editor } = await bind(doc);
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "codeBlock", attrs: { language: "ts", bid: "cb1" }, content: [{ type: "text", text: "const x = 1;" }] },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "Col A" }] }] },
                { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "列B" }] }] },
              ],
            },
          ],
        },
        {
          type: "paragraph",
          attrs: { bid: "p2" },
          content: [
            { type: "inlineMath", attrs: { latex: "a+b" } },
            { type: "text", text: " " },
            { type: "blockRef", attrs: { bid: "other" } },
          ],
        },
      ],
    });
    await settle();

    const facts = bodyFacts(doc);
    // "const x = 1;" (3: const, x, 1) + "Col A" (2) + "列B" (2: 列, B) + "a+b" (2: a, b) = 9
    expect(facts.words).toBe(9);
    expect(editorWords(editor)).toBe(facts.words);
  });

  it("computes selection stats for text selections and returns null when empty", async () => {
    const doc = device(12n);
    initCard(doc, "note", "Title", 1_000);
    const { editor } = await bind(doc);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { bid: "p1" },
          content: [
            { type: "text", text: "Alpha " },
            { type: "cardLink", attrs: { cardId: "c2", title: "Beta 测试" } },
            { type: "text", text: "   " },
          ],
        },
      ],
    });
    await settle();

    expect(selectionStats(editor.state)).toBeNull();

    // Select "Alpha Beta 测试"
    editor.commands.setTextSelection({ from: 1, to: 9 });
    expect(selectionStats(editor.state)).toEqual({ words: 4, chars: "AlphaBeta测试".length });

    // Whitespace-only selection yields null
    const end = editor.state.doc.content.size - 1;
    editor.commands.setTextSelection({ from: end - 3, to: end });
    expect(selectionStats(editor.state)).toBeNull();
  });

  it("computes outline block selection stats without double-counting nested items", async () => {
    const doc = device(13n);
    initCard(doc, "journal", "", 1_000);
    const { editor } = await bind(doc);
    editor.commands.setContent(
      "<ul><li><p>Parent line</p><ul><li><p>Child 中文</p></li></ul></li><li><p>Sibling</p></li></ul>",
    );
    await settle();

    cursorAfter(editor, "Parent");
    press(editor, "Escape");
    press(editor, "Shift-ArrowDown");
    // Parent item selected (contains Child 中文) + Sibling not yet selected -> wait: Shift-ArrowDown selects visible item Child too;
    // topLevel() keeps only Parent so Child is counted once.
    expect(selectionStats(editor.state)).toEqual({ words: 5, chars: "ParentlineChild中文".length });
  });
});
