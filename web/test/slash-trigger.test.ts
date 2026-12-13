// When "/" opens the command menu (design/outliner.md "斜杠命令").
import type { Editor } from "@tiptap/core";
import { LoroDoc } from "loro-crdt";
import { describe, expect, it } from "vitest";
import { addCardTopic, initCard } from "../src/docs/card";
import { cardChoices } from "../src/editor/outliner/suggest";
import { memoryBackend } from "../src/platform/memory";
import { bind, device, settle, typeText } from "./helpers";

/** Whether the slash menu is open in `e`. */
const slashOpen = (e: Editor) => {
  const plugin = e.state.plugins.find((p) => (p as unknown as { key: string }).key.startsWith("slashMenu$"))!;
  return Boolean((plugin.getState(e.state) as { active: boolean }).active);
};

async function typed(text: string) {
  const doc = device(1n);
  initCard(doc, "journal", "", 1);
  const { editor } = await bind(doc);
  editor.commands.setContent("<ul><li><p></p></li></ul>");
  editor.commands.focus("end");
  typeText(editor, text);
  await settle();
  return editor;
}

describe("the slash menu", () => {
  it.each(["/", "记下 /", "记下/", "今天。/", "メモ/", "메모/", "（备注）/"])("opens after %j", async (text) => {
    expect(slashOpen(await typed(text))).toBe(true);
  });

  it.each(["a/", "and/or", "1/2", "http://", "a.b/"])("stays shut in %j", async (text) => {
    expect(slashOpen(await typed(text))).toBe(false);
  });
});

describe("[[ card link suggestions", () => {
  it("excludes unsorted and archived inbox items while keeping library and topic-filed cards", async () => {
    const b = memoryBackend();
    const noteId = await b.createCard("读书笔记");
    const clippedId = await b.clipCreate("读书摘录", { url: "https://example.com/clip", site: "", author: "", excerpt: "" }, "");
    const archivedId = await b.clipCreate("读书已整理", { url: "https://example.com/arch", site: "", author: "", excerpt: "" }, "");
    await b.setInboxPlace(archivedId, "archived");
    const topicClipId = await b.clipCreate("读书专题卡", { url: "https://example.com/topic", site: "", author: "", excerpt: "" }, "");
    const snap = await b.docSnapshot(topicClipId);
    const doc = new LoroDoc();
    doc.setPeerId(9n);
    doc.import(snap!);
    addCardTopic(doc, "topic-read");
    doc.commit();
    await b.applyUpdate(topicClipId, "card", doc.export({ mode: "update" }));

    const labels = async (q: string) => (await cardChoices(q, b)).map((c) => c.id);
    const byText = await labels("读书");
    expect(byText).toContain(noteId);
    expect(byText).toContain(topicClipId);
    expect(byText).not.toContain(clippedId);
    expect(byText).not.toContain(archivedId);

    // Pinyin lookup finds library card without pulling in inbox items.
    const byPinyin = await labels("dushubj");
    expect(byPinyin).toContain(noteId);
    expect(byPinyin).not.toContain(clippedId);

    // Exact title of an unsorted inbox item does not block creating a new library card.
    const sameAsClip = await labels("读书摘录");
    expect(sameAsClip).toContain("new");
    expect(sameAsClip).not.toContain(clippedId);
  });
});
