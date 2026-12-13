import { Menu } from "@base-ui/react/menu";
import { TodayTasks } from "./TodayTasks";
import { JournalHabits } from "../habits/JournalHabits";
import { usePullToSearch } from "../shell/pullSearch";
import { usePhone } from "../shell/phone";
import { ArrowUp, ChevronDown, MoreHorizontal, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { copyMarkdown, exportCardMarkdown } from "../card/markdown";
import { editorWords, formatReadingTime } from "../card/CardStats";
import { countWords } from "../docs/words";
import { useTranslation } from "react-i18next";
import { addDays, journalId, localDate } from "../docs/ids";
import type { Editor } from "@tiptap/core";
import { CardEditor } from "../editor/CardEditor";
import { belowText, continueAtEnd } from "../editor/outliner/feel";
import { extractExtension } from "../editor/extract";
import { openTag, TAG_AFTER, TAG_STOP } from "../editor/tag";
import { toSide, useShell } from "../shell/tabs";
import { backend } from "../platform";
import type { DayLine, JournalDay } from "../bindings/commands";
import { blockCache, blockRefState, cardLinkState, titleCache } from "../editor/refs";
import { openAt } from "../card/reveal";
import { flashBlock } from "../editor/reveal";
import { jumpDone, useJournalJump } from "../shell/journalJump";
import { CalendarButton } from "./JournalCalendar";
import { canExportPdf, exportPdf } from "../print/print";
import "./journal.css";

const PAGE = 14;
/** Pixels before the end of the stream at which the next page loads. */
const LOAD_MARGIN = 400;
/** Days with a mounted editor at once (§5.2a); the rest show indexed text. */
const MAX_EDITORS = 5;
/** Days further than this from the visible part of the stream are only
 *  placeholders of their last height (§5.2a virtualisation). */
const RENDER_MARGIN = "1500px 0px";
/** A placeholder's height before its day was ever measured. */
const ESTIMATED_DAY_HEIGHT = 120;

function useToday() {
  const [today, setToday] = useState(() => localDate(new Date()));
  useEffect(() => {
    // The day changes at local midnight, or when the clock or time zone does.
    const check = () => setToday(localDate(new Date()));
    const timer = setInterval(check, 60_000);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, []);
  return today;
}

/** The continuous journal: today first, earlier days below (§0.2, §5.2a). */
export function JournalView() {
  const { t, i18n } = useTranslation();
  const open = useShell((s) => s.open);
  const today = useToday();
  // A future day asked for (planning): the stream starts there, above today.
  const [ahead, setAhead] = useState<string | null>(null);
  const top = ahead && ahead > today ? ahead : today;
  const [count, setCount] = useState(PAGE);
  const [texts, setTexts] = useState<Map<string, JournalDay>>(new Map());
  // Most recently used first; today starts with an editor.
  const [editing, setEditing] = useState<string[]>([today]);
  const sentinel = useRef<HTMLDivElement>(null);
  const editors = useRef(new Map<string, Editor>());
  const page = useRef<HTMLDivElement>(null);
  const pullHint = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  usePullToSearch(page, pullHint, phone);
  // Days near the visible part, rendered in full; their last heights.
  const [near, setNear] = useState<Set<string>>(() => new Set(Array.from({ length: PAGE }, (_, i) => addDays(today, -i))));
  const heights = useRef(new Map<string, number>());
  const observer = useRef<IntersectionObserver | null>(null);
  const sections = useRef(new Map<string, HTMLElement>());

  /** A click on the empty part of a day's area writes at its end. */
  function clickArea(date: string, e: React.MouseEvent) {
    const editor = editors.current.get(date);
    if (!editor || editor.isDestroyed || !belowText(editor, e)) return;
    e.preventDefault();
    continueAtEnd(editor, true);
  }

  const days = Array.from({ length: count }, (_, i) => addDays(top, -i));
  const oldest = days[days.length - 1];

  const loadTexts = useCallback(async (from: string, to: string) => {
    const rows = await backend.journalDays(from, to);
    setTexts((prev) => {
      const next = new Map(prev);
      for (let d = from; d <= to; d = addDays(d, 1)) next.delete(d);
      for (const r of rows) next.set(r.date, r);
      return next;
    });
  }, []);

  // Each page of days is read once, when it is added; edited days are read
  // again when their editor goes (edit, below).
  const loaded = useRef<string | null>(null);
  useEffect(() => {
    const from = oldest;
    const to = loaded.current && loaded.current > from && loaded.current <= top ? addDays(loaded.current, -1) : top;
    loaded.current = from;
    void loadTexts(from, to);
  }, [oldest, top, loadTexts]);

  // Which days are near the visible part of the stream.
  useEffect(() => {
    const root = page.current?.closest(".view") ?? null;
    const io = new IntersectionObserver(
      (entries) => {
        setNear((prev) => {
          let next: Set<string> | null = null;
          for (const e of entries) {
            const date = (e.target as HTMLElement).dataset.date!;
            if (e.isIntersecting === prev.has(date)) continue;
            next ??= new Set(prev);
            if (e.isIntersecting) next.add(date);
            else {
              heights.current.set(date, e.boundingClientRect.height);
              next.delete(date);
            }
          }
          return next ?? prev;
        });
      },
      { root, rootMargin: RENDER_MARGIN },
    );
    observer.current = io;
    sections.current.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  const sectionRef = (date: string) => (el: HTMLElement | null) => {
    const known = sections.current.get(date);
    if (known && known !== el) observer.current?.unobserve(known);
    if (el) {
      sections.current.set(date, el);
      observer.current?.observe(el);
    } else sections.current.delete(date);
  };

  useEffect(() => {
    setEditing((e) => (e.includes(today) ? e : [today, ...e].slice(0, MAX_EDITORS)));
  }, [today]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    // Relative to the tab's scroll area: the window's margin would not reach
    // past the area's clipping, and short windows would stop loading.
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setCount((c) => c + PAGE);
    }, { root: el.closest(".view"), rootMargin: `${LOAD_MARGIN}px` });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // The observer only reports changes: when a new page still leaves the end
  // of the stream in reach (a tall window, short days), load another.
  useEffect(() => {
    const el = sentinel.current;
    const root = el?.closest(".view");
    if (!el || !root) return;
    const frame = requestAnimationFrame(() => {
      // A hidden tab measures everything as 0: it would load forever.
      if (root.clientHeight === 0 || el.getClientRects().length === 0) return;
      if (el.getBoundingClientRect().top - root.getBoundingClientRect().bottom < LOAD_MARGIN) setCount((c) => c + PAGE);
    });
    return () => cancelAnimationFrame(frame);
  }, [count, near]);

  // Brought here to show a day (a task, a backlink, a search hit): load the
  // days down to it, give it an editor when a block is to be shown, scroll
  // to it and flash the block. Its editor does not take the focus (on a
  // phone, the keyboard would cover what was asked for).
  const jump = useJournalJump((s) => s.jump);
  const [quiet, setQuiet] = useState<string | null>(null);
  useEffect(() => {
    if (!jump) return;
    const { date, bid, seq, write } = jump;
    // A future day: the stream starts at it; the days down to today and
    // those already loaded stay (the stream grows at its top).
    const newTop = date > top ? date : top;
    if (newTop !== top) setAhead(newTop);
    const added = daysBetween(top, newTop);
    setCount((c) => Math.max(c + added, daysBetween(date, newTop) + 1));
    if (bid) {
      setQuiet(date);
      edit(date);
    } else if (write) {
      // On a phone the keyboard would cover the day: an editor, no cursor.
      setQuiet(phone || date === today ? date : null);
      edit(date);
    }
    let frame = 0;
    let tries = 0;
    let scrolled = false;
    const step = () => {
      const el = sections.current.get(date);
      // Days above it take their real heights as they draw: keep it in
      // place a few frames (a block, below, is scrolled to by its flash).
      if (el && (!scrolled || (!bid && tries < 20))) {
        el.scrollIntoView({ block: "start" });
        scrolled = true;
      }
      const editor = editors.current.get(date);
      const shown = !bid ? !!el && tries >= 20 : !!editor && !editor.isDestroyed && flashBlock(editor.view, bid);
      // About two seconds for the day's text to load, then as far as it got.
      if (shown || ++tries > 120) return jumpDone(seq);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
    // `edit` and `today` as they are when the jump comes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump]);

  function edit(date: string) {
    setEditing((e) => {
      const next = [date, ...e.filter((d) => d !== date)];
      const evicted = next.slice(MAX_EDITORS);
      // An evicted editor saves on unmount; then its text is read back.
      for (const d of evicted) setTimeout(() => void loadTexts(d, d), 500);
      return next.slice(0, MAX_EDITORS);
    });
  }

  const thisYear = today.slice(0, 4);
  const heading = (date: string) => {
    const [y, m, d] = date.split("-").map(Number);
    return new Intl.DateTimeFormat(i18n.language, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: date.startsWith(thisYear) ? undefined : "numeric",
    }).format(new Date(y, m - 1, d));
  };

  return (
    <div className="page journal" ref={page}>
      <div className="pull-search" ref={pullHint} aria-hidden="true">
        <Search size={15} />
        <span />
      </div>
      {/* The calendar, kept in reach while scrolling (on a phone it is in
          the top bar); and the way back from planning ahead. */}
      <div className="journal-bar">
        {top !== today && (
          <button
            className="button journal-back-today"
            onClick={() => {
              setAhead(null);
              setCount((c) => Math.max(PAGE, c - daysBetween(today, top)));
              page.current?.closest(".view")?.scrollTo({ top: 0 });
            }}
          >
            <ArrowUp size={14} />
            {t("journal.backToToday")}
          </button>
        )}
        <CalendarButton className="icon-button journal-calendar-button" />
      </div>
      {days.map((date) => {
        const text = texts.get(date);
        const live = editing.includes(date);
        if (!live && !near.has(date)) {
          return (
            <section
              key={date}
              ref={sectionRef(date)}
              data-date={date}
              className="journal-day placeholder"
              style={{ height: heights.current.get(date) ?? ESTIMATED_DAY_HEIGHT }}
              aria-hidden
            />
          );
        }
        return (
          <section
            key={date}
            ref={sectionRef(date)}
            data-date={date}
            className={`journal-day${date === today ? " today" : ""}${date > today ? " future" : ""}${!live && date !== today && !dayHasLines(text) ? " blank" : ""}`}
          >
            <h2 className="journal-date">
              {/* On a phone the top day's date opens the calendar (the top
                  bar has no room beside its "⋯"). */}
              {phone && date === top ? (
                <CalendarButton className="journal-date-picker">
                  {heading(date)}
                  <ChevronDown size={14} />
                </CalendarButton>
              ) : (
                heading(date)
              )}
              {date === today && <span className="journal-today">{t("journal.today")}</span>}
              <DayMenu
                date={date}
                title={heading(date)}
                getWords={() => {
                  const ed = editors.current.get(date);
                  return ed && !ed.isDestroyed && ed.isEditable ? editorWords(ed) : countWords(text?.text ?? "");
                }}
              />
            </h2>
            <JournalHabits date={date} today={today} />
            {live ? (
              <div className="journal-body" onMouseDown={(e) => clickArea(date, e)}>
                <CardEditor
                  docId={journalId(date)}
                  mode="outline"
                  placeholder={date === today ? t("journal.placeholder") : ""}
                  autoFocus={date !== today && date !== quiet}
                  onOpenCard={(id, title, side) => open({ kind: "card", cardId: id }, title, side)}
                  extensions={(h) => [extractExtension(h)]}
                  onReady={(editor) => editors.current.set(date, editor)}
                />
              </div>
            ) : (
              <ReadOnlyDay
                day={text}
                onEdit={() => edit(date)}
                onOpenCard={(id, title, side) => open({ kind: "card", cardId: id }, title, side)}
                emptyLabel={t("journal.empty")}
              />
            )}
            {date === today && <TodayTasks today={today} />}
          </section>
        );
      })}
      <div ref={sentinel} className="journal-more" aria-hidden />
    </div>
  );
}

/** Whole days from `a` to `b` (YYYY-MM-DD); negative when `b` is earlier. */
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** Whether a day's index has any written line. */
const dayHasLines = (day?: JournalDay) => !!(day?.lines?.length || day?.text?.trim());

/** A day's actions, behind "⋯" on its date (shown on hover). */
function DayMenu({ date, title, getWords }: { date: string; title: string; getWords: () => number }) {
  const { t, i18n } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const [words, setWords] = useState<number | null>(null);
  return (
    <Menu.Root onOpenChange={(open) => setWords(open ? getWords() : null)}>
      <Menu.Trigger ref={trigger} className="icon-button journal-day-menu" aria-label={t("markdown.dayMenu")} title={t("markdown.dayMenu")}>
        <MoreHorizontal size={15} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="start" sideOffset={4}>
          <Menu.Popup className="popup">
            <Menu.Item className="popup-item" onClick={() => void copyMarkdown(journalId(date))}>
              {t("markdown.copy")}
            </Menu.Item>
            <Menu.Item className="popup-item" onClick={() => void exportCardMarkdown(journalId(date), date)}>
              {t("markdown.export")}
            </Menu.Item>
            {canExportPdf() && (
              <Menu.Item
                className="popup-item"
                onClick={() => void exportPdf(title, trigger.current?.closest(".journal-day")?.querySelector(".journal-body .ProseMirror, .journal-static") ?? null)}
              >
                {t("print.export")}
              </Menu.Item>
            )}
            {words !== null && (
              <>
                <Menu.Separator className="popup-separator" />
                <div className="popup-label card-menu-summary">
                  {t("card.words", { count: words, formatted: words.toLocaleString(i18n.language) })} · {formatReadingTime(t, words)}
                </div>
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** A day without a mounted editor: its indexed lines, with card links,
 *  block references, tags and web links drawn as in the editor (outline
 *  depth as indentation). A click starts editing; one on a link follows it. */
function ReadOnlyDay({
  day,
  onEdit,
  onOpenCard,
  emptyLabel,
}: {
  day?: JournalDay;
  onEdit: () => void;
  onOpenCard: (id: string, title: string, side: boolean) => void;
  emptyLabel: string;
}) {
  // Linked titles and referenced blocks are looked up; draw again when known.
  const [, redraw] = useState(0);
  useEffect(() => {
    const again = () => redraw((n) => n + 1);
    const offTitles = titleCache.subscribe(again);
    const offBlocks = blockCache.subscribe(again);
    return () => (offTitles(), offBlocks());
  }, []);
  // An index written before lines were kept has only the text.
  const lines: DayLine[] = day?.lines?.length
    ? day.lines
    : (day?.text ? day.text.split("\n") : []).map((line) => {
        const depth = line.length - line.replace(/^\t+/, "").length;
        return { depth, parts: [{ text: line.slice(depth) }] };
      });
  return (
    <div
      className="prose journal-static"
      role="button"
      tabIndex={0}
      onClick={onEdit}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onEdit())}
    >
      {lines.length === 0 ? (
        <p className="journal-empty">{emptyLabel}</p>
      ) : (
        lines.map((line, i) => (
          <div key={i} className="journal-line" style={{ paddingLeft: `${1.1 + (line.depth ?? 0) * 1.4}em` }}>
            <LineParts line={line} onOpenCard={onOpenCard} />
          </div>
        ))
      )}
    </div>
  );
}

function LineParts({ line, onOpenCard }: { line: DayLine; onOpenCard: (id: string, title: string, side: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <>
      {line.parts.map((p, i) => {
        if (p.card !== undefined) {
          const state = cardLinkState(p.card, p.text ?? "");
          const title = state.title || "…";
          return (
            <span
              key={i}
              className={`card-link${state.trashed ? " trashed" : ""}${state.missing ? " missing" : ""}`}
              title={state.trashed ? t("refs.trashedHint") : state.missing ? t("refs.missingHint") : undefined}
              data-card-id={p.card}
              onClick={(e) => {
                e.stopPropagation();
                if (state.missing) {
                  useShell.getState().setNotice(t("refs.missingHint"));
                  return;
                }
                onOpenCard(p.card!, title, toSide(e));
              }}
            >
              {title}
            </span>
          );
        }
        if (p.block !== undefined) {
          const s = blockRefState(p.block);
          return (
            <span
              key={i}
              className={`block-ref${s?.missing ? " missing" : ""}${s?.trashed ? " trashed" : ""}`}
              title={s?.trashed ? t("refs.trashedHint") : s?.missing ? t("refs.missingHint") : undefined}
              onClick={(ev) => {
                ev.stopPropagation();
                if (s?.missing) {
                  useShell.getState().setNotice(t("refs.missingHint"));
                  return;
                }
                if (s?.cardId) openAt(s.cardId, null, p.block!, toSide(ev));
              }}
            >
              {s ? (s.missing ? t("refs.missing") : s.text || t("backlinks.emptyBlock")) : "…"}
            </span>
          );
        }
        if (p.tag !== undefined) {
          const name = p.tag;
          return (
            <span
              key={i}
              className="tag-pill"
              onClick={(e) => {
                e.stopPropagation();
                openTag(name, toSide(e));
              }}
            >
              #{name}
            </span>
          );
        }
        if (p.href !== undefined)
          return (
            <span
              key={i}
              className="journal-href"
              role="link"
              tabIndex={0}
              title={p.href}
              onClick={(e) => {
                e.stopPropagation();
                void backend.openLink(p.href!);
              }}
            >
              {p.text}
            </span>
          );
        return <LineText key={i} text={p.text ?? ""} />;
      })}
    </>
  );
}

/** Tags in text-only lines (`#name`) look and open as in the editor. */
const TAG_IN_TEXT = new RegExp(`(^|[\\s${TAG_AFTER}])#([^${TAG_STOP}]+)`, "g");

function LineText({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(TAG_IN_TEXT)) {
    const start = m.index + m[1].length;
    parts.push(text.slice(at, start));
    const name = m[2];
    parts.push(
      <span
        key={start}
        className="tag-pill"
        onClick={(e) => {
          e.stopPropagation();
          openTag(name, toSide(e));
        }}
      >
        #{name}
      </span>,
    );
    at = start + 1 + name.length;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}
