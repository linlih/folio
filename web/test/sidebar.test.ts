import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startDocs } from "../src/app";
import { addCardTag, initCard } from "../src/docs/card";
import { setPin, usePins } from "../src/card/pins";
import { newBoard, newTopic, useBoards, useTopics, workspaceDoc } from "../src/docs/topics";
import { readBoards, readTopics } from "../src/docs/workspace";
import { backend } from "../src/platform";
import { Sidebar, setSectionFolded } from "../src/shell/Sidebar";
import { useShell } from "../src/shell/tabs";

const flush = () => new Promise((r) => setTimeout(r, 25));

describe("sidebar section folding", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
    vi.restoreAllMocks();
    await backend.setLocalSetting("sidebar.foldedSections", []);
    for (const k of ["pinned", "topics", "boards", "tags", "recent"] as const) setSectionFolded(k, false);
  });

  const mountSidebar = async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    cleanups.push(async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    });
    await act(async () => {
      root.render(createElement(Sidebar));
      await flush();
    });
    return { host, root };
  };

  it("collapses and expands Pinned, Topics, Whiteboards, Tags, and Recent and persists fold state", async () => {
    const hub = await startDocs();
    const cardId = await backend.createCard("置顶卡片");
    const h = await hub.open(cardId);
    initCard(h.doc, "note", "置顶卡片", 1);
    addCardTag(h.doc, "方法论");
    await h.persistence.flush();
    await setPin(cardId, true);

    const recentId = await backend.createCard("最近笔记");
    useShell.setState((s) => ({ ...s, recent: [{ cardId: recentId, title: "最近笔记" }] }));

    await newTopic("社科");
    await newBoard("灵感白板");
    const ws = await workspaceDoc();
    useTopics.setState({ topics: readTopics(ws.doc) });
    useBoards.setState({ boards: readBoards(ws.doc) });
    usePins.setState({ cards: [{ id: cardId, title: "置顶卡片", kind: "note", preview: "", createdAt: 1, updatedAt: 1, fromInbox: null }], queries: {} });

    const { host } = await mountSidebar();

    expect(host.textContent).toContain("置顶卡片");
    expect(host.textContent).toContain("社科");
    expect(host.textContent).toContain("灵感白板");
    expect(host.textContent).toContain("方法论");
    expect(host.textContent).toContain("最近笔记");

    const toggle = (name: string) =>
      [...host.querySelectorAll<HTMLButtonElement>(".nav-section-toggle")].find((b) =>
        b.getAttribute("aria-label")?.includes(name),
      )!;

    // Fold Tags, Topics, Whiteboards, Pinned, Recent.
    for (const [label, itemText] of [
      ["Tags", "方法论"],
      ["Topics", "社科"],
      ["Whiteboards", "灵感白板"],
      ["Pinned", "置顶卡片"],
      ["Recent", "最近笔记"],
    ] as const) {
      const btn = toggle(label);
      expect(btn.getAttribute("aria-expanded")).toBe("true");
      await act(async () => {
        btn.click();
        await flush();
      });
      expect(btn.getAttribute("aria-expanded")).toBe("false");
      expect(host.textContent).not.toContain(itemText);
      expect(btn.querySelector(".nav-section-count")?.textContent).toBe("1");
    }

    const saved = await backend.getLocalSetting<string[]>("sidebar.foldedSections");
    expect(saved).toEqual(["pinned", "topics", "boards", "tags", "recent"]);
    // Folded Topics keeps its count cleanly without showing + over it.
    expect(host.querySelector('button[aria-label="New topic"]')).toBeNull();

    // Expanding Topics reveals the + button and clicking it opens the topic input.
    await act(async () => {
      toggle("Topics").click();
      await flush();
    });
    expect(toggle("Topics").getAttribute("aria-expanded")).toBe("true");
    const newTopicBtn = host.querySelector<HTMLButtonElement>('button[aria-label="New topic"]')!;
    expect(newTopicBtn).not.toBeNull();
    await act(async () => {
      newTopicBtn.click();
      await flush();
    });
    expect(host.querySelector(".nav-new-topic")).not.toBeNull();

    // Re-mounting restores persisted folded sections.
    const { host: remounted } = await mountSidebar();
    const remountedTags = [...remounted.querySelectorAll<HTMLButtonElement>(".nav-section-toggle")].find((b) =>
      b.getAttribute("aria-label")?.includes("Tags"),
    )!;
    expect(remountedTags.getAttribute("aria-expanded")).toBe("false");
    expect(remounted.textContent).not.toContain("方法论");
  });
});
