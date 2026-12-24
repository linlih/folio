// Pasting a bare web URL turns it into a titled link ([title](url)):
// inserts the clickable URL immediately so typing is never blocked, then
// fetches the page title in the background and replaces the link label in place.

import { Extension } from "@tiptap/core";
import type { MarkType, Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import i18n from "../i18n";
import { backend } from "../platform";
import { isBindTx } from "./binding";
import type { RemoteTxPredicate } from "./blockId";
import { isPlainPaste, PLAIN_PASTE_META } from "./outliner/paste";

export const PASTE_LINK_TITLE_SETTING = "editor.pasteLinkTitle";
const FETCH_TIMEOUT_MS = 12_000;
const CACHE_LIMIT = 200;

let linkPasteEnabled = true;
const titleCache = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

export const isLinkPasteEnabled = () => linkPasteEnabled;

export async function loadLinkPasteSetting(): Promise<boolean> {
  try {
    const v = await backend.getLocalSetting<boolean>(PASTE_LINK_TITLE_SETTING);
    linkPasteEnabled = v !== false;
  } catch {
    linkPasteEnabled = true;
  }
  return linkPasteEnabled;
}

export function setLinkPasteEnabled(enabled: boolean) {
  linkPasteEnabled = enabled;
  void backend.setLocalSetting(PASTE_LINK_TITLE_SETTING, enabled).catch(() => {});
}

export function clearLinkTitleCache() {
  titleCache.clear();
  inFlight.clear();
}

/** Single http(s) URL without whitespace, or null. */
export function parsePastedUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!/^https?:\/\/[^\s<>"'“”‘’]+$/i.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

function firstUriFromList(uriList: string): string {
  for (const raw of uriList.split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith("#")) return line;
  }
  return "";
}

function clipboardText(data: DataTransfer | null | undefined, fallback = ""): string {
  if (!data) return fallback;
  const plain = data.getData("text/plain");
  if (plain) return plain;
  const uriList = firstUriFromList(data.getData("text/uri-list") ?? "");
  if (uriList) return uriList;
  return data.getData("URL") || fallback;
}

/** True when clipboard HTML already holds a titled anchor for `url`
 *  (e.g. "Copy link" from a webpage, where we should keep that label). */
export function hasTitledHtmlLink(html: string, url: string): boolean {
  if (!html || typeof DOMParser === "undefined") return false;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const normUrl = url.trim().replace(/\/+$/, "");
  for (const a of doc.querySelectorAll("a[href]")) {
    const label = a.textContent?.trim() ?? "";
    if (!label) continue;
    if (label.replace(/\/+$/, "") !== normUrl) return true;
  }
  return false;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

function rememberTitle(url: string, title: string) {
  if (titleCache.size >= CACHE_LIMIT) {
    const oldest = titleCache.keys().next().value;
    if (oldest !== undefined) titleCache.delete(oldest);
  }
  titleCache.set(url, title);
}

export function fetchPageTitle(url: string): Promise<string | null> {
  const cached = titleCache.get(url);
  if (cached) return Promise.resolve(cached);
  const existing = inFlight.get(url);
  if (existing) return existing;
  const host = hostOf(url);
  const req = Promise.race([
    backend.clipPreview(url).catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), FETCH_TIMEOUT_MS)),
  ])
    .then((res) => {
      if (!res?.fetched) return null;
      const title = res.title.trim();
      if (!title || title === url || title.toLowerCase() === host) return null;
      rememberTitle(url, title);
      return title;
    })
    .finally(() => {
      inFlight.delete(url);
    });
  inFlight.set(url, req);
  return req;
}

interface PendingLink {
  id: string;
  url: string;
  from: number;
  to: number;
}

type LinkPasteMeta = { add: PendingLink } | { done: string };

const LINK_PASTE_KEY = new PluginKey<PendingLink[]>("linkTitlePaste");

let pendingSeq = 0;

function hasLinkHref(doc: PMNode, from: number, to: number, linkType: MarkType, href: string): boolean {
  let matched = true;
  doc.nodesBetween(from, to, (node) => {
    if (!node.isText) return;
    if (!node.marks.some((m) => m.type === linkType && m.attrs.href === href)) matched = false;
  });
  return matched;
}

function canUpgradeAt(state: EditorState, pos: number): boolean {
  if (!linkPasteEnabled) return false;
  const linkType = state.schema.marks.link;
  if (!linkType) return false;
  const $pos = state.doc.resolve(pos);
  if (!$pos.parent.isTextblock || $pos.parent.type.spec.code) return false;
  if ($pos.parent.type.name === "mathInline" || $pos.parent.type.name === "blockMath") return false;
  if ($pos.marks().some((m) => m.type === linkType)) return false;
  return true;
}

function canUpgradeLink(state: EditorState): boolean {
  if (!state.selection.empty) return false;
  return canUpgradeAt(state, state.selection.from);
}

function scheduleTitleFetch(view: EditorView, id: string, url: string) {
  void fetchPageTitle(url).then((title) => {
    if (view.isDestroyed) return;
    const items = LINK_PASTE_KEY.getState(view.state) ?? [];
    const item = items.find((p) => p.id === id);
    if (!item) return;
    const clearTr = view.state.tr.setMeta(LINK_PASTE_KEY, { done: id } satisfies LinkPasteMeta);
    const linkType = view.state.schema.marks.link;
    if (title && linkType && view.state.doc.textBetween(item.from, item.to) === item.url && hasLinkHref(view.state.doc, item.from, item.to, linkType, item.url)) {
      const mark = linkType.create({ href: item.url });
      clearTr.replaceWith(item.from, item.to, view.state.schema.text(title, [mark]));
      if (view.state.selection.empty && view.state.selection.from === item.to) {
        clearTr.setStoredMarks([]);
      }
    }
    view.dispatch(clearTr);
  });
}

function insertUpgradedLink(view: EditorView, url: string): boolean {
  const { state } = view;
  const linkMark = state.schema.marks.link.create({ href: url });
  const cached = titleCache.get(url);
  const shown = cached ?? url;
  const from = state.selection.from;
  const tr = state.tr.replaceSelectionWith(state.schema.text(shown, [linkMark]), false);
  const insertEnd = tr.mapping.map(from, 1);
  const insertFrom = insertEnd - shown.length;
  tr.setSelection(TextSelection.create(tr.doc, insertEnd)).setStoredMarks([]).scrollIntoView();

  if (!cached) {
    const id = `lp-${++pendingSeq}`;
    tr.setMeta(LINK_PASTE_KEY, { add: { id, url, from: insertFrom, to: insertEnd } } satisfies LinkPasteMeta);
    view.dispatch(tr);
    return true;
  }

  view.dispatch(tr);
  return true;
}

/** Finds a single-step local bulk insertion of a bare URL (such as mobile
 *  keyboard clipboard chips or Android InputConnection commits that bypass paste). */
function detectBulkUrlInsertion(
  trs: readonly Transaction[],
  newState: EditorState,
  isRemote: RemoteTxPredicate,
): { url: string; from: number; to: number } | null {
  if (!linkPasteEnabled || isPlainPaste() || trs.length !== 1) return null;
  const tr = trs[0];
  if (!tr.docChanged || isRemote(tr) || isBindTx(tr)) return null;
  if (tr.getMeta(LINK_PASTE_KEY) || tr.getMeta(PLAIN_PASTE_META) || tr.getMeta("history$") || tr.getMeta("pasteIds")) return null;
  if (tr.steps.length !== 1) return null;
  const step = tr.steps[0];
  if (!(step instanceof ReplaceStep) || step.from !== step.to || step.slice.size === 0) return null;
  const inserted = step.slice.content.textBetween(0, step.slice.content.size, "\n", "\n");
  if (inserted.includes("\n")) return null;
  const url = parsePastedUrl(inserted);
  if (!url) return null;
  const lead = inserted.length - inserted.trimStart().length;
  const from = step.from + lead;
  const to = from + url.length;
  if (to > newState.doc.content.size || newState.doc.textBetween(from, to) !== url) return null;
  const $from = newState.doc.resolve(from);
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  if ($from.parent.type.name === "mathInline" || $from.parent.type.name === "blockMath") return null;
  // Do not alter `[label](url)` Markdown links while being typed or edited.
  if ($from.parent.textBetween(Math.max(0, $from.parentOffset - 2), $from.parentOffset) === "](") return null;
  const linkType = newState.schema.marks.link;
  if (!linkType) return null;
  let alreadyTitled = false;
  newState.doc.nodesBetween(from, to, (node) => {
    if (!node.isText) return;
    for (const m of node.marks) {
      if (m.type === linkType && m.attrs.href !== url) alreadyTitled = true;
    }
  });
  if (alreadyTitled) return null;
  return { url, from, to };
}

export const LinkTitlePaste = Extension.create<{ isRemote: RemoteTxPredicate }>({
  name: "linkTitlePaste",
  priority: 150,
  addOptions() {
    return { isRemote: () => false };
  },
  addProseMirrorPlugins() {
    const startedFetches = new Set<string>();
    const { isRemote } = this.options;
    return [
      new Plugin<PendingLink[]>({
        key: LINK_PASTE_KEY,
        state: {
          init: () => [],
          apply(tr, prev, _oldState, newState) {
            const linkType = newState.schema.marks.link;
            let next: PendingLink[] = [];
            for (const item of prev) {
              const from = tr.mapping.map(item.from, 1);
              const to = tr.mapping.map(item.to, -1);
              if (from < to && linkType && newState.doc.textBetween(from, to) === item.url && hasLinkHref(newState.doc, from, to, linkType, item.url)) {
                next.push({ ...item, from, to });
              }
            }
            const meta = tr.getMeta(LINK_PASTE_KEY) as LinkPasteMeta | undefined;
            if (meta && "add" in meta) next.push(meta.add);
            if (meta && "done" in meta) next = next.filter((p) => p.id !== meta.done);
            return next;
          },
        },
        appendTransaction(trs, _oldState, newState) {
          const hit = detectBulkUrlInsertion(trs, newState, isRemote);
          if (!hit) return null;
          const linkMark = newState.schema.marks.link.create({ href: hit.url });
          const cached = titleCache.get(hit.url);
          const tr = newState.tr;
          if (cached) {
            tr.replaceWith(hit.from, hit.to, newState.schema.text(cached, [linkMark]));
            const end = hit.from + cached.length;
            if (newState.selection.empty && newState.selection.from === hit.to) {
              tr.setSelection(TextSelection.create(tr.doc, end)).setStoredMarks([]);
            }
            tr.setMeta(LINK_PASTE_KEY, { done: "" } satisfies LinkPasteMeta);
            return tr;
          }
          const id = `lp-${++pendingSeq}`;
          tr.addMark(hit.from, hit.to, linkMark);
          if (newState.selection.empty && newState.selection.from === hit.to) {
            tr.setStoredMarks([]);
          }
          tr.setMeta(LINK_PASTE_KEY, { add: { id, url: hit.url, from: hit.from, to: hit.to } } satisfies LinkPasteMeta);
          return tr;
        },
        view(editorView) {
          const triggerNew = (state: EditorState) => {
            for (const item of LINK_PASTE_KEY.getState(state) ?? []) {
              if (startedFetches.has(item.id)) continue;
              startedFetches.add(item.id);
              scheduleTitleFetch(editorView, item.id, item.url);
            }
          };
          return {
            update(view) {
              triggerNew(view.state);
            },
          };
        },
        props: {
          decorations(state) {
            const items = LINK_PASTE_KEY.getState(state) ?? [];
            if (!items.length) return DecorationSet.empty;
            const hint = i18n.t("linkPaste.fetching");
            return DecorationSet.create(
              state.doc,
              items.map((p) => Decoration.inline(p.from, p.to, { class: "link-fetching", title: hint })),
            );
          },
          handleDOMEvents: {
            beforeinput(view, event) {
              const e = event as InputEvent;
              if (e.inputType !== "insertFromPaste" && e.inputType !== "insertReplacementText") return false;
              if (isPlainPaste()) return false;
              const text = clipboardText(e.dataTransfer, e.data ?? "");
              const html = e.dataTransfer?.getData("text/html") ?? "";
              const url = parsePastedUrl(text);
              if (!url || !canUpgradeLink(view.state) || hasTitledHtmlLink(html, url)) return false;
              e.preventDefault();
              return insertUpgradedLink(view, url);
            },
          },
          handleTextInput(view, from, to, text) {
            if (from !== to || isPlainPaste()) return false;
            const url = parsePastedUrl(text);
            if (!url || !canUpgradeLink(view.state)) return false;
            const $from = view.state.selection.$from;
            if ($from.parent.textBetween(Math.max(0, $from.parentOffset - 2), $from.parentOffset) === "](") return false;
            return insertUpgradedLink(view, url);
          },
          handlePaste(view, event) {
            if (event.clipboardData?.files?.length) return false;
            const text = clipboardText(event.clipboardData);
            const html = event.clipboardData?.getData("text/html") ?? "";
            const url = parsePastedUrl(text);
            if (!url) return false;
            if (isPlainPaste()) return false;
            if (!canUpgradeLink(view.state) || hasTitledHtmlLink(html, url)) return false;
            return insertUpgradedLink(view, url);
          },
        },
      }),
    ];
  },
});
