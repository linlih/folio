import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { CardMenu } from "../src/card/CardView";
import { startDocs } from "../src/app";
import * as actions from "../src/card/actions";
import { bodyLines, hasContent, initCard, readMeta, setTitle } from "../src/docs/card";
import { backend } from "../src/platform";
import { useShell } from "../src/shell/tabs";
import { bind, device, settle } from "./helpers";

describe("card layout", () => {
  it("reads outlines the way the Rust indexer does", async () => {
    const doc = device(1n);
    initCard(doc, "journal", "", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent("<ul><li><p>parent</p><ul><li><p>child</p></li></ul></li><li><p>sibling</p></li></ul>");
    await settle();
    // Same expectation as folio-core's outline_text_keeps_nesting.
    expect(bodyLines(doc)).toEqual(["parent", "\tchild", "sibling"]);
  });

  it("an empty outline is not content; text is", async () => {
    const doc = device(1n);
    initCard(doc, "journal", "", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent("<ul><li><p></p></li></ul>");
    await settle();
    expect(hasContent(doc)).toBe(false);
    editor.commands.insertContent("x");
    await settle();
    expect(hasContent(doc)).toBe(true);
  });

  it("journals default to outline mode; titles are metadata", () => {
    const doc = device(1n);
    initCard(doc, "journal", "", 1);
    setTitle(doc, "标题");
    const m = readMeta(doc);
    expect([m.kind, m.editorMode, m.title, m.source]).toEqual(["journal", "outline", "标题", "human"]);
  });

  it("offers Move to trash in the card menu only when not trashed", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const spy = vi.spyOn(actions, "moveToTrash").mockResolvedValue();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(createElement(CardMenu, { cardId: "c1", title: "Alpha", facts: null }));
    });
    const trigger = host.querySelector<HTMLButtonElement>("button.card-menu")!;
    await act(async () => {
      trigger.click();
    });
    const trashItem = [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find((el) => el.textContent === "Move to trash");
    expect(trashItem).toBeDefined();
    await act(async () => {
      trashItem!.click();
    });
    expect(spy).toHaveBeenCalledWith("c1", "Alpha");

    await act(async () => {
      root.render(createElement(CardMenu, { cardId: "c1", title: "Alpha", trashed: true, facts: null }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>("button.card-menu")!.click();
    });
    expect([...document.querySelectorAll<HTMLElement>("[role='menuitem']")].some((el) => el.textContent === "Move to trash")).toBe(false);

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("mentions remaining references in the trash notice when moving a referenced card", async () => {
    await startDocs();
    const id = await backend.createCard("Target");
    vi.spyOn(backend, "backlinks").mockResolvedValue([
      { cardId: "c2", cardTitle: "Other", cardKind: "card", bid: "b1", text: "link", via: "link" },
      { cardId: "c3", cardTitle: "Third", cardKind: "card", bid: "b2", text: "ref", via: "ref" },
    ]);
    await actions.moveToTrash(id, "Target");
    expect(useShell.getState().notice).toBe("Moved “Target” to the trash (2 places still reference it)");
  });
});
