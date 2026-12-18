// How an image sits in a card: at its own size or at a width chosen by
// dragging its corner (a share of its column, so every screen shows the same
// proportion), and opened large in the viewer: a double click with a mouse,
// a tap with a finger. A phone has no corner to drag; the viewer offers sizes.

import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView, type NodeView } from "@tiptap/pm/view";
import type { SaveImageTarget } from "../bindings/commands";
import i18n from "../i18n";
import { backend } from "../platform";
import { isTouch } from "../shell/phone";
import { useShell } from "../shell/tabs";
import { openImage, saveImageError, savedImageMessage } from "./imageViewer";
import { chooseFrom, type Option } from "./outliner/popover";
import { isItem } from "./outliner/tree";

/** The empty lines an image follows directly in an outline item (every item
 *  starts with a line, so an image put on an empty line comes after it). Not
 *  shown while the cursor is elsewhere: the image is the item, its bullet
 *  beside the picture, as in Logseq; the line is there to write a caption. */
function imageLines(state: EditorState): DecorationSet {
  const decorations: Decoration[] = [];
  const { $head, empty } = state.selection;
  const caretLine = empty && $head.parent.isTextblock ? $head.before() : -1;
  state.doc.descendants((node, pos) => {
    if (!isItem(node)) return true;
    const line = node.firstChild;
    if (line?.isTextblock && line.content.size === 0 && node.childCount > 1 && node.child(1).type.name === "image" && pos + 1 !== caretLine) {
      decorations.push(Decoration.node(pos + 1, pos + 1 + line.nodeSize, { class: "image-line" }));
    }
    return true;
  });
  return DecorationSet.create(state.doc, decorations);
}

export const imageLinePlugin = () =>
  new Plugin({
    key: new PluginKey("imageLine"),
    props: { decorations: imageLines },
  });

/** The narrowest an image can be made, in percent of its column. */
export const MIN_SCALE = 10;

/** A shown width in percent of the column: a whole number from MIN_SCALE to
 *  100, or null for the picture's own size (up to the column). */
export function clampScale(v: unknown): number | null {
  const n = typeof v === "string" && v ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return Math.min(100, Math.max(MIN_SCALE, Math.round(n)));
}

/** Shows the image at `pos` at `scale` (null: its own size). */
export function setScale(view: EditorView, pos: number, scale: number | null) {
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type.name !== "image" || clampScale(node.attrs.scale) === scale) return;
  view.dispatch(view.state.tr.setNodeAttribute(pos, "scale", scale));
}

/** The width a percentage is taken of: the content box of the image's block. */
function columnWidth(el: HTMLElement): number {
  const parent = el.parentElement;
  if (!parent) return 0;
  const cs = getComputedStyle(parent);
  return parent.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
}

export class ImageView implements NodeView {
  dom: HTMLElement;
  private img: HTMLImageElement;
  private handle: HTMLElement;
  private holdTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private node: PMNode,
    private view: EditorView,
    private getPos: () => number | undefined,
    attrs: Record<string, unknown>,
  ) {
    this.dom = document.createElement("div");
    this.dom.className = "image-frame";
    this.dom.contentEditable = "false";
    this.img = document.createElement("img");
    for (const [k, v] of Object.entries(attrs)) {
      if (v != null && k !== "style" && k !== "data-scale") this.img.setAttribute(k, String(v));
    }
    this.handle = document.createElement("span");
    this.handle.className = "image-handle";
    this.handle.title = i18n.t("assets.image.resize");
    this.handle.setAttribute("aria-hidden", "true");
    this.dom.append(this.img, this.handle);
    this.show(clampScale(node.attrs.scale));

    let holdStart: { x: number; y: number; id: number } | null = null;
    let longPressed = false;
    const cancelHold = () => {
      clearTimeout(this.holdTimer);
      holdStart = null;
    };

    this.handle.addEventListener("pointerdown", (e) => this.drag(e));
    this.handle.addEventListener("dblclick", (e) => {
      e.preventDefault();
      this.save(null);
    });
    this.img.addEventListener("dblclick", () => {
      if (!isTouch()) this.open();
    });
    this.img.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch" || !e.isPrimary) return cancelHold();
      longPressed = false;
      holdStart = { x: e.clientX, y: e.clientY, id: e.pointerId };
      clearTimeout(this.holdTimer);
      this.holdTimer = setTimeout(() => {
        if (!holdStart) return;
        const { x, y } = holdStart;
        holdStart = null;
        longPressed = true;
        this.showMenu(x, y);
      }, 500);
    });
    this.img.addEventListener("pointermove", (e) => {
      if (holdStart && e.pointerId === holdStart.id && Math.hypot(e.clientX - holdStart.x, e.clientY - holdStart.y) > 10) cancelHold();
    });
    this.img.addEventListener("pointerup", cancelHold);
    this.img.addEventListener("pointercancel", cancelHold);
    this.img.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!isTouch()) this.showMenu(e.clientX, e.clientY);
    });
    this.img.addEventListener("click", (e) => {
      if (longPressed) {
        longPressed = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (isTouch()) this.open();
    });
  }

  private show(scale: number | null) {
    if (scale) {
      this.dom.dataset.scale = String(scale);
      this.dom.style.width = `${scale}%`;
    } else {
      delete this.dom.dataset.scale;
      this.dom.style.removeProperty("width");
    }
  }

  private save(scale: number | null) {
    const pos = this.getPos();
    if (pos != null && this.view.editable) setScale(this.view, pos, scale);
  }

  /** Dragging the corner: the width follows the pointer, and is kept when
   *  let go. */
  private drag(e: PointerEvent) {
    if (!this.view.editable || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const column = columnWidth(this.dom);
    if (!column) return;
    const start = this.dom.getBoundingClientRect().width;
    const x0 = e.clientX;
    let scale: number | null = null;
    this.handle.setPointerCapture(e.pointerId);
    this.dom.classList.add("resizing");
    const move = (ev: PointerEvent) => {
      if (scale === null && Math.abs(ev.clientX - x0) < 2) return;
      scale = clampScale(((start + ev.clientX - x0) / column) * 100);
      this.show(scale);
    };
    const end = () => {
      this.handle.removeEventListener("pointermove", move);
      this.handle.removeEventListener("pointerup", end);
      this.handle.removeEventListener("pointercancel", end);
      this.dom.classList.remove("resizing");
      this.show(clampScale(this.node.attrs.scale));
      if (scale !== null) this.save(scale);
    };
    this.handle.addEventListener("pointermove", move);
    this.handle.addEventListener("pointerup", end);
    this.handle.addEventListener("pointercancel", end);
  }

  private isReady(): boolean {
    return !this.img.dataset.missing && this.img.complete && this.img.naturalWidth > 0;
  }

  private saveToDevice(target?: SaveImageTarget): Promise<string | null> {
    return backend.saveImage({
      asset: (this.node.attrs.asset as string | null) ?? null,
      src: this.img.currentSrc || this.img.src || (this.node.attrs.src as string | null) || null,
      name: (this.node.attrs.name as string | null) ?? (this.img.alt || null),
      mime: (this.node.attrs.mime as string | null) ?? null,
      target: target ?? null,
    });
  }

  private async saveWithNotice(target?: SaveImageTarget): Promise<void> {
    try {
      const result = await this.saveToDevice(target);
      if (result === null) return;
      useShell.getState().setNotice(savedImageMessage(result));
    } catch (err) {
      useShell.getState().setNotice(saveImageError(err));
    }
  }

  private deleteNode() {
    const pos = this.getPos();
    if (pos == null) return;
    const node = this.view.state.doc.nodeAt(pos);
    if (node?.type.name === "image") this.view.dispatch(this.view.state.tr.delete(pos, pos + node.nodeSize));
  }

  private showMenu(x: number, y: number) {
    if (!this.isReady()) return;
    type Action = "view" | "save" | "savePhotos" | "saveFiles" | "delete";
    const options: Option<Action>[] = [{ value: "view", label: i18n.t("assets.image.view") }];
    if (isTouch()) {
      options.push({ value: "savePhotos", label: i18n.t("assets.image.savePhotos") });
      options.push({ value: "saveFiles", label: i18n.t("assets.image.saveFiles") });
    } else {
      options.push({ value: "save", label: i18n.t("assets.image.save") });
    }
    if (this.view.editable) {
      options.push({ value: "delete", label: i18n.t("assets.image.delete"), className: "danger" });
    }
    const anchor = { getBoundingClientRect: () => new DOMRect(x, y, 1, 1) };
    void chooseFrom(anchor, options).then((choice) => {
      if (choice === "view") this.open();
      else if (choice === "save") void this.saveWithNotice();
      else if (choice === "savePhotos") void this.saveWithNotice("photos");
      else if (choice === "saveFiles") void this.saveWithNotice("files");
      else if (choice === "delete") this.deleteNode();
    });
  }

  private open() {
    if (!this.isReady()) return;
    const editable = this.view.editable;
    // A finger's tap would bring the keyboard up behind the viewer.
    if (isTouch()) (this.view.dom as HTMLElement).blur();
    openImage({
      src: this.img.currentSrc || this.img.src,
      alt: this.img.alt,
      scale: clampScale(this.node.attrs.scale),
      onScale: editable ? (s) => this.save(s) : undefined,
      onSave: (target) => this.saveToDevice(target),
      onDelete: editable ? () => this.deleteNode() : undefined,
    });
  }

  destroy() {
    clearTimeout(this.holdTimer);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    for (const key of Object.keys(node.attrs)) {
      if (key !== "scale" && node.attrs[key] !== this.node.attrs[key]) return false;
    }
    this.node = node;
    this.show(clampScale(node.attrs.scale));
    return true;
  }

  stopEvent(e: Event): boolean {
    return e.target === this.handle;
  }

  /** The image's own DOM changes (its width while dragged, its picture
   *  while the file is on its way) are not edits. */
  ignoreMutation(): boolean {
    return true;
  }
}
