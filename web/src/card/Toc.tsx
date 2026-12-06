import { ChevronRight, ChevronsDownUp, ChevronsUpDown, PanelLeftClose, Pin } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { openAt } from "./reveal";
import {
  headingTree,
  pickHeading,
  sampleTocBars,
  useCurrentHeading,
  visibleCurrentBid,
  visibleHeadings,
  type TocHeading,
} from "./tocState";
import "./toc.css";

export type Heading = TocHeading;

/** A card's headings, indented by level, the one being read marked by an
 *  accent segment on the line at their left (design/toc.md). A pick
 *  scrolls that heading to the top of the page. */
export function TocList({
  cardId,
  title,
  pane,
  headings,
  onPick,
  scroller,
  collapsible = false,
  collapsed,
  onToggleCollapse,
}: {
  cardId: string;
  title: string;
  pane: string;
  headings: Heading[];
  /** Before the jump (the phone sheet closes). */
  onPick?: () => void;
  /** Kept showing the current row: the list's scrolling box, if any. */
  scroller?: () => HTMLElement | null;
  collapsible?: boolean;
  collapsed?: ReadonlySet<string>;
  onToggleCollapse?: (bid: string) => void;
}) {
  const { t } = useTranslation();
  const current = useCurrentHeading(pane, cardId);
  const list = useRef<HTMLUListElement>(null);
  const [mark, setMark] = useState<{ top: number; height: number } | null>(null);

  const tree = useMemo(() => headingTree(headings), [headings]);
  const visible = useMemo(
    () => (collapsible && collapsed ? visibleHeadings(tree, collapsed) : tree),
    [tree, collapsible, collapsed],
  );
  const active = useMemo(
    () => (collapsible && collapsed ? visibleCurrentBid(current, tree, collapsed) : current),
    [current, tree, collapsible, collapsed],
  );

  useLayoutEffect(() => {
    const row = active ? list.current?.querySelector<HTMLElement>(`li[data-bid="${CSS.escape(active)}"]`) : null;
    if (!row) return setMark(null);
    setMark({ top: row.offsetTop, height: row.offsetHeight });
    // Only the list's own box scrolls, never the page behind it.
    const box = scroller?.();
    if (!box) return;
    const r = row.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (r.top < b.top + 8) box.scrollTop -= b.top + 8 - r.top;
    else if (r.bottom > b.bottom - 8) box.scrollTop += r.bottom - (b.bottom - 8);
  }, [active, visible, scroller]);

  const pick = (bid: string) => {
    onPick?.();
    pickHeading(pane, cardId, bid);
    openAt(cardId, title, bid, false, "start");
  };

  return (
    <ul ref={list} className={`toc${collapsible ? " toc-collapsible" : ""}`}>
      <span className="toc-mark" aria-hidden style={mark ? { transform: `translateY(${mark.top}px)`, height: mark.height } : { opacity: 0 }} />
      {visible.map((h) => {
        const isCollapsed = !!collapsed?.has(h.bid);
        return (
          <li key={h.bid} data-bid={h.bid} className={`toc-d${h.depth}${h.bid === active ? " current" : ""}`}>
            {collapsible && h.hasChildren && onToggleCollapse && (
              <button
                type="button"
                className="toc-fold"
                aria-expanded={!isCollapsed}
                aria-label={t(isCollapsed ? "toc.expandItem" : "toc.collapseItem")}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse(h.bid);
                }}
              >
                <ChevronRight size={12} className={isCollapsed ? undefined : "open"} />
              </button>
            )}
            <button type="button" className="toc-link" onClick={() => pick(h.bid)} title={h.text} aria-current={h.bid === active ? "location" : undefined}>
              {h.text}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Pane widths controlling whether a pinned left TOC docks beside prose or
 *  floats over the left edge so prose stays un-squeezed. */
const DOCK_MIN_PX = 960;
const ULTRA_WIDE_PX = 1180;
const NARROW_PAD_PX = 820;
const HOVER_OPEN_MS = 120;
const HOVER_CLOSE_MS = 160;

/** Desktop left-side TOC (Feishu / Notion style): collapsed by default as a
 *  quiet stack of hierarchy bars aligned with the card title; hovering peeks
 *  at the full tree, clicking pins it on the left, and narrow/split panes
 *  automatically keep it as a non-squeezing floating overlay. */
export function CardToc({
  cardId,
  title,
  pane,
  headings,
  onLayoutChange,
}: {
  cardId: string;
  title: string;
  pane: string;
  headings: Heading[];
  onLayoutChange?: (layout: { dockedInFlow: boolean; narrowPad: boolean }) => void;
}) {
  const { t } = useTranslation();
  const railRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [pinned, setPinned] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [paneWidth, setPaneWidth] = useState(1040);

  const current = useCurrentHeading(pane, cardId);
  const tree = useMemo(() => headingTree(headings), [headings]);
  const active = useMemo(() => visibleCurrentBid(current, tree, collapsed), [current, tree, collapsed]);
  const bars = useMemo(() => sampleTocBars(tree, active), [tree, active]);

  useEffect(() => {
    const el = railRef.current?.closest<HTMLElement>(".view") ?? railRef.current?.parentElement;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0) setPaneWidth(el.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dockable = paneWidth >= DOCK_MIN_PX;
  const dockInFlow = pinned && dockable && paneWidth < ULTRA_WIDE_PX;
  const narrowPad = paneWidth < NARROW_PAD_PX;
  const open = pinned || hovering;
  const overlay = open && !dockable;

  useEffect(() => {
    onLayoutChange?.({ dockedInFlow: dockInFlow, narrowPad });
  }, [dockInFlow, narrowPad, onLayoutChange]);

  useEffect(() => {
    return () => {
      clearTimeout(hoverTimer.current);
      clearTimeout(leaveTimer.current);
    };
  }, []);

  // In narrow/split overlay mode, clicking outside or pressing Escape (outside
  // the editor) dismisses the floating TOC so it never blocks reading.
  useEffect(() => {
    if (!overlay || !pinned) return;
    const onPointerDown = (e: PointerEvent) => {
      if (shellRef.current && !shellRef.current.contains(e.target as Node)) setPinned(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const target = e.target as HTMLElement | null;
      if (target?.closest(".ProseMirror")) return;
      setPinned(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [overlay, pinned]);

  const foldable = useMemo(() => tree.filter((n) => n.hasChildren), [tree]);
  const allCollapsed = foldable.length > 0 && foldable.every((n) => collapsed.has(n.bid));

  const toggleItem = (bid: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(bid)) next.delete(bid);
      else next.add(bid);
      return next;
    });
  };

  const toggleAll = () => {
    setCollapsed(allCollapsed ? new Set() : new Set(foldable.map((n) => n.bid)));
  };

  const onEnter = () => {
    clearTimeout(leaveTimer.current);
    if (pinned) return;
    hoverTimer.current = setTimeout(() => setHovering(true), HOVER_OPEN_MS);
  };

  const onLeave = () => {
    clearTimeout(hoverTimer.current);
    if (pinned) return;
    leaveTimer.current = setTimeout(() => setHovering(false), HOVER_CLOSE_MS);
  };

  return (
    <div ref={railRef} className={`card-toc-rail${dockInFlow ? " docked" : ""}`}>
      <div
        ref={shellRef}
        className={`card-toc-shell${open ? " open" : ""}`}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
      >
        {!open && (
          <button
            type="button"
            className="card-toc-trigger"
            aria-label={t("panel.outline")}
            title={t("toc.hoverHint")}
            onClick={() => {
              clearTimeout(hoverTimer.current);
              setHovering(false);
              setPinned(true);
            }}
          >
            {bars.map((b) => (
              <span
                key={b.bid}
                className={`card-toc-bar d${b.depth}${b.bid === active ? " active" : ""}`}
                aria-hidden
              />
            ))}
          </button>
        )}
        {open && (
          <nav
            className={`card-toc-panel${overlay ? " overlay" : ""}`}
            aria-label={t("panel.outline")}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setPinned(false);
                setHovering(false);
              }
            }}
          >
            <div
              className={`card-toc-head${!pinned ? " pinnable" : ""}`}
              onClick={(e) => {
                if (!pinned && !(e.target as Element).closest("button")) {
                  setPinned(true);
                  setHovering(false);
                }
              }}
            >
              <span>{t("panel.outline")}</span>
              <div className="card-toc-actions">
                {foldable.length > 0 && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t(allCollapsed ? "toc.expandAll" : "toc.collapseAll")}
                    title={t(allCollapsed ? "toc.expandAll" : "toc.collapseAll")}
                    onClick={toggleAll}
                  >
                    {allCollapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
                  </button>
                )}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t(pinned ? "toc.collapse" : "toc.pin")}
                  title={t(pinned ? "toc.collapse" : "toc.pin")}
                  onClick={() => {
                    setPinned((p) => !p);
                    setHovering(false);
                  }}
                >
                  {pinned ? <PanelLeftClose size={14} /> : <Pin size={13} />}
                </button>
              </div>
            </div>
            <div ref={scrollerRef} className="card-toc-scroll">
              <TocList
                cardId={cardId}
                title={title}
                pane={pane}
                headings={headings}
                collapsible
                collapsed={collapsed}
                onToggleCollapse={toggleItem}
                scroller={() => scrollerRef.current}
              />
            </div>
          </nav>
        )}
      </div>
    </div>
  );
}

/** Dragged down this far, the sheet closes. */
const DISMISS_PX = 80;

/** On a phone: the table of contents in a sheet from the bottom, from the
 *  card's ⋯ menu. A pick closes it; so do a tap outside, a drag down,
 *  Escape and Android's Back. */
export function TocSheet({ cardId, title, pane, headings, onClose }: { cardId: string; title: string; pane: string; headings: Heading[]; onClose: () => void }) {
  const { t } = useTranslation();
  const body = useRef<HTMLDivElement>(null);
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
        className="toc-sheet"
        role="dialog"
        aria-label={t("panel.outline")}
        style={drag ? { transform: `translateY(${drag}px)`, transition: "none" } : undefined}
        onKeyDown={(e) => e.key === "Escape" && onClose()}
        tabIndex={-1}
        ref={sheet}
      >
        <div className="toc-sheet-head" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <span className="toc-sheet-grab" />
          <h2>{t("panel.outline")}</h2>
        </div>
        <div className="toc-sheet-body" ref={body}>
          <TocList cardId={cardId} title={title} pane={pane} headings={headings} onPick={onClose} scroller={() => body.current} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
