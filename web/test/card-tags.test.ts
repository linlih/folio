import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { startDocs } from "../src/app";
import { TagRow } from "../src/card/TagRow";
import {
  addCardTag,
  addCardTopic,
  bodyFacts,
  bodyLines,
  initCard,
  readCardTags,
  removeCardTag,
} from "../src/docs/card";
import { addField } from "../src/docs/database";
import { newTopic, setCardsTag, setCardsTopic, useTopics, workspaceDoc } from "../src/docs/topics";
import { readTopics } from "../src/docs/workspace";
import { CardLibrary } from "../src/library/CardLibrary";
import { backend } from "../src/platform";
import { useShell } from "../src/shell/tabs";
import { newDatabaseCard } from "../src/tags/database";
import { renameTag } from "../src/tags/rename";
import { TagView } from "../src/tags/TagView";
import { bind, device, settle } from "./helpers";

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 20));

describe("card-level tags and Topic × Tag cross-filtering", () => {
  const roots: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (roots.length) {
      const fn = roots.pop()!;
      await fn();
    }
    useShell.getState().setLibraryTopic(null, false);
  });

  const mount = async (el: React.ReactElement) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    });
    await act(async () => {
      root.render(el);
      await flushMicrotasks();
    });
    return host;
  };

  it("merges concurrent card tags across devices and unifies with body #tags", async () => {
    const a = device(1n);
    initCard(a, "note", "字节跳动的故事", 1);
    const b = device(2n);
    b.import(a.export({ mode: "snapshot" }));

    addCardTag(a, "互联网故事");
    addCardTag(a, "#互联网故事"); // ignored duplicate by key
    addCardTag(b, "商业史");
    a.import(b.export({ mode: "update" }));
    b.import(a.export({ mode: "update" }));

    expect(readCardTags(a).sort()).toEqual(["商业史", "互联网故事"].sort());
    expect(readCardTags(b)).toEqual(readCardTags(a));

    const { editor } = await bind(a);
    editor.commands.setContent('<p>正文里也有 <span data-tag="商业史">#商业史</span> 和 <span data-tag="AI">#AI</span></p>');
    await settle();
    expect(bodyFacts(a).tags.sort()).toEqual(["AI", "商业史", "互联网故事"].sort());
    editor.destroy();

    removeCardTag(a, "商业史");
    expect(readCardTags(a)).toEqual(["互联网故事"]);
  });

  it("renames card-level tags alongside body tags and keeps newDatabaseCard bodies clean", async () => {
    const hub = await startDocs();
    const id = await newDatabaseCard("互联网故事", "张一鸣传");
    const h = await hub.open(id);
    expect(readCardTags(h.doc)).toEqual(["互联网故事"]);
    expect(bodyLines(h.doc)).toEqual([]);
    expect(await backend.cardTagPairs()).toContainEqual([id, "互联网故事"]);

    await renameTag("互联网故事", "科技史");
    expect(readCardTags(h.doc)).toEqual(["科技史"]);
    expect(await backend.cardTagPairs()).toContainEqual([id, "科技史"]);
  });

  it("TagRow displays and removes card tags and adds tags via TagPicker", async () => {
    const hub = await startDocs();
    await newDatabaseCard("财经", "Seed Tag Card");
    const id = await backend.createCard("测试卡片");
    const handle = await hub.open(id);
    addCardTag(handle.doc, "互联网故事");
    await handle.persistence.flush();

    const host = await mount(createElement(TagRow, { handle }));
    expect(host.textContent).toContain("互联网故事");

    const trigger = host.querySelector<HTMLButtonElement>("button.tag-add")!;
    await act(async () => {
      trigger.click();
      await flushMicrotasks();
    });
    const item = [...document.querySelectorAll<HTMLButtonElement>(".topic-picker .popup-item")].find((b) =>
      b.textContent?.includes("财经"),
    );
    expect(item).toBeDefined();
    await act(async () => {
      item!.click();
      await flushMicrotasks();
    });
    expect(readCardTags(handle.doc).sort()).toEqual(["互联网故事", "财经"].sort());

    const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label*="互联网故事"]')!;
    await act(async () => {
      removeBtn.click();
      await flushMicrotasks();
    });
    expect(readCardTags(handle.doc)).toEqual(["财经"]);
  });

  it("CardLibrary cross-filters cards inside a Topic by co-occurring tags and TagView filters by Topic", async () => {
    const hub = await startDocs();
    const ws = await workspaceDoc();
    const social = await newTopic("社科");
    const sub = await newTopic("企业史", social);
    addField(ws.doc, "互联网故事", "年代", "text", 3);
    await ws.persistence.flush();
    useTopics.setState({ topics: readTopics(ws.doc) });

    const c1 = await backend.createCard("字节跳动的故事");
    const c2 = await backend.createCard("美团兴衰录");
    const c3 = await backend.createCard("经济学原理");
    await setCardsTopic([c1, c3], social, true);
    await setCardsTopic([c2], sub, true);
    await setCardsTag([c1, c2], "互联网故事", true);
    await setCardsTag([c1], "出海", true);
    await setCardsTag([c3], "理论", true);
    // Keep handle references clean.
    await (await hub.open(c1)).persistence.flush();

    useShell.getState().setLibraryTopic(social, false);
    const libHost = await mount(createElement(CardLibrary, { active: true }));
    expect(libHost.textContent).toContain("字节跳动的故事");
    expect(libHost.textContent).toContain("经济学原理");

    // Click #互联网故事 in the topic's tag bar -> filters to matching cards.
    const tagChip = [...libHost.querySelectorAll<HTMLButtonElement>(".library-tag-chip")].find((b) =>
      b.textContent?.includes("互联网故事"),
    )!;
    expect(tagChip).toBeDefined();
    await act(async () => {
      tagChip.click();
      await flushMicrotasks();
    });
    expect(libHost.textContent).toContain("字节跳动的故事");
    expect(libHost.textContent).not.toContain("经济学原理");

    // Also add card in sub-topic when TagView filters by parent topic `社科`.
    const tagHost = await mount(createElement(TagView, { name: "互联网故事", active: true }));
    expect(tagHost.textContent).toContain("字节跳动的故事");
    expect(tagHost.textContent).toContain("美团兴衰录");

    // Create a card tagged #互联网故事 outside `社科` and filter TagView by `社科`.
    await act(async () => {
      const outside = await backend.createCard("硅谷往事");
      const hOut = await hub.open(outside);
      addCardTag(hOut.doc, "互联网故事");
      addCardTopic(hOut.doc, "non-existent-topic");
      await hOut.persistence.flush();
      await flushMicrotasks();
    });

    const topicSelect = tagHost.querySelector<HTMLSelectElement>(".db-topic-filter select")!;
    expect(topicSelect).toBeDefined();
    await act(async () => {
      topicSelect.value = social;
      topicSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await flushMicrotasks();
    });
    expect(tagHost.textContent).toContain("字节跳动的故事");
    expect(tagHost.textContent).toContain("美团兴衰录");
    expect(tagHost.textContent).not.toContain("硅谷往事");
  });
});
