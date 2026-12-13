import { computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import { Copy, ExternalLink, Pencil, Unlink } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { backend } from "../platform";
import { useShell } from "../shell/tabs";

export interface LinkRange {
  from: number;
  to: number;
  text: string;
  href: string;
}

const ALLOWED_SCHEME = /^(?:https?|mailto|tel):/i;

/** Validates and normalizes user-entered link addresses; rejects unsafe schemes. */
export function normalizeLinkHref(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return ALLOWED_SCHEME.test(s) ? s : null;
  if (/^[^\s/]+\.[^\s]+$/.test(s)) return `https://${s}`;
  return null;
}

/** Finds the contiguous `link` mark run around `pos` when selection is empty.
 *  With `allowEnd: false` (arrow keys / typing), a cursor sitting at `to` after
 *  pasting or exiting a link does not open the bubble. */
export function findLinkAt(state: EditorState, pos: number, allowEnd = false): LinkRange | null {
  const linkType = state.schema.marks.link;
  if (!linkType || !state.selection.empty) return null;
  if (!allowEnd && state.storedMarks && !state.storedMarks.some((m) => m.type === linkType)) return null;
  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;
  const start = $pos.start();
  let offsetAt = 0;
  let active: LinkRange | null = null;
  const matches = (r: LinkRange | null) =>
    !!r && (allowEnd ? pos >= r.from && pos <= r.to : pos > r.from && pos < r.to);

  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i);
    const from = start + offsetAt;
    const to = from + child.nodeSize;
    offsetAt += child.nodeSize;
    const mark = child.isText ? child.marks.find((m) => m.type === linkType) : undefined;
    const href = mark?.attrs.href as string | undefined;
    if (href) {
      if (active && active.href === href && active.to === from) {
        active.to = to;
        active.text += child.text ?? "";
      } else {
        if (matches(active)) return active;
        active = { from, to, text: child.text ?? "", href };
      }
    } else {
      if (matches(active)) return active;
      active = null;
    }
  }
  return matches(active) ? active : null;
}

function displayUrl(href: string): string {
  return href.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "") || href;
}

function anchorRect(editor: Editor, from: number, to: number): DOMRect {
  const { node } = editor.view.domAtPos(Math.min(from + 1, to));
  const el = (node instanceof HTMLElement ? node : node.parentElement)?.closest<HTMLElement>("a[href]");
  if (el) return el.getBoundingClientRect();
  const a = editor.view.coordsAtPos(from);
  const b = editor.view.coordsAtPos(to);
  return new DOMRect(a.left, a.top, Math.max(12, b.right - a.left), Math.max(16, b.bottom - a.top));
}

export function LinkBubble({ editor }: { editor: Editor }) {
  const { t } = useTranslation();
  const bubbleRef = useRef<HTMLDivElement>(null);
  const textInputRef = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState<(LinkRange & { rect: DOMRect }) | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [draftHref, setDraftHref] = useState("");
  const activeRef = useRef(active);
  const editingRef = useRef(editing);
  activeRef.current = active;
  editingRef.current = editing;

  const syncFromEditor = useCallback(
    (allowEnd: boolean) => {
      if (editor.isDestroyed || !editor.state.selection.empty) {
        setActive(null);
        setEditing(false);
        return;
      }
      const found = findLinkAt(editor.state, editor.state.selection.from, allowEnd);
      if (!found) {
        setActive(null);
        setEditing(false);
        return;
      }
      setActive({ ...found, rect: anchorRect(editor, found.from, found.to) });
    },
    [editor],
  );

  useEffect(() => {
    const dom = editor.view.dom;
    const onSelection = () => {
      if (editingRef.current) return;
      if (!editor.isFocused) return;
      syncFromEditor(false);
    };
    const onClick = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[href]");
      if (!anchor || anchor.closest(".block-embed") || e.metaKey || e.ctrlKey) return;
      setEditing(false);
      syncFromEditor(true);
    };
    const onMouseDown = (e: MouseEvent) => {
      if (!activeRef.current) return;
      const target = e.target as Node | null;
      if (bubbleRef.current?.contains(target)) return;
      const anchor = (target as HTMLElement | null)?.closest?.("a[href]");
      if (anchor && dom.contains(anchor) && !anchor.closest(".block-embed")) return;
      setActive(null);
      setEditing(false);
    };
    const onScroll = () => {
      if (!activeRef.current) return;
      if (editingRef.current) {
        const cur = activeRef.current;
        setActive({ ...cur, rect: anchorRect(editor, cur.from, cur.to) });
      } else {
        setActive(null);
      }
    };
    dom.addEventListener("click", onClick);
    editor.on("selectionUpdate", onSelection);
    document.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      dom.removeEventListener("click", onClick);
      editor.off("selectionUpdate", onSelection);
      document.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [editor, syncFromEditor]);

  useLayoutEffect(() => {
    const el = bubbleRef.current;
    if (!active || !el) return;
    const anchor = { getBoundingClientRect: () => active.rect };
    void computePosition(anchor, el, {
      placement: "bottom-start",
      middleware: [offset(6), flip(), shift({ padding: 8 })],
    }).then(({ x, y }) => {
      if (el.isConnected) Object.assign(el.style, { left: `${x}px`, top: `${y}px` });
    });
  }, [active, editing]);

  if (!active) return null;

  const openUrl = () => {
    void backend.openLink(active.href);
  };

  const copyUrl = () => {
    void navigator.clipboard?.writeText(active.href).catch(() => {});
    useShell.getState().setNotice(t("linkBubble.copied"));
  };

  const startEdit = () => {
    setDraftText(active.text);
    setDraftHref(active.href);
    setEditing(true);
    queueMicrotask(() => {
      textInputRef.current?.focus();
      textInputRef.current?.select();
    });
  };

  const saveEdit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const href = normalizeLinkHref(draftHref);
    if (!href) return;
    const linkType = editor.state.schema.marks.link;
    if (!linkType) return;
    const label = draftText.trim() || href;
    const mark = linkType.create({ href });
    const tr = editor.state.tr.replaceWith(active.from, active.to, editor.state.schema.text(label, [mark]));
    const end = active.from + label.length;
    tr.setSelection(TextSelection.create(tr.doc, end)).setStoredMarks([]);
    editor.view.dispatch(tr);
    setEditing(false);
    setActive(null);
    editor.view.focus();
  };

  const unlink = () => {
    const linkType = editor.state.schema.marks.link;
    if (!linkType) return;
    const tr = editor.state.tr.removeMark(active.from, active.to, linkType);
    tr.setSelection(TextSelection.create(tr.doc, active.to)).setStoredMarks([]);
    editor.view.dispatch(tr);
    setEditing(false);
    setActive(null);
    editor.view.focus();
  };

  const node = (
    <div
      ref={bubbleRef}
      className="popup link-bubble"
      role="dialog"
      aria-label={t("linkBubble.title")}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        if (editing) setEditing(false);
        else setActive(null);
        editor.view.focus();
      }}
    >
      {editing ? (
        <form className="link-bubble-form" onSubmit={saveEdit}>
          <label>
            <span>{t("linkBubble.textLabel")}</span>
            <input
              ref={textInputRef}
              type="text"
              value={draftText}
              placeholder={t("linkBubble.textPlaceholder")}
              onChange={(e) => setDraftText(e.target.value)}
            />
          </label>
          <label>
            <span>{t("linkBubble.urlLabel")}</span>
            <input
              type="url"
              value={draftHref}
              placeholder="https://"
              onChange={(e) => setDraftHref(e.target.value)}
            />
          </label>
          <div className="link-bubble-form-actions">
            <button type="button" className="button" onClick={() => (setEditing(false), editor.view.focus())}>
              {t("linkBubble.cancel")}
            </button>
            <button type="submit" className="button primary" disabled={!normalizeLinkHref(draftHref)}>
              {t("linkBubble.save")}
            </button>
          </div>
        </form>
      ) : (
        <div className="link-bubble-row">
          <button type="button" className="link-bubble-url" title={active.href} onClick={openUrl}>
            {displayUrl(active.href)}
          </button>
          <button
            type="button"
            className="link-bubble-open"
            title={`${t("linkBubble.open")} (${active.href})`}
            aria-label={t("linkBubble.open")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={openUrl}
          >
            <ExternalLink size={13} />
            <span>{t("linkBubble.open")}</span>
          </button>
          <button
            type="button"
            className="icon-button"
            title={t("linkBubble.edit")}
            aria-label={t("linkBubble.edit")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={startEdit}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="icon-button"
            title={t("linkBubble.copy")}
            aria-label={t("linkBubble.copy")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={copyUrl}
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            className="icon-button"
            title={t("linkBubble.unlink")}
            aria-label={t("linkBubble.unlink")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={unlink}
          >
            <Unlink size={13} />
          </button>
        </div>
      )}
    </div>
  );

  return createPortal(node, document.body);
}
