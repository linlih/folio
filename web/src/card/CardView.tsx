import { Menu } from "@base-ui/react/menu";
import { MoreHorizontal, Trash2 } from "lucide-react";
import { openCardFind, onCardFind, matchCardFindShortcut } from "./find";
import { FindReplaceBar } from "./FindReplaceBar";
import { selectedFindSeed } from "../editor/findReplace";
import { isPinned, setPin, usePins } from "./pins";
import { cardsChanged, moveToTrash } from "./actions";
import { isTemplate, markTemplate, useTemplates } from "./templates";
import { TopicRow } from "./TopicRow";
import { TagRow } from "./TagRow";
import { ClipSource } from "./ClipSource";
import { CardFields } from "./CardFields";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Extension, type Editor } from "@tiptap/core";
import { docs } from "../app";
import { bodyFacts, readMeta, setTitle, type BodyFacts } from "../docs/card";
import type { DocHandle } from "../docs/hub";
import { CardEditor, focusEditor } from "../editor/CardEditor";
import { extractExtension } from "../editor/extract";
import { belowText, continueAtEnd, firstTextblock } from "../editor/outliner/feel";
import { focusedPane, useShell } from "../shell/tabs";
import { Backlinks } from "./Backlinks";
import { CardStatsPill, CardStatsSheet, formatReadingTime, useSelectionStats } from "./CardStats";
import { copyMarkdown, exportCardMarkdown } from "./markdown";
import { downloadCardFiles } from "../editor/assets";
import { backend } from "../platform";
import { usePhone } from "../shell/phone";
import { onReveal, revealIn, takePending } from "./reveal";
import { CardToc, TocSheet, type Heading } from "./Toc";
import { offerToc, setTocSheet, tocSlot, useHeadingTracker, useTocSheetOpen } from "./tocState";
import type { EditorView } from "@tiptap/pm/view";
import { canExportPdf, exportPdf } from "../print/print";
import { TitleChange } from "../ai/ReviewBar";
import "./card.css";

/** Title and body behave as one text (Notion, Heptabase): ↑ on the body's
 *  first line, or Backspace at its very start, goes back to the title. Only
 *  for a plain first paragraph: a first list item or heading has its own
 *  Backspace rules. */
function titleEdge(toTitle: () => void) {
  return Extension.create({
    name: "titleEdge",
    priority: 1000,
    addKeyboardShortcuts() {
      const onFirstLine = (editor: Editor) => {
        const first = firstTextblock(editor.state.doc);
        const { $head, empty } = editor.state.selection;
        return !!first && empty && $head.parent === first.node && first.node.type.name === "paragraph" && $head.depth === 1;
      };
      return {
        ArrowUp: ({ editor }) => {
          if (!onFirstLine(editor) || !editor.view.endOfTextblock("up")) return false;
          toTitle();
          return true;
        },
        Backspace: ({ editor }) => {
          if (!onFirstLine(editor) || editor.state.selection.$head.parentOffset !== 0) return false;
          toTitle();
          return true;
        },
      };
    },
  });
}

/** The card's actions, behind "⋯" at the end of the title line (also in
 *  the card tab's right-click menu). */
export function CardMenu({
  cardId,
  title,
  trashed = false,
  onToc,
  onFind,
  facts,
  onStats,
}: {
  cardId: string;
  title: string;
  trashed?: boolean;
  onToc?: () => void;
  onFind?: () => void;
  facts: BodyFacts | null;
  onStats?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const pinned = usePins((s) => isPinned(s.cards, cardId));
  const template = useTemplates((s) => isTemplate(s.ids, cardId));
  const isPhone = usePhone();
  // Phones download files when they are looked at; this takes a card's
  // all along before going offline (design/attachments.md §5.4).
  const phone = isPhone && backend.kind === "tauri";
  const trigger = useRef<HTMLButtonElement>(null);
  const downloadAll = async () => {
    const h = await docs().open(cardId);
    const n = await downloadCardFiles(JSON.stringify(h.doc.toJSON()));
    useShell.getState().setNotice(n ? t("assets.downloading", { count: n }) : t("assets.allHere"));
  };
  const wordsLabel = facts ? t("card.words", { count: facts.words, formatted: facts.words.toLocaleString(i18n.language) }) : "";
  return (
    <Menu.Root>
      <Menu.Trigger ref={trigger} className="icon-button card-menu" aria-label={t("card.menu")} title={t("card.menu")}>
        <MoreHorizontal size={18} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={4}>
          <Menu.Popup className="popup">
            {(onToc || onFind) && (
              <>
                {onToc && (
                  <Menu.Item className="popup-item" onClick={onToc}>
                    {t("panel.outline")}
                  </Menu.Item>
                )}
                {onFind && (
                  <Menu.Item className="popup-item" onClick={onFind}>
                    {t("find.menu")}
                  </Menu.Item>
                )}
                <Menu.Separator className="popup-separator" />
              </>
            )}
            <Menu.Item className="popup-item" onClick={() => void setPin(cardId, !pinned)}>
              {t(pinned ? "nav.unpin" : "nav.pin")}
            </Menu.Item>
            <Menu.Item className="popup-item" onClick={() => void markTemplate(cardId, !template)}>
              {t(template ? "templates.unmark" : "templates.mark")}
            </Menu.Item>
            <Menu.Item className="popup-item" onClick={() => useShell.getState().setDialog({ kind: "history", cardId })}>
              {t("history.menu")}
            </Menu.Item>
            <Menu.Separator className="popup-separator" />
            <Menu.Item className="popup-item" onClick={() => void copyMarkdown(cardId)}>
              {t("markdown.copy")}
            </Menu.Item>
            <Menu.Item className="popup-item" onClick={() => void exportCardMarkdown(cardId, title)}>
              {t("markdown.export")}
            </Menu.Item>
            {canExportPdf() && (
              <Menu.Item
                className="popup-item"
                onClick={() => void exportPdf(title || t("library.untitled"), trigger.current?.closest(".card-page")?.querySelector(".card-body-area .ProseMirror") ?? null)}
              >
                {t("print.export")}
              </Menu.Item>
            )}
            {phone && (
              <>
                <Menu.Separator className="popup-separator" />
                <Menu.Item className="popup-item" onClick={() => void downloadAll()}>
                  {t("assets.downloadAll")}
                </Menu.Item>
              </>
            )}
            {!trashed && (
              <>
                <Menu.Separator className="popup-separator" />
                <Menu.Item className="popup-item danger" onClick={() => void moveToTrash(cardId, title)}>
                  {t("library.moveToTrash")}
                </Menu.Item>
              </>
            )}
            {facts && (
              <>
                <Menu.Separator className="popup-separator" />
                {isPhone && onStats ? (
                  <Menu.Item className="popup-item card-menu-stats" onClick={onStats}>
                    <span>{t("card.stats")}</span>
                    <span className="card-menu-stats-val">{wordsLabel}</span>
                  </Menu.Item>
                ) : (
                  <div className="popup-label card-menu-summary">
                    {wordsLabel} · {formatReadingTime(t, facts.words)}
                  </div>
                )}
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The card's body facts (headings for TOC and word/structure counts), kept
 *  current once edits settle. */
function useCardFacts(handle: DocHandle | null): BodyFacts | null {
  const [facts, setFacts] = useState<BodyFacts | null>(null);
  useEffect(() => {
    if (!handle) return setFacts(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => setFacts(bodyFacts(handle.doc));
    read();
    const unsubscribe = handle.doc.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(read, 300);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [handle]);
  return facts;
}

/** A card in its own tab: title, then the body. */
export function CardView({ cardId, pane, active = true }: { cardId: string; pane: string; active?: boolean }) {
  const { t } = useTranslation();
  const { open, renameCard } = useShell();
  const inPanel = useShell((s) => s.panelOpen && s.focused === pane && focusedPane(s).active === `card:${cardId}`);
  const [handle, setHandle] = useState<DocHandle | null>(null);
  const [title, setTitleState] = useState("");
  const [createdAt, setCreatedAt] = useState<number | null>(null);
  /** In the trash (here, or moved there on another device while open). */
  const [trashed, setTrashed] = useState(false);
  const editor = useRef<Editor | null>(null);
  const [editorInst, setEditorInst] = useState<Editor | null>(null);
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const phone = usePhone();
  const facts = useCardFacts(handle);
  const headings: Heading[] = facts?.headings ?? [];
  const selection = useSelectionStats(phone ? null : editorInst);
  const [statsOpen, setStatsOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const findOpenRef = useRef(false);
  findOpenRef.current = findOpen;
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [findSeed, setFindSeed] = useState<{ text: string; seq: number } | null>(null);
  const findSeq = useRef(0);
  const [tocLayout, setTocLayout] = useState({ dockedInFlow: false, narrowPad: false });
  const onTocLayout = useCallback((next: { dockedInFlow: boolean; narrowPad: boolean }) => {
    setTocLayout((prev) => (prev.dockedInFlow === next.dockedInFlow && prev.narrowPad === next.narrowPad ? prev : next));
  }, []);
  const showLeftToc = !phone && !!handle && headings.length > 0;
  const tocKey = tocSlot(pane, cardId);
  const tocOpen = useTocSheetOpen(tocKey);
  const tocOffered = headings.length >= 2;
  // The phone's top bar offers it too, reachable anywhere down the card.
  useEffect(() => {
    offerToc(tocKey, tocOffered);
    return () => offerToc(tocKey, false);
  }, [tocKey, tocOffered]);

  // A backlink, search hit or the table of contents asked to show a block
  // of this (open) card.
  useEffect(() => onReveal(pane, cardId, (at) => editor.current && revealIn(editor.current.view, at)), [pane, cardId]);
  // Which heading is being read, for the table of contents.
  useHeadingTracker(pane, cardId, view, root, active);

  const openFind = useCallback((withReplace: boolean) => {
    let seed = "";
    const titleEl = titleRef.current;
    if (titleEl && document.activeElement === titleEl && titleEl.selectionStart !== titleEl.selectionEnd) {
      const slice = titleEl.value.slice(titleEl.selectionStart, titleEl.selectionEnd);
      if (slice && slice.length <= 120 && !slice.includes("\n")) seed = slice;
    } else {
      seed = selectedFindSeed(editor.current);
    }
    findSeq.current += 1;
    setFindSeed({ text: seed, seq: findSeq.current });
    const wasOpen = findOpenRef.current;
    setFindOpen(true);
    if (withReplace) setReplaceOpen(true);
    else if (!wasOpen) setReplaceOpen(false);
  }, []);

  useEffect(() => onCardFind(pane, cardId, openFind), [pane, cardId, openFind]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const kind = matchCardFindShortcut(e);
      if (!kind) return;
      const shell = useShell.getState();
      if (shell.focused !== pane || shell.dialog || shell.searchOpen) return;
      const target = e.target;
      const paneEl = root.current?.closest(".pane");
      if (target instanceof HTMLElement && target !== document.body && target !== document.documentElement) {
        if (!paneEl || !paneEl.contains(target)) return;
      }
      e.preventDefault();
      e.stopPropagation();
      openFind(kind === "replace");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, pane, openFind]);

  const toTitle = () => {
    const el = titleRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  };

  useEffect(() => {
    const hub = docs();
    let cancelled = false;
    let unsubscribe = () => {};
    hub.open(cardId).then((h) => {
      if (cancelled) return;
      setHandle(h);
      const initial = readMeta(h.doc);
      setTitleState(initial.title);
      setCreatedAt(initial.createdAt);
      setTrashed(initial.deletedAt !== null);
      // The title edited elsewhere: the same card in the other pane, or
      // another device.
      unsubscribe = h.doc.subscribe(() => {
        const meta = readMeta(h.doc);
        setTitleState((prev) => (prev === meta.title ? prev : meta.title));
        setCreatedAt((prev) => (prev === meta.createdAt ? prev : meta.createdAt));
        setTrashed(meta.deletedAt !== null);
      });
    }, () => {});
    return () => {
      cancelled = true;
      unsubscribe();
      void hub.release(cardId);
    };
  }, [cardId]);

  function changeTitle(value: string) {
    const clean = value.replace(/\n/g, " ");
    setTitleState(clean);
    if (handle) setTitle(handle.doc, clean);
    renameCard(cardId, clean);
  }

  function titleKeys(e: KeyboardEvent<HTMLTextAreaElement>) {
    const el = e.currentTarget;
    const body = editor.current;
    if (!body || e.nativeEvent.isComposing) return;
    const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
    // The title fits on one line: ↓ anywhere goes to the body.
    const oneLine = el.scrollHeight <= parseFloat(getComputedStyle(el).lineHeight) * 1.5;
    if (e.key === "Enter") {
      e.preventDefault();
      // The text after the cursor becomes the body's first line (Notion).
      const rest = el.value.slice(el.selectionEnd);
      if (rest) {
        changeTitle(el.value.slice(0, el.selectionStart));
        const { schema, doc } = body.state;
        const blank = doc.childCount === 1 && doc.firstChild!.type.name === "paragraph" && doc.firstChild!.content.size === 0;
        // Into the empty first line of a new card, else as a new first line.
        body.view.dispatch(
          blank ? body.state.tr.insertText(rest, 1) : body.state.tr.insert(0, schema.nodes.paragraph.create(null, schema.text(rest))),
        );
      }
      focusEditor(body, "start");
    } else if ((e.key === "ArrowDown" && (atEnd || oneLine)) || (e.key === "ArrowRight" && atEnd)) {
      e.preventDefault();
      focusEditor(body, "start");
    }
  }

  /** A click below the text continues writing at the end. */
  function clickBelow(e: React.MouseEvent) {
    if (!editor.current || !belowText(editor.current, e)) return;
    e.preventDefault();
    continueAtEnd(editor.current, false);
  }

  async function restore() {
    try {
      await backend.restoreCard(cardId);
      await docs().refresh([cardId]);
    } catch (e) {
      useShell.getState().setNotice(t("error.generic", { message: String(e) }));
      return;
    }
    useShell.getState().setNotice(t("trash.restored", { title: title || t("library.untitled") }));
    cardsChanged();
  }

  return (
    <div
      className={`card-stage${showLeftToc && tocLayout.dockedInFlow ? " toc-docked" : ""}${showLeftToc && tocLayout.narrowPad ? " toc-narrow" : ""}`}
    >
      {showLeftToc && <CardToc cardId={cardId} title={title} pane={pane} headings={headings} onLayoutChange={onTocLayout} />}
      <div className="page card-page" ref={root}>
        <FindReplaceBar
          editor={editorInst}
          open={findOpen}
          replaceOpen={replaceOpen}
          seedQuery={findSeed}
          onToggleReplace={setReplaceOpen}
          onClose={() => {
            setFindOpen(false);
            setReplaceOpen(false);
          }}
        />
        {/* Still open, but in the trash: say so, and how to get it back. It
            is not in the library, search or pinned cards until then. */}
        {handle && trashed && (
          <div className="card-trashed" role="status">
            <Trash2 size={15} />
            <span>{t("card.inTrash")}</span>
            <button className="button" onClick={() => void restore()}>
              {t("trash.restore")}
            </button>
          </div>
        )}
        {handle && (
          <div className="card-title-row" data-page-title>
            <textarea
              ref={titleRef}
              className="card-page-title"
              rows={1}
              value={title}
              placeholder={t("card.titlePlaceholder")}
              onChange={(e) => changeTitle(e.target.value)}
              onKeyDown={titleKeys}
              autoFocus={!title}
              spellCheck={false}
            />
            <CardMenu
              cardId={cardId}
              title={title}
              trashed={trashed}
              onToc={tocOffered ? () => setTocSheet(tocKey) : undefined}
              onFind={() => openCardFind(pane, cardId, true)}
              facts={facts}
              onStats={() => setStatsOpen(true)}
            />
          </div>
        )}
        {handle && <TitleChange cardId={cardId} />}
        {handle && (
          <div className="card-classifications">
            <TopicRow handle={handle} />
            <TagRow handle={handle} />
          </div>
        )}
        {handle && <ClipSource handle={handle} />}
        {handle && <CardFields handle={handle} />}
        <div className="card-body-area" onMouseDown={clickBelow}>
          <CardEditor
            docId={cardId}
            placeholder={t("card.bodyPlaceholder")}
            onOpenCard={(id, linkTitle, side) => open({ kind: "card", cardId: id }, linkTitle, side)}
            extensions={(h) => [extractExtension(h), titleEdge(toTitle)]}
            onReady={(e) => {
              editor.current = e;
              setEditorInst(e);
              setView(e.view);
              const at = takePending(pane, cardId);
              if (at) setTimeout(() => revealIn(e.view, at), 50);
            }}
          />
        </div>
        {/* Shown in the details panel instead while it is about this card. */}
        {!inPanel && <Backlinks cardId={cardId} active={active} />}
        {!phone && handle && facts && <CardStatsPill facts={facts} selection={selection} createdAt={createdAt} />}
        {tocOpen && <TocSheet cardId={cardId} title={title} pane={pane} headings={headings} onClose={() => setTocSheet(null)} />}
        {phone && statsOpen && facts && <CardStatsSheet facts={facts} createdAt={createdAt} onClose={() => setStatsOpen(false)} />}
      </div>
    </div>
  );
}
