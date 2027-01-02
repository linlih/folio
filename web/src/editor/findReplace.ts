// In-card find and replace (ProseMirror plugin + decoration + replacement
// helpers). Searches contiguous inline text runs inside every textblock so
// inline atoms (card links, block refs, tags, math) are never matched across
// or overwritten.

import { Extension, type Editor } from "@tiptap/core";
import type { Mark, Node as PmNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { findItem, focusedBid, focusKey } from "./outliner/focus";

export interface FindMatch {
  from: number;
  to: number;
}

export interface FindState {
  query: string;
  caseSensitive: boolean;
  active: number;
  matches: FindMatch[];
}

const EMPTY: FindState = { query: "", caseSensitive: false, active: -1, matches: [] };

type FindMeta =
  | { type: "search"; query: string; caseSensitive: boolean }
  | { type: "active"; index: number }
  | { type: "clear" };

export const findReplaceKey = new PluginKey<FindState>("findReplace");
const findAfterPosMeta = new PluginKey<number>("findReplaceAfterPos");

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Finds non-overlapping literal matches of `query` in contiguous text runs
 *  across all textblocks (paragraphs, headings, code blocks, lists, callouts,
 *  tables). Never crosses inline atom boundaries (`cardLink`, `blockRef`,
 *  `tag`, `inlineMath`, `hardBreak`). */
export function findMatches(doc: PmNode, query: string, caseSensitive: boolean): FindMatch[] {
  if (!query) return [];
  const matches: FindMatch[] = [];
  const re = new RegExp(escapeRegExp(query), caseSensitive ? "g" : "gi");

  const scanRun = (runStart: number, runText: string) => {
    if (!runText) return;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(runText)) !== null) {
      if (m[0].length === 0) break;
      matches.push({ from: runStart + m.index, to: runStart + m.index + m[0].length });
    }
  };

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let runStart = pos + 1;
    let runText = "";
    let offset = pos + 1;
    node.content.forEach((child) => {
      if (child.isText && child.text) {
        if (!runText) runStart = offset;
        runText += child.text;
      } else {
        scanRun(runStart, runText);
        runText = "";
      }
      offset += child.nodeSize;
    });
    scanRun(runStart, runText);
    return false;
  });

  return matches;
}

function firstAtOrAfter(matches: readonly FindMatch[], pos: number): number {
  if (matches.length === 0) return -1;
  const idx = matches.findIndex((m) => m.from >= pos);
  return idx >= 0 ? idx : 0;
}

function unfoldAndFocus(tr: Transaction, state: EditorState, pos: number) {
  const $pos = state.doc.resolve(pos);
  for (let d = 1; d <= $pos.depth; d++) {
    if ($pos.node(d).attrs.collapsed) tr.setNodeAttribute($pos.before(d), "collapsed", false);
  }
  const zoom = focusedBid(state);
  if (zoom) {
    const root = findItem(state.doc, zoom);
    const inside = root !== null && pos > root && pos < root + state.doc.nodeAt(root)!.nodeSize;
    if (!inside) tr.setMeta(focusKey, { bid: null });
  }
}

function marksAtMatchStart(doc: PmNode, from: number): readonly Mark[] {
  const $from = doc.resolve(from);
  if ($from.parent.type.spec.code) return [];
  return $from.nodeAfter?.isText ? $from.nodeAfter.marks : $from.marks();
}

function normalizeReplacement(doc: PmNode, pos: number, replacement: string): string {
  const $pos = doc.resolve(pos);
  return $pos.parent.type.spec.code ? replacement : replacement.replace(/\r?\n/g, " ");
}

function applyReplacement(tr: Transaction, doc: PmNode, match: FindMatch, replacement: string): string {
  const text = normalizeReplacement(doc, match.from, replacement);
  if (text.length === 0) {
    tr.delete(match.from, match.to);
  } else {
    const marks = marksAtMatchStart(doc, match.from);
    tr.replaceWith(match.from, match.to, doc.type.schema.text(text, marks));
  }
  return text;
}

function scrollMatchIntoView(view: EditorView, match: FindMatch) {
  const run = () => {
    if (view.isDestroyed) return;
    const active = view.dom.querySelector<HTMLElement>(".folio-find-match.active");
    if (active) {
      active.scrollIntoView?.({ block: "center", behavior: "smooth" });
      return;
    }
    const { node } = view.domAtPos(Math.min(match.from, view.state.doc.content.size));
    const el = node instanceof HTMLElement ? node : node.parentElement;
    el?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else run();
}

export function getFindState(state: EditorState): FindState {
  return findReplaceKey.getState(state) ?? EMPTY;
}

export function subscribeFindState(editor: Editor, onChange: (state: FindState) => void): () => void {
  let prev = getFindState(editor.state);
  const handle = () => {
    const next = getFindState(editor.state);
    if (next === prev) return;
    prev = next;
    onChange(next);
  };
  editor.on("transaction", handle);
  return () => void editor.off("transaction", handle);
}

/** Updates the active search query and case mode, selecting and scrolling to
 *  the nearest forward match without stealing DOM focus from the search box. */
export function setFindSearch(view: EditorView, query: string, caseSensitive: boolean, reveal = true): FindState {
  const prev = getFindState(view.state);
  if (prev.query !== query || prev.caseSensitive !== caseSensitive) {
    const tr = view.state.tr.setMeta(findReplaceKey, { type: "search", query, caseSensitive } satisfies FindMeta).setMeta("addToHistory", false);
    view.dispatch(tr);
  }
  const next = getFindState(view.state);
  if (reveal && next.active >= 0) revealMatch(view, next.matches[next.active], next.active);
  return getFindState(view.state);
}

export function clearFindSearch(view: EditorView): void {
  const prev = getFindState(view.state);
  if (!prev.query && prev.matches.length === 0) return;
  view.dispatch(view.state.tr.setMeta(findReplaceKey, { type: "clear" } satisfies FindMeta).setMeta("addToHistory", false));
}

export function revealMatch(view: EditorView, match: FindMatch, index: number): void {
  const tr = view.state.tr.setMeta(findReplaceKey, { type: "active", index } satisfies FindMeta).setMeta("addToHistory", false);
  unfoldAndFocus(tr, view.state, match.from);
  tr.setSelection(TextSelection.create(tr.doc, match.from, match.to));
  view.dispatch(tr);
  scrollMatchIntoView(view, match);
}

export function stepFindMatch(view: EditorView, dir: 1 | -1): number {
  const st = getFindState(view.state);
  if (st.matches.length === 0) return -1;
  const nextIndex = st.active < 0 ? 0 : (st.active + dir + st.matches.length) % st.matches.length;
  revealMatch(view, st.matches[nextIndex], nextIndex);
  return nextIndex;
}

/** Replaces the currently active match and advances to the next match after the
 *  replaced text (preventing infinite loops when `replacement` contains `query`). */
export function replaceCurrentMatch(view: EditorView, replacement: string): boolean {
  if (!view.editable) return false;
  const st = getFindState(view.state);
  if (st.active < 0 || st.active >= st.matches.length) return false;
  const match = st.matches[st.active];
  const tr = view.state.tr;
  unfoldAndFocus(tr, view.state, match.from);
  const inserted = applyReplacement(tr, view.state.doc, match, replacement);
  const afterPos = match.from + inserted.length;
  tr.setMeta(findAfterPosMeta, afterPos);
  tr.setSelection(TextSelection.create(tr.doc, match.from, afterPos));
  view.dispatch(tr);
  const next = getFindState(view.state);
  if (next.active >= 0) revealMatch(view, next.matches[next.active], next.active);
  return true;
}

/** Replaces all matches in a single atomic transaction (one Loro commit and
 *  one undo step). Returns the number of occurrences replaced. */
export function replaceAllMatches(view: EditorView, replacement: string): number {
  if (!view.editable) return 0;
  const st = getFindState(view.state);
  if (st.matches.length === 0) return 0;
  const count = st.matches.length;
  const tr = view.state.tr;
  for (let i = st.matches.length - 1; i >= 0; i--) {
    applyReplacement(tr, view.state.doc, st.matches[i], replacement);
  }
  tr.setMeta(findAfterPosMeta, 0);
  view.dispatch(tr);
  return count;
}

/** Single-line non-empty selection inside the editor to prefill Cmd+F. */
export function selectedFindSeed(editor: Editor | null): string {
  if (!editor || editor.isDestroyed) return "";
  const { from, to, empty } = editor.state.selection;
  if (empty) return "";
  const text = editor.state.doc.textBetween(from, to, "\n", "");
  if (!text || text.length > 120 || text.includes("\n")) return "";
  return text;
}

export const FindReplace = Extension.create({
  name: "findReplace",
  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findReplaceKey,
        state: {
          init: () => EMPTY,
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(findReplaceKey) as FindMeta | undefined;
            if (meta?.type === "clear") {
              return prev.query === "" && prev.matches.length === 0 ? prev : { query: "", caseSensitive: prev.caseSensitive, active: -1, matches: [] };
            }
            if (meta?.type === "search") {
              if (!meta.query) return { query: "", caseSensitive: meta.caseSensitive, active: -1, matches: [] };
              const matches = findMatches(newState.doc, meta.query, meta.caseSensitive);
              return { query: meta.query, caseSensitive: meta.caseSensitive, active: firstAtOrAfter(matches, newState.selection.from), matches };
            }
            if (meta?.type === "active") {
              if (prev.matches.length === 0) return prev.active === -1 ? prev : { ...prev, active: -1 };
              const clamped = ((meta.index % prev.matches.length) + prev.matches.length) % prev.matches.length;
              return clamped === prev.active ? prev : { ...prev, active: clamped };
            }
            if (tr.docChanged && prev.query) {
              const matches = findMatches(newState.doc, prev.query, prev.caseSensitive);
              const afterPos = tr.getMeta(findAfterPosMeta) as number | undefined;
              let active = -1;
              if (matches.length > 0) {
                if (typeof afterPos === "number") {
                  active = firstAtOrAfter(matches, afterPos);
                } else {
                  const prevMatch = prev.active >= 0 ? prev.matches[prev.active] : undefined;
                  const mapped = prevMatch ? tr.mapping.map(prevMatch.from) : newState.selection.from;
                  active = firstAtOrAfter(matches, mapped);
                }
              }
              return { ...prev, active, matches };
            }
            return prev;
          },
        },
        props: {
          decorations(state) {
            const st = findReplaceKey.getState(state);
            if (!st || st.matches.length === 0) return DecorationSet.empty;
            const decos = st.matches.map((m, i) =>
              Decoration.inline(m.from, m.to, { class: i === st.active ? "folio-find-match active" : "folio-find-match" }),
            );
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});
