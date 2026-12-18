// An image's shown width (a share of its column) and the viewer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initCard } from "../src/docs/card";
import { addFiles } from "../src/editor/assets";
import { clampScale, setScale } from "../src/editor/imageView";
import { bind, cursorAfter, device, settle, sync } from "./helpers";
import { backend } from "../src/platform";

beforeEach(() => {
  let n = 0;
  URL.createObjectURL = () => `blob:test/${++n}`;
  Object.defineProperty(HTMLImageElement.prototype, "decode", { configurable: true, value: () => Promise.resolve() });
  Object.defineProperty(HTMLImageElement.prototype, "complete", { configurable: true, get: () => true });
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(640);
  vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(480);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.querySelector(".image-viewer")?.remove();
  document.querySelector(".folio-popover")?.remove();
});

type Ed = Awaited<ReturnType<typeof bind>>["editor"];

function imagePos(editor: Ed): number {
  let pos = -1;
  editor.state.doc.descendants((n, p) => {
    if (n.type.name === "image") pos = p;
  });
  return pos;
}

const scaleOf = (editor: Ed) => editor.state.doc.nodeAt(imagePos(editor))?.attrs.scale ?? null;
const frame = (editor: Ed) => editor.view.dom.querySelector<HTMLElement>(".image-frame")!;

async function pair() {
  const docA = device(1n);
  initCard(docA, "journal", "", 1);
  const a = await bind(docA);
  a.editor.commands.setContent("<ul><li><p>first</p></li></ul>");
  await settle();
  cursorAfter(a.editor, "first");
  await addFiles(a.editor.view, [new File(["png"], "shot.png", { type: "image/png" })]);
  await settle();
  const docB = device(2n);
  const b = await bind(docB);
  sync(docA, docB);
  await settle();
  return { a, b, docA, docB };
}

describe("clampScale", () => {
  it("keeps whole percentages from 10 to 100, or none", () => {
    expect([clampScale(33.4), clampScale(3), clampScale(140), clampScale("50"), clampScale(null), clampScale("")]).toEqual([33, 10, 100, 50, null, null]);
  });
});

describe("an image's width", () => {
  it("is shown in a frame at its own size until one is chosen", async () => {
    const { a } = await pair();
    expect(scaleOf(a.editor)).toBeNull();
    expect(frame(a.editor).style.width).toBe("");
    expect(frame(a.editor).querySelector("img")?.getAttribute("width")).toBe("640");
  });

  it("chosen on one device is shown on the other", async () => {
    const { a, b, docA, docB } = await pair();
    setScale(a.editor.view, imagePos(a.editor), 40);
    await settle();
    expect(frame(a.editor).style.width).toBe("40%");
    sync(docA, docB);
    await settle();
    expect(scaleOf(b.editor)).toBe(40);
    expect(frame(b.editor).style.width).toBe("40%");
    // Back to its own size, the other way.
    setScale(b.editor.view, imagePos(b.editor), null);
    await settle();
    sync(docA, docB);
    await settle();
    expect(scaleOf(a.editor)).toBeNull();
    expect(frame(a.editor).style.width).toBe("");
  });

  it("travels with the image's HTML", async () => {
    const { a } = await pair();
    setScale(a.editor.view, imagePos(a.editor), 50);
    await settle();
    expect(a.editor.getHTML()).toMatch(/data-scale="50"[^>]*style="width: 50%;?"/);
  });
});

describe("the viewer", () => {
  it("opens on a double click and sizes the image in its card", async () => {
    const { a } = await pair();
    frame(a.editor).querySelector("img")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const viewer = document.querySelector(".image-viewer")!;
    expect(viewer).not.toBeNull();
    const small = [...viewer.querySelectorAll("button")].find((b) => b.textContent === "Small")!;
    small.click();
    await settle();
    expect(document.querySelector(".image-viewer")).toBeNull();
    expect(scaleOf(a.editor)).toBe(33);
  });

  it("closes with Escape and changes nothing", async () => {
    const { a } = await pair();
    frame(a.editor).querySelector("img")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(document.querySelector(".image-viewer")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.querySelector(".image-viewer")).toBeNull();
    expect(scaleOf(a.editor)).toBeNull();
  });

  it("can delete the image", async () => {
    const { a } = await pair();
    frame(a.editor).querySelector("img")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    [...document.querySelectorAll(".image-viewer button")].find((b) => b.textContent === "Delete image")!.dispatchEvent(new MouseEvent("click"));
    await settle();
    expect(imagePos(a.editor)).toBe(-1);
  });

  it("saves the image and shows gallery or error feedback", async () => {
    const { a } = await pair();
    const saveSpy = vi.spyOn(backend, "saveImage").mockResolvedValueOnce("photos");
    frame(a.editor).querySelector("img")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const saveBtn = document.querySelector<HTMLButtonElement>(".image-viewer-save")!;
    expect(saveBtn.textContent).toBe("Save image");
    saveBtn.click();
    await settle();

    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        asset: expect.stringMatching(/^[0-9a-f]{64}$/),
        name: "shot.png",
        mime: "image/png",
      }),
    );
    expect(document.querySelector(".image-viewer-toast")?.textContent).toBe("Saved to Photos");

    saveSpy.mockRejectedValueOnce(new Error("[permission-denied] storage permission is required"));
    saveBtn.click();
    await settle();
    const toast = document.querySelector(".image-viewer-toast")!;
    expect(toast.classList.contains("is-error")).toBe(true);
    expect(toast.textContent).toContain("storage permission is required");
  });

  it("shows save button even when the card is read-only", async () => {
    const { a } = await pair();
    a.editor.setEditable(false);
    frame(a.editor).querySelector("img")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(document.querySelector(".image-viewer-save")).not.toBeNull();
    expect(document.querySelector(".image-viewer-delete")).toBeNull();
  });

  it("opens a right-click menu on desktop images to view, save, or delete", async () => {
    const { a } = await pair();
    const saveSpy = vi.spyOn(backend, "saveImage").mockResolvedValueOnce("/tmp/shot.png");
    const img = frame(a.editor).querySelector("img")!;
    img.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }));
    const items = [...document.querySelectorAll<HTMLButtonElement>(".folio-popover button")];
    expect(items.map((b) => b.textContent)).toEqual(["View image", "Save image", "Delete image"]);
    items.find((b) => b.textContent === "Save image")!.click();
    await settle();
    expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ name: "shot.png", target: null }));
  });

  it("offers Save to Photos and Save to Files on touch screens (viewer and long-press)", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("pointer: coarse"),
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }));
    const { a } = await pair();
    const saveSpy = vi.spyOn(backend, "saveImage").mockResolvedValue("files");
    const img = frame(a.editor).querySelector("img")!;

    // Tap opens viewer with both "Save to Photos" and "Save to Files".
    img.click();
    const saveBtns = [...document.querySelectorAll<HTMLButtonElement>(".image-viewer-save")];
    expect(saveBtns.map((b) => b.textContent)).toEqual(["Save to Photos", "Save to Files"]);
    saveBtns[1].click();
    await settle();
    expect(saveSpy).toHaveBeenCalledWith(expect.objectContaining({ name: "shot.png", target: "files" }));
    expect(document.querySelector(".image-viewer-toast")?.textContent).toBe("Saved to Files");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    // Long-press on touch opens the popover without opening the viewer.
    vi.useFakeTimers();
    const down = new Event("pointerdown", { bubbles: true }) as PointerEvent;
    Object.defineProperties(down, { pointerType: { value: "touch" }, isPrimary: { value: true }, clientX: { value: 20 }, clientY: { value: 30 }, pointerId: { value: 1 } });
    img.dispatchEvent(down);
    vi.advanceTimersByTime(550);
    vi.useRealTimers();
    expect(document.querySelector(".image-viewer")).toBeNull();
    const menuLabels = [...document.querySelectorAll<HTMLButtonElement>(".folio-popover button")].map((b) => b.textContent);
    expect(menuLabels).toEqual(["View image", "Save to Photos", "Save to Files", "Delete image"]);
  });
});

describe("an image added on an empty line", () => {
  async function journal(html: string) {
    const doc = device(1n);
    initCard(doc, "journal", "", 1);
    const { editor } = await bind(doc);
    editor.commands.setContent(html);
    await settle();
    return editor;
  }
  const add = (editor: Ed) => addFiles(editor.view, [new File(["png"], "shot.png", { type: "image/png" })]).then(settle);
  const lines = (editor: Ed) => [...editor.view.dom.querySelectorAll("li > p")].map((p) => (p.classList.contains("image-line") ? "hidden" : p.textContent || "empty"));

  it("takes the item: the line is out of sight and writing goes on below", async () => {
    const editor = await journal("<ul><li><p></p></li></ul>");
    editor.commands.setTextSelection(3);
    await add(editor);
    const items: string[][] = [];
    editor.state.doc.firstChild!.forEach((item) => {
      const kinds: string[] = [];
      item.forEach((c) => void kinds.push(c.type.name));
      items.push(kinds);
    });
    expect(items).toEqual([["paragraph", "image"], ["paragraph"]]);
    expect(lines(editor)).toEqual(["hidden", "empty"]);
    expect(editor.state.selection.$head.parent).toBe(editor.state.doc.firstChild!.child(1).firstChild);
    // The line shows while the cursor is in it, for a caption.
    editor.commands.setTextSelection(3);
    expect(lines(editor)).toEqual(["empty", "empty"]);
    editor.commands.insertContent("caption");
    editor.commands.setTextSelection(editor.state.doc.content.size - 3);
    expect(lines(editor)).toEqual(["caption", "empty"]);
  });

  it("after text goes under that text, the cursor staying", async () => {
    const editor = await journal("<ul><li><p>first</p></li></ul>");
    cursorAfter(editor, "first");
    await add(editor);
    expect(editor.state.doc.firstChild!.childCount).toBe(1);
    expect(lines(editor)).toEqual(["first"]);
    expect(editor.state.selection.$head.parent.textContent).toBe("first");
  });
});
