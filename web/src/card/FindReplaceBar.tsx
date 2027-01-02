import type { Editor } from "@tiptap/core";
import { ChevronDown, ChevronRight, ChevronUp, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  clearFindSearch,
  getFindState,
  replaceAllMatches,
  replaceCurrentMatch,
  setFindSearch,
  stepFindMatch,
  subscribeFindState,
  type FindState,
} from "../editor/findReplace";
import { useShell } from "../shell/tabs";
import { matchCardFindShortcut } from "./find";
import "./find.css";

export interface FindReplaceBarProps {
  editor: Editor | null;
  open: boolean;
  replaceOpen: boolean;
  seedQuery?: { text: string; seq: number } | null;
  onToggleReplace: (open: boolean) => void;
  onClose: () => void;
}

/** Floating find & replace bar for a card editor. */
export function FindReplaceBar({ editor, open, replaceOpen, seedQuery, onToggleReplace, onClose }: FindReplaceBarProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [findState, setFindState] = useState<FindState>(() =>
    editor && !editor.isDestroyed ? getFindState(editor.state) : { query: "", caseSensitive: false, active: -1, matches: [] },
  );
  const findInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const caseRef = useRef(caseSensitive);
  caseRef.current = caseSensitive;
  const lastSeq = useRef(0);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    setFindState(getFindState(editor.state));
    return subscribeFindState(editor, setFindState);
  }, [editor]);

  useEffect(() => {
    if (!open) {
      if (editor && !editor.isDestroyed) clearFindSearch(editor.view);
      return;
    }
    const seeded = seedQuery && seedQuery.seq !== lastSeq.current ? seedQuery.text : "";
    if (seedQuery) lastSeq.current = seedQuery.seq;
    const activeQuery = seeded || queryRef.current;
    if (seeded && seeded !== queryRef.current) {
      setQuery(seeded);
      queryRef.current = seeded;
    }
    if (editor && !editor.isDestroyed && activeQuery) {
      setFindSearch(editor.view, activeQuery, caseRef.current, true);
    }
    const target = !seeded && replaceOpen && activeQuery ? replaceInput.current : findInput.current;
    requestAnimationFrame(() => {
      target?.focus();
      target?.select();
    });
  }, [open, replaceOpen, seedQuery, editor]);

  const applyQuery = (nextQuery: string, nextCase: boolean) => {
    setQuery(nextQuery);
    setCaseSensitive(nextCase);
    if (editor && !editor.isDestroyed) setFindSearch(editor.view, nextQuery, nextCase, true);
  };

  const closeAndFocusEditor = () => {
    onClose();
    if (editor && !editor.isDestroyed) editor.view.focus();
  };

  const step = (dir: 1 | -1) => {
    if (!editor || editor.isDestroyed || findState.matches.length === 0) return;
    stepFindMatch(editor.view, dir);
  };

  const replaceOne = () => {
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    replaceCurrentMatch(editor.view, replacement);
  };

  const replaceAll = () => {
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    const count = replaceAllMatches(editor.view, replacement);
    if (count > 0) useShell.getState().setNotice(t("find.replacedCount", { count }));
  };

  const onKeyDown = (kind: "find" | "replace") => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const shortcut = matchCardFindShortcut(e.nativeEvent);
    if (shortcut === "find") {
      e.preventDefault();
      findInput.current?.focus();
      findInput.current?.select();
      return;
    }
    if (shortcut === "replace") {
      e.preventDefault();
      onToggleReplace(true);
      requestAnimationFrame(() => {
        replaceInput.current?.focus();
        replaceInput.current?.select();
      });
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      closeAndFocusEditor();
      return;
    }
    if (kind === "find") {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === "Enter" || e.key === "F3" || (mod && !e.altKey && e.key.toLowerCase() === "g")) {
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) replaceAll();
      else replaceOne();
    }
  };

  if (!open) return null;

  const total = findState.matches.length;
  const current = total > 0 && findState.active >= 0 ? findState.active + 1 : 0;
  const editable = !!editor && !editor.isDestroyed && editor.isEditable;

  return (
    <div className="find-bar-dock">
      <div className="find-bar" role="region" aria-label={t("find.region")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="find-bar-row">
          <button
            type="button"
            className="icon-button find-toggle-replace"
            aria-expanded={replaceOpen}
            aria-label={t("find.toggleReplace")}
            title={t("find.toggleReplace")}
            onClick={() => onToggleReplace(!replaceOpen)}
          >
            <ChevronRight size={15} />
          </button>
          <div className="find-input-wrap">
            <input
              ref={findInput}
              type="text"
              value={query}
              placeholder={t("find.findPlaceholder")}
              aria-label={t("find.findPlaceholder")}
              onChange={(e) => applyQuery(e.target.value, caseSensitive)}
              onKeyDown={onKeyDown("find")}
              spellCheck={false}
            />
            {query && (
              <span className={`find-count${total === 0 ? " empty" : ""}`} aria-live="polite">
                {total === 0 ? t("find.noResults") : `${current} / ${total}`}
              </span>
            )}
            <button
              type="button"
              className="find-case"
              aria-pressed={caseSensitive}
              aria-label={t("find.matchCase")}
              title={t("find.matchCase")}
              onClick={() => applyQuery(query, !caseSensitive)}
            >
              Aa
            </button>
          </div>
          <button
            type="button"
            className="icon-button find-nav-btn"
            disabled={total === 0}
            aria-label={t("find.prev")}
            title={t("find.prev")}
            onClick={() => step(-1)}
          >
            <ChevronUp size={15} />
          </button>
          <button
            type="button"
            className="icon-button find-nav-btn"
            disabled={total === 0}
            aria-label={t("find.next")}
            title={t("find.next")}
            onClick={() => step(1)}
          >
            <ChevronDown size={15} />
          </button>
          <button
            type="button"
            className="icon-button find-nav-btn"
            aria-label={t("find.close")}
            title={t("find.close")}
            onClick={closeAndFocusEditor}
          >
            <X size={15} />
          </button>
        </div>
        {replaceOpen && (
          <div className="find-bar-row replace">
            <input
              ref={replaceInput}
              type="text"
              className="find-replace-input"
              value={replacement}
              placeholder={t("find.replacePlaceholder")}
              aria-label={t("find.replacePlaceholder")}
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={onKeyDown("replace")}
              spellCheck={false}
            />
            <button type="button" className="button find-act-btn" disabled={!editable || total === 0} onClick={replaceOne}>
              {t("find.replace")}
            </button>
            <button type="button" className="button find-act-btn" disabled={!editable || total === 0} onClick={replaceAll}>
              {t("find.replaceAll")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
