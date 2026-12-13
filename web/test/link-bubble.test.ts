import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initCard } from "../src/docs/card";
import { findLinkAt, LinkBubble, normalizeLinkHref } from "../src/editor/LinkBubble";
import { backend } from "../src/platform";
import { bind, device, settle } from "./helpers";

describe("link bubble & href helpers", () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  it("normalizes safe web URLs and rejects unsafe schemes", () => {
    expect(normalizeLinkHref("https://example.com/path")).toBe("https://example.com/path");
    expect(normalizeLinkHref("github.com/loro-dev/loro")).toBe("https://github.com/loro-dev/loro");
    expect(normalizeLinkHref("mailto:hi@example.com")).toBe("mailto:hi@example.com");
    expect(normalizeLinkHref("javascript:alert(1)")).toBeNull();
    expect(normalizeLinkHref("   ")).toBeNull();
  });

  it("finds contiguous link range inside editor and ignores exited cursor at boundary", async () => {
    const doc = device(1n);
    initCard(doc, "note", "Card", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent('<p>See <a href="https://example.com">Example</a> now</p>');
    await settle();

    // Inside "Example" (starts after "<p>See " -> pos 5..12)
    expect(findLinkAt(editor.state, 7)).toEqual({
      from: 5,
      to: 12,
      text: "Example",
      href: "https://example.com",
    });

    // At end boundary with storedMarks = [] (e.g. right after pasting) -> null unless allowEnd = true
    editor.view.dispatch(editor.state.tr.setStoredMarks([]));
    expect(findLinkAt(editor.state, 12, false)).toBeNull();
    expect(findLinkAt(editor.state, 12, true)).toEqual({
      from: 5,
      to: 12,
      text: "Example",
      href: "https://example.com",
    });
  });

  it("opens, edits label/url, and removes links via LinkBubble", async () => {
    const openSpy = vi.spyOn(backend, "openLink").mockResolvedValue();
    const doc = device(2n);
    initCard(doc, "note", "Card", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent('<p><a href="https://example.com/post">Old Title</a></p>');
    await settle();

    const host = document.createElement("div");
    document.body.append(editor.view.dom, host);
    const root = createRoot(host);
    await act(async () => {
      root.render(createElement(LinkBubble, { editor }));
    });

    // Simulate clicking the anchor inside the editor.
    const anchor = editor.view.dom.querySelector<HTMLAnchorElement>("a[href]")!;
    await act(async () => {
      editor.commands.setTextSelection(4);
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await settle();
    });

    const openBtn = document.querySelector<HTMLButtonElement>(".link-bubble-open");
    expect(openBtn).not.toBeNull();
    await act(async () => {
      openBtn!.click();
    });
    expect(openSpy).toHaveBeenCalledWith("https://example.com/post");

    // Edit title and href
    const editBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Edit link"]')!;
    await act(async () => {
      editBtn.click();
    });
    const textInput = document.querySelector<HTMLInputElement>('.link-bubble-form input[type="text"]')!;
    const urlInput = document.querySelector<HTMLInputElement>('.link-bubble-form input[type="url"]')!;
    const setNative = (el: HTMLInputElement, val: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, val);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      setNative(textInput, "Updated Title");
      setNative(urlInput, "https://folio.app/docs");
    });
    await act(async () => {
      document.querySelector<HTMLFormElement>(".link-bubble-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
    });

    const updated = editor.view.dom.querySelector<HTMLAnchorElement>("a[href]");
    expect(updated?.textContent).toBe("Updated Title");
    expect(updated?.getAttribute("href")).toBe("https://folio.app/docs");

    // Reopen bubble and unlink
    await act(async () => {
      editor.commands.setTextSelection(5);
      updated!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await settle();
    });
    const unlinkBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Remove link"]')!;
    await act(async () => {
      unlinkBtn.click();
      await settle();
    });
    expect(editor.view.dom.querySelector("a[href]")).toBeNull();
    expect(editor.getText()).toBe("Updated Title");

    await act(async () => {
      root.unmount();
    });
    host.remove();
    editor.view.dom.remove();
  });
});
