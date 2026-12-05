import { Popover } from "@base-ui/react/popover";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { BodyFacts } from "../docs/card";
import { countWords } from "../docs/words";
import { selectedItems, topLevel } from "../editor/outliner/selection";

/** Reading pace used to estimate reading time (CJK chars or words per minute). */
export const WORDS_PER_MINUTE = 300;

export interface SelectionStats {
  words: number;
  chars: number;
}

export function readingTime(words: number): { kind: "none" | "underOne" | "minutes"; minutes: number } {
  if (words <= 0) return { kind: "none", minutes: 0 };
  if (words < WORDS_PER_MINUTE) return { kind: "underOne", minutes: 1 };
  return { kind: "minutes", minutes: Math.max(1, Math.round(words / WORDS_PER_MINUTE)) };
}

export function formatReadingTime(t: (key: string, opts?: Record<string, unknown>) => string, words: number): string {
  const rt = readingTime(words);
  if (rt.kind === "none") return t("card.readNone");
  if (rt.kind === "underOne") return t("card.readUnderOne");
  return t("card.readMinutes", { count: rt.minutes });
}

/** Inline leaf text in ProseMirror, matching `docs/card.ts` `inlineText`. */
export function pmLeafText(node: PMNode): string {
  switch (node.type.name) {
    case "cardLink":
      return String(node.attrs.title ?? "");
    case "tag":
      return `#${String(node.attrs.name ?? "")}`;
    case "inlineMath":
      return String(node.attrs.latex ?? "");
    case "hardBreak":
      return " ";
    default:
      return "";
  }
}

function countNonWhitespace(text: string): number {
  let n = 0;
  for (const ch of text) if (!/\s/.test(ch)) n++;
  return n;
}

/** Word and character counts for the current text or outline block selection,
 *  or null when nothing is selected. */
export function selectionStats(state: EditorState): SelectionStats | null {
  let text: string | null = null;
  if (!state.selection.empty) {
    text = state.doc.textBetween(state.selection.from, state.selection.to, "\n", pmLeafText);
  } else {
    const items = topLevel(selectedItems(state));
    if (items.length > 0) {
      text = items.map((item) => state.doc.textBetween(item.pos, item.pos + item.node.nodeSize, "\n", pmLeafText)).join("\n");
    }
  }
  if (text === null) return null;
  const words = countWords(text);
  const chars = countNonWhitespace(text);
  if (words === 0 && chars === 0) return null;
  return { words, chars };
}

/** Whole-document word count from a mounted ProseMirror editor. */
export function editorWords(editor: Editor): number {
  return countWords(editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n", pmLeafText));
}

/** Tracks the editor's active text or block selection without re-rendering on
 *  ordinary keystrokes when no selection is active. */
export function useSelectionStats(editor: Editor | null): SelectionStats | null {
  const [sel, setSel] = useState<SelectionStats | null>(null);
  useEffect(() => {
    if (!editor || editor.isDestroyed) {
      setSel(null);
      return;
    }
    const update = () => {
      if (editor.isDestroyed) return;
      const next = selectionStats(editor.state);
      setSel((prev) => (prev?.words === next?.words && prev?.chars === next?.chars ? prev : next));
    };
    update();
    editor.on("selectionUpdate", update);
    editor.on("transaction", update);
    return () => {
      editor.off("selectionUpdate", update);
      editor.off("transaction", update);
    };
  }, [editor]);
  return sel;
}

export function CardStatsRows({
  facts,
  selection,
  createdAt,
}: {
  facts: BodyFacts;
  selection?: SelectionStats | null;
  createdAt: number | null;
}) {
  const { t, i18n } = useTranslation();
  const n = (x: number) => x.toLocaleString(i18n.language);
  const date = (ms: number) => new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(ms);
  return (
    <dl className="card-stats-grid">
      {selection && (
        <>
          <dt>{t("card.selected")}</dt>
          <dd>
            {t("card.selectedDetail", {
              words: t("card.words", { count: selection.words, formatted: n(selection.words) }),
              chars: t("card.charsCount", { count: selection.chars, formatted: n(selection.chars) }),
            })}
          </dd>
        </>
      )}
      <dt>{t("panel.words")}</dt>
      <dd>{n(facts.words)}</dd>
      <dt>{t("card.chars")}</dt>
      <dd>{n(facts.chars)}</dd>
      <dt>{t("card.readingTime")}</dt>
      <dd>{formatReadingTime(t, facts.words)}</dd>
      {facts.headings.length > 0 && (
        <>
          <dt>{t("card.headings")}</dt>
          <dd>{n(facts.headings.length)}</dd>
        </>
      )}
      {facts.tasksTotal > 0 && (
        <>
          <dt>{t("card.tasks")}</dt>
          <dd>
            {n(facts.tasksDone)} / {n(facts.tasksTotal)}
          </dd>
        </>
      )}
      {facts.links > 0 && (
        <>
          <dt>{t("card.links")}</dt>
          <dd>{n(facts.links)}</dd>
        </>
      )}
      {facts.files > 0 && (
        <>
          <dt>{t("card.files")}</dt>
          <dd>{n(facts.files)}</dd>
        </>
      )}
      {createdAt !== null && (
        <>
          <dt>{t("panel.created")}</dt>
          <dd>{date(createdAt)}</dd>
        </>
      )}
    </dl>
  );
}

/** Quiet bottom-right word count badge on desktop cards; expands on click into
 *  the card's stats popover. */
export function CardStatsPill({
  facts,
  selection,
  createdAt,
}: {
  facts: BodyFacts;
  selection: SelectionStats | null;
  createdAt: number | null;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const n = (x: number) => x.toLocaleString(i18n.language);
  const label = selection
    ? t("card.selectedWords", { count: facts.words, selected: n(selection.words), total: n(facts.words) })
    : t("card.words", { count: facts.words, formatted: n(facts.words) });
  return (
    <div className="card-stats-dock">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          className={`card-stats-pill${selection ? " has-selection" : ""}`}
          aria-label={t("card.stats")}
          title={t("card.stats")}
        >
          {label}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="top" align="end" sideOffset={8} collisionPadding={12}>
            <Popover.Popup className="popup card-stats-popup" initialFocus={false}>
              <div className="card-stats-title">{t("card.statsTitle")}</div>
              <CardStatsRows facts={facts} selection={selection} createdAt={createdAt} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}

const DISMISS_PX = 80;

/** On a phone: card stats in a bottom sheet, opened from the card's ⋯ menu. */
export function CardStatsSheet({
  facts,
  createdAt,
  onClose,
}: {
  facts: BodyFacts;
  createdAt: number | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => sheet.current?.focus({ preventScroll: true }), []);
  const [drag, setDrag] = useState(0);
  const start = useRef<number | null>(null);
  const down = (e: ReactPointerEvent) => {
    start.current = e.clientY;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: ReactPointerEvent) => {
    if (start.current !== null) setDrag(Math.max(0, e.clientY - start.current));
  };
  const up = () => {
    if (start.current === null) return;
    start.current = null;
    if (drag > DISMISS_PX) onClose();
    else setDrag(0);
  };
  return createPortal(
    <div className="toc-sheet-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="toc-sheet card-stats-sheet"
        role="dialog"
        aria-label={t("card.statsTitle")}
        style={drag ? { transform: `translateY(${drag}px)`, transition: "none" } : undefined}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
        tabIndex={-1}
        ref={sheet}
      >
        <div className="toc-sheet-head" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <span className="toc-sheet-grab" />
          <h2>{t("card.statsTitle")}</h2>
        </div>
        <div className="card-stats-sheet-body">
          <CardStatsRows facts={facts} createdAt={createdAt} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
