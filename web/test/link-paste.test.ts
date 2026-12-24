import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initCard } from "../src/docs/card";
import {
  clearLinkTitleCache,
  hasTitledHtmlLink,
  parsePastedUrl,
  setLinkPasteEnabled,
} from "../src/editor/linkPaste";
import { backend } from "../src/platform";
import { bind, device, press, settle } from "./helpers";

function pasteEvent(plain: string, html = ""): ClipboardEvent {
  return {
    clipboardData: {
      getData: (type: string) => (type === "text/plain" ? plain : type === "text/html" ? html : ""),
      files: [],
    },
    preventDefault() {},
  } as unknown as ClipboardEvent;
}

function dispatchPaste(view: import("@tiptap/pm/view").EditorView, plain: string, html = ""): boolean {
  const ev = pasteEvent(plain, html);
  let handled = false;
  view.someProp("handlePaste", (fn) => {
    handled = Boolean(fn(view, ev, view.state.doc.slice(0, 0)));
    return handled;
  });
  return handled;
}

function collectLinks(doc: import("@tiptap/pm/model").Node): { text: string; href: string }[] {
  const out: { text: string; href: string }[] = [];
  doc.descendants((n) => {
    if (!n.isText) return;
    const mark = n.marks.find((m) => m.type.name === "link");
    if (mark) out.push({ text: n.text ?? "", href: mark.attrs.href as string });
  });
  return out;
}

describe("link title paste", () => {
  beforeEach(() => {
    clearLinkTitleCache();
    setLinkPasteEnabled(true);
  });

  afterEach(() => {
    clearLinkTitleCache();
    setLinkPasteEnabled(true);
  });

  it("parses standalone http(s) URLs and detects titled HTML anchors", () => {
    expect(parsePastedUrl("  https://example.com/a?b=1  ")).toBe("https://example.com/a?b=1");
    expect(parsePastedUrl("hello https://example.com")).toBeNull();
    expect(parsePastedUrl("ftp://example.com/file")).toBeNull();

    expect(hasTitledHtmlLink('<a href="https://example.com/a">Great Read</a>', "https://example.com/a")).toBe(true);
    expect(hasTitledHtmlLink('<a href="https://example.com/a">https://example.com/a</a>', "https://example.com/a")).toBe(false);
  });

  it("inserts the URL immediately, lets typing continue, then replaces with the fetched title", async () => {
    let resolveClip!: (v: { url: string; title: string; site: string; excerpt: string; author: string; fetched: boolean }) => void;
    vi.spyOn(backend, "clipPreview").mockImplementation(
      () =>
        new Promise((res) => {
          resolveClip = res;
        }),
    );

    const doc = device(1n);
    initCard(doc, "note", "Card", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent("<p></p>");
    editor.commands.setTextSelection(1);

    const handled = dispatchPaste(editor.view, "https://example.com/post");
    expect(handled).toBe(true);
    // Immediately shows clickable URL while fetching.
    expect(collectLinks(editor.state.doc)).toEqual([{ text: "https://example.com/post", href: "https://example.com/post" }]);
    expect(editor.view.dom.querySelector(".link-fetching")).not.toBeNull();

    // User immediately types after the pasted URL before fetch completes (should not inherit link mark).
    editor.commands.insertContent(" read later");
    expect(editor.getText()).toBe("https://example.com/post read later");

    resolveClip({ url: "https://example.com/post", title: "Async Title", site: "Example", excerpt: "", author: "", fetched: true });
    await settle();

    expect(collectLinks(editor.state.doc)).toEqual([{ text: "Async Title", href: "https://example.com/post" }]);
    expect(editor.getText()).toBe("Async Title read later");
    expect(editor.view.dom.querySelector(".link-fetching")).toBeNull();

    // Second paste of the same URL hits cache synchronously.
    editor.commands.setContent("<p></p>");
    editor.commands.setTextSelection(1);
    expect(dispatchPaste(editor.view, "https://example.com/post")).toBe(true);
    expect(collectLinks(editor.state.doc)).toEqual([{ text: "Async Title", href: "https://example.com/post" }]);
  });

  it("keeps the original URL when fetch fails or only returns the bare host", async () => {
    vi.spyOn(backend, "clipPreview").mockResolvedValue({
      url: "https://example.com/raw",
      title: "example.com",
      site: "example.com",
      excerpt: "",
      author: "",
      fetched: true,
    });

    const doc = device(2n);
    initCard(doc, "note", "Card", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent("<ul><li><p></p></li></ul>");
    editor.commands.setTextSelection(3);

    expect(dispatchPaste(editor.view, "https://example.com/raw")).toBe(true);
    await settle();

    expect(collectLinks(editor.state.doc)).toEqual([{ text: "https://example.com/raw", href: "https://example.com/raw" }]);
    expect(editor.view.dom.querySelector(".link-fetching")).toBeNull();
  });

  it("skips title upgrade when disabled, on Mod+Shift+V plain paste, or inside code blocks", async () => {
    const spy = vi.spyOn(backend, "clipPreview");
    const doc = device(3n);
    initCard(doc, "note", "Card", 1);
    const { editor } = await bind(doc);

    // Disabled via setting:
    setLinkPasteEnabled(false);
    editor.commands.setContent("<p></p>");
    editor.commands.setTextSelection(1);
    expect(dispatchPaste(editor.view, "https://example.com/off")).toBe(false);
    expect(spy).not.toHaveBeenCalled();

    // Mod+Shift+V plain paste (paragraph & outline blocks both insert plain text without fetching):
    setLinkPasteEnabled(true);
    editor.commands.setContent("<p></p>");
    editor.commands.setTextSelection(1);
    press(editor, "Mod-Shift-v");
    expect(dispatchPaste(editor.view, "https://example.com/plain", '<a href="https://example.com/plain">Plain</a>')).toBe(true);
    expect(editor.getText()).toBe("https://example.com/plain");
    expect(collectLinks(editor.state.doc)).toEqual([]);
    expect(spy).not.toHaveBeenCalled();

    editor.commands.setContent("<ul><li><p></p></li></ul>");
    editor.commands.setTextSelection(3);
    const mac = /Mac|iP(hone|[oa]d)/.test(navigator.platform);
    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "V",
        code: "KeyV",
        shiftKey: true,
        metaKey: mac,
        ctrlKey: !mac,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(dispatchPaste(editor.view, "https://example.com/outline-plain")).toBe(true);
    expect(editor.state.doc.textContent).toBe("https://example.com/outline-plain");
    expect(collectLinks(editor.state.doc)).toEqual([]);
    expect(spy).not.toHaveBeenCalled();

    // Code block:
    editor.commands.setContent("<pre><code></code></pre>");
    editor.commands.setTextSelection(1);
    expect(dispatchPaste(editor.view, "https://example.com/code")).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("upgrades URLs pasted with multi-block HTML wrappers in outlines, text/uri-list, or trailing slash anchors", async () => {
    vi.spyOn(backend, "clipPreview").mockResolvedValue({
      url: "https://example.com/wrapped",
      title: "Wrapped Title",
      site: "Example",
      excerpt: "",
      author: "",
      fetched: true,
    });
    const doc = device(4n);
    initCard(doc, "note", "Card", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent("<ul><li><p></p></li></ul>");
    await settle();
    editor.commands.setTextSelection(3);

    // Multi-block slice (as mobile browsers copy) + bare URL anchor with trailing slash.
    const { Slice, Fragment } = await import("@tiptap/pm/model");
    const p1 = editor.state.schema.nodes.paragraph.create(null, editor.state.schema.text("https://example.com/wrapped"));
    const p2 = editor.state.schema.nodes.paragraph.create();
    const multiBlockSlice = new Slice(Fragment.from([p1, p2]), 0, 0);
    const ev = pasteEvent(
      "https://example.com/wrapped",
      '<p><a href="https://example.com/wrapped/">https://example.com/wrapped/</a></p><p></p>',
    );
    let handled = false;
    editor.view.someProp("handlePaste", (fn) => {
      handled = Boolean(fn(editor.view, ev, multiBlockSlice));
      return handled;
    });
    expect(handled).toBe(true);
    await settle();
    expect(collectLinks(editor.state.doc)).toEqual([{ text: "Wrapped Title", href: "https://example.com/wrapped" }]);

    // text/uri-list fallback when text/plain is empty.
    clearLinkTitleCache();
    editor.commands.setContent("<ul><li><p></p></li></ul>");
    editor.commands.setTextSelection(3);
    const uriEv = {
      clipboardData: {
        getData: (type: string) => (type === "text/uri-list" ? "# comment\nhttps://example.com/wrapped" : ""),
        files: [],
      },
      preventDefault() {},
    } as unknown as ClipboardEvent;
    let uriHandled = false;
    editor.view.someProp("handlePaste", (fn) => {
      uriHandled = Boolean(fn(editor.view, uriEv, editor.state.doc.slice(0, 0)));
      return uriHandled;
    });
    expect(uriHandled).toBe(true);
    await settle();
    expect(collectLinks(editor.state.doc)).toEqual([{ text: "Wrapped Title", href: "https://example.com/wrapped" }]);
  });

  it("upgrades URLs inserted on mobile via beforeinput insertFromPaste or keyboard clipboard commit", async () => {
    vi.spyOn(backend, "clipPreview").mockResolvedValue({
      url: "https://example.com/mobile",
      title: "Mobile Article",
      site: "Example",
      excerpt: "",
      author: "",
      fetched: true,
    });
    const doc = device(5n);
    initCard(doc, "note", "Card", 1);
    const { editor } = await bind(doc);

    // 1. Mobile WebView beforeinput insertFromPaste with InputEvent.data (no paste event).
    editor.commands.setContent("<ul><li><p></p></li></ul>");
    editor.commands.setTextSelection(3);
    const beforeInput = new Event("beforeinput", { bubbles: true, cancelable: true }) as InputEvent;
    Object.defineProperty(beforeInput, "inputType", { value: "insertFromPaste" });
    Object.defineProperty(beforeInput, "data", { value: "https://example.com/mobile" });
    editor.view.dom.dispatchEvent(beforeInput);
    expect(beforeInput.defaultPrevented).toBe(true);
    await settle();
    expect(collectLinks(editor.state.doc)).toEqual([{ text: "Mobile Article", href: "https://example.com/mobile" }]);

    // 2. Android keyboard clipboard pill / IME commit inserting a whole URL directly in a local transaction.
    clearLinkTitleCache();
    editor.commands.setContent("<ul><li><p>看这个</p></li></ul>");
    await settle();
    editor.commands.setTextSelection(6);
    editor.view.dispatch(editor.state.tr.insertText(" https://example.com/mobile"));
    await settle();
    expect(collectLinks(editor.state.doc)).toEqual([{ text: "Mobile Article", href: "https://example.com/mobile" }]);
    expect(editor.state.doc.textContent).toBe("看这个 Mobile Article");

    // 3. Remote CRDT sync inserting a bare URL must NOT auto-fetch or rewrite on receiving device.
    const spy = vi.spyOn(backend, "clipPreview");
    spy.mockClear();
    clearLinkTitleCache();
    const remote = device(9n);
    initCard(remote, "note", "Card", 1);
    remote.import(doc.export({ mode: "snapshot" }));
    const { appendBlocks } = await import("../src/docs/card");
    appendBlocks(remote, ["https://example.com/remote"], false, null);
    doc.import(remote.export({ mode: "update" }));
    await settle();
    expect(spy).not.toHaveBeenCalled();
  });
});
