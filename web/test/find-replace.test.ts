import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { docs, startDocs } from "../src/app";
import { CardMenu, CardView } from "../src/card/CardView";
import { initCard } from "../src/docs/card";
import { FindReplaceBar } from "../src/card/FindReplaceBar";
import { matchCardFindShortcut, openCardFind } from "../src/card/find";
import { backend } from "../src/platform";
import { useShell } from "../src/shell/tabs";
import {
  clearFindSearch,
  findMatches,
  getFindState,
  replaceAllMatches,
  replaceCurrentMatch,
  selectedFindSeed,
  setFindSearch,
  stepFindMatch,
} from "../src/editor/findReplace";
import { initI18n } from "../src/i18n";
import { isMac } from "../src/shell/shortcuts";
import { redo as loroRedo, undo as loroUndo } from "../src/vendor/loro-prosemirror";
import { bids, bind, cursorBefore, device, settle, sync } from "./helpers";

function setInputValue(el: HTMLInputElement, val: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, val);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("in-card find and replace", () => {
  beforeEach(async () => {
    await initI18n("en");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("matches literal text across case sensitivity, blocks, code blocks, and regex metacharacters", async () => {
    const doc = device(1n);
    initCard(doc, "note", "Find", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Folio folio (C++) [v1] $10" }] },
        {
          type: "callout",
          attrs: { tone: "tip" },
          content: [{ type: "paragraph", content: [{ type: "text", text: "Note for FOLIO users" }] }],
        },
        { type: "codeBlock", attrs: { language: "ts" }, content: [{ type: "text", text: 'const app = "folio";' }] },
      ],
    });
    await settle();

    // Case-insensitive by default.
    expect(findMatches(editor.state.doc, "folio", false)).toHaveLength(4);
    // Case-sensitive narrows accurately.
    expect(findMatches(editor.state.doc, "Folio", true)).toHaveLength(1);
    // Literal regex metacharacters never act as regex operators.
    expect(findMatches(editor.state.doc, "(C++) [v1] $10", false)).toHaveLength(1);
    expect(findMatches(editor.state.doc, "C++", false)).toHaveLength(1);
  });

  it("never matches across inline atoms (card links / tags) and preserves marks on replace", async () => {
    const doc = device(2n);
    initCard(doc, "note", "Atoms", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "foo" },
            { type: "cardLink", attrs: { cardId: "c-2", title: "Link" } },
            { type: "text", text: "bar " },
            { type: "text", text: "target", marks: [{ type: "bold" }] },
            { type: "text", text: " and " },
            { type: "tag", attrs: { name: "tag" } },
            { type: "text", text: " target" },
          ],
        },
      ],
    });
    await settle();

    // "foobar" must NOT match across the cardLink atom.
    expect(findMatches(editor.state.doc, "foobar", false)).toHaveLength(0);

    setFindSearch(editor.view, "target", true);
    expect(getFindState(editor.state).matches).toHaveLength(2);
    expect(replaceCurrentMatch(editor.view, "updated")).toBe(true);
    await settle();

    const html = editor.getHTML();
    expect(html).toContain("<strong>updated</strong>");
    expect(html).toContain('data-card-id="c-2"');
    expect(html).toContain('data-tag="tag"');

    // Empty replacement deletes cleanly without leaving an error or empty text node.
    expect(replaceCurrentMatch(editor.view, "")).toBe(true);
    await settle();
    expect(findMatches(editor.state.doc, "target", true)).toHaveLength(0);
  });

  it("unfolds collapsed outline items when stepping to hidden matches", async () => {
    const doc = device(3n);
    initCard(doc, "note", "Outline", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              attrs: { collapsed: true },
              content: [
                { type: "paragraph", content: [{ type: "text", text: "Parent" }] },
                {
                  type: "bulletList",
                  content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Hidden needle" }] }] }],
                },
              ],
            },
          ],
        },
      ],
    });
    await settle();

    const st = setFindSearch(editor.view, "needle", false);
    expect(st.matches).toHaveLength(1);
    expect(st.active).toBe(0);
    // The collapsed parent listItem was expanded so the match is visible.
    const parentList = editor.state.doc.firstChild!;
    const parentItem = parentList.firstChild!;
    expect(parentItem.attrs.collapsed).toBe(false);
  });

  it("avoids self-match loops on Replace, performs atomic Replace All with Loro sync and single undo", async () => {
    const a = device(4n);
    const b = device(5n);
    initCard(a, "note", "Sync", 1);
    const { editor } = await bind(a);
    editor.commands.setContent({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "foo one and foo two" }] },
        { type: "paragraph", content: [{ type: "text", text: "third foo" }] },
      ],
    });
    await settle();
    const beforeBids = bids(editor);
    expect(beforeBids).toHaveLength(2);

    // Selecting "foo" and replacing with "foobar" advances past "foobar" to match 2 ("foo two").
    setFindSearch(editor.view, "foo", false);
    expect(getFindState(editor.state).matches).toHaveLength(3);
    expect(replaceCurrentMatch(editor.view, "foobar")).toBe(true);
    const afterStep = getFindState(editor.state);
    expect(afterStep.active).toBe(1);
    expect(editor.state.doc.textBetween(afterStep.matches[1].from, afterStep.matches[1].to)).toBe("foo");

    // Undo that single replace, then test Replace All atomically + Loro sync.
    expect(loroUndo(editor.view.state, editor.view.dispatch, editor.view)).toBe(true);
    await settle();
    setFindSearch(editor.view, "foo", false);
    expect(replaceAllMatches(editor.view, "baz")).toBe(3);
    await settle();

    expect(editor.getText()).toContain("baz one and baz two");
    expect(editor.getText()).toContain("third baz");
    expect(bids(editor)).toEqual(beforeBids);

    sync(a, b);
    const { editor: editorB } = await bind(b);
    expect(editorB.getText()).toContain("baz one and baz two");
    expect(editorB.getText()).toContain("third baz");

    // Single Loro undo reverts all 3 replacements together.
    expect(loroUndo(editor.view.state, editor.view.dispatch, editor.view)).toBe(true);
    await settle();
    expect(editor.getText()).toContain("foo one and foo two");
    expect(editor.getText()).toContain("third foo");

    expect(loroRedo(editor.view.state, editor.view.dispatch, editor.view)).toBe(true);
    await settle();
    expect(editor.getText()).toContain("baz one and baz two");
  });

  it("extracts single-line editor selection for Cmd+F and steps forward/backward", async () => {
    const doc = device(6n);
    initCard(doc, "note", "Seed", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent("<p>alpha beta</p><p>beta gamma</p>");
    await settle();

    cursorBefore(editor, "beta");
    const from = editor.state.selection.from;
    editor.commands.setTextSelection({ from, to: from + 4 });
    expect(selectedFindSeed(editor)).toBe("beta");

    setFindSearch(editor.view, "beta", false);
    expect(getFindState(editor.state).active).toBe(0);
    expect(stepFindMatch(editor.view, 1)).toBe(1);
    expect(stepFindMatch(editor.view, 1)).toBe(0);
    expect(stepFindMatch(editor.view, -1)).toBe(1);
    clearFindSearch(editor.view);
    expect(getFindState(editor.state).matches).toHaveLength(0);
  });

  it("renders FindReplaceBar UI, ignores composing Enter, and wires shortcuts", async () => {
    const doc = device(7n);
    initCard(doc, "note", "Bar", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent("<p>Apple pie and apple tart</p>");
    await settle();

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    let open = true;
    let replaceOpen = false;
    const renderBar = async () => {
      await act(async () => {
        root.render(
          createElement(FindReplaceBar, {
            editor,
            open,
            replaceOpen,
            seedQuery: { text: "", seq: 1 },
            onToggleReplace: (v) => {
              replaceOpen = v;
              void renderBar();
            },
            onClose: () => {
              open = false;
              replaceOpen = false;
              void renderBar();
            },
          }),
        );
      });
    };
    await renderBar();

    const findInput = host.querySelector<HTMLInputElement>('.find-input-wrap input[type="text"]')!;
    await act(async () => {
      setInputValue(findInput, "apple");
    });
    expect(host.querySelector(".find-count")?.textContent).toBe("1 / 2");
    expect(editor.view.dom.querySelectorAll(".folio-find-match")).toHaveLength(2);
    expect(editor.view.dom.querySelectorAll(".folio-find-match.active")).toHaveLength(1);

    // IME composing Enter must not jump to the next match.
    await act(async () => {
      const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      Object.defineProperty(ev, "isComposing", { value: true });
      findInput.dispatchEvent(ev);
    });
    expect(host.querySelector(".find-count")?.textContent).toBe("1 / 2");

    // Normal Enter jumps to match 2.
    await act(async () => {
      findInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(host.querySelector(".find-count")?.textContent).toBe("2 / 2");

    // Toggle case sensitivity -> narrows to "apple" (1 / 1).
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".find-case")!.click();
    });
    expect(host.querySelector(".find-count")?.textContent).toBe("1 / 1");

    // Expand replace row and replace all.
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".find-toggle-replace")!.click();
    });
    const replaceInput = host.querySelector<HTMLInputElement>(".find-replace-input")!;
    await act(async () => {
      setInputValue(replaceInput, "peach");
    });
    await act(async () => {
      const buttons = [...host.querySelectorAll<HTMLButtonElement>(".find-act-btn")];
      buttons[1]!.click();
    });
    expect(editor.getText()).toContain("Apple pie and peach tart");
    expect(host.querySelector(".find-count")?.textContent).toBe("No results");

    // Escape closes bar and clears decorations.
    await act(async () => {
      findInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(open).toBe(false);
    expect(editor.view.dom.querySelectorAll(".folio-find-match")).toHaveLength(0);

    await act(async () => root.unmount());

    // Verify shortcut recognition for Mod+F and Replace (Alt+Mod+F / non-Mac Ctrl+H).
    expect(matchCardFindShortcut(new KeyboardEvent("keydown", { key: "f", code: "KeyF", metaKey: isMac, ctrlKey: !isMac }))).toBe("find");
    expect(matchCardFindShortcut(new KeyboardEvent("keydown", { key: "ƒ", code: "KeyF", altKey: true, metaKey: isMac, ctrlKey: !isMac }))).toBe("replace");
    if (!isMac) {
      expect(matchCardFindShortcut(new KeyboardEvent("keydown", { key: "h", code: "KeyH", ctrlKey: true }))).toBe("replace");
    }
  });

  it("opens in-card Find & Replace via CardMenu, openCardFind, and Mod+F inside CardView", async () => {
    await startDocs();
    const id = await backend.createCard("Find in Card");
    const h = await docs().open(id);
    const pane = useShell.getState().focused;
    useShell.getState().open({ kind: "card", cardId: id }, "Find in Card");

    const host = document.createElement("div");
    host.className = "pane";
    document.body.appendChild(host);
    const root = createRoot(host);
    let menuClicked = false;

    await act(async () => {
      root.render(createElement(CardMenu, { cardId: id, title: "Find in Card", facts: null, onFind: () => (menuClicked = true) }));
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>("button.card-menu")!.click();
    });
    const menuItem = [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find((el) => el.textContent === "Find & replace");
    expect(menuItem).toBeDefined();
    await act(async () => {
      menuItem!.click();
    });
    expect(menuClicked).toBe(true);

    // Stub ResizeObserver for CardToc if needed in jsdom.
    const prevRO = globalThis.ResizeObserver;
    if (!prevRO) {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }

    await act(async () => {
      root.render(createElement(CardView, { cardId: id, pane, active: true }));
    });
    await vi.waitFor(() => expect(host.querySelector(".ProseMirror")).not.toBeNull());
    expect(host.querySelector(".find-bar")).toBeNull();

    // Mod+F opens find bar without expanding replace row.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", code: "KeyF", metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true }));
    });
    expect(host.querySelector(".find-bar")).not.toBeNull();
    expect(host.querySelector(".find-replace-input")).toBeNull();

    // openCardFind(..., true) opens replace row too.
    await act(async () => {
      openCardFind(pane, id, true);
    });
    expect(host.querySelector(".find-replace-input")).not.toBeNull();

    await act(async () => root.unmount());
    await docs().release(h.id);
    if (!prevRO) delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  });
});
