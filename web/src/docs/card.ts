// The card document layout, mirroring crates/folio-core/src/card.rs (§4.2).
// Both sides must agree on these names; the Rust tests and test/card.test.ts
// pin the shared behaviour.

import { LoroMap, LoroMovableList, LoroText, type LoroDoc, type LoroTreeNode, type TreeID } from "loro-crdt";
import { APP_EDIT_ORIGIN } from "../vendor/loro-prosemirror";
import { bodyTree } from "../vendor/loro-prosemirror/tree";
import type { DayLine, DayPart } from "../bindings/commands";
import { newBid } from "./ids";
import { countWords } from "./words";

export const META = "meta";

type Json = { nodeName?: string; attributes?: Record<string, unknown>; children?: unknown[] } | string;
type TreeJson = { meta: Record<string, unknown>; children: TreeJson[] };

/** The body as one JSON tree `{nodeName, attributes, children}` (layout 3
 *  read into the shape layout 2 stored, §4.5 rule 4): a text block's
 *  children are its inline content, a container's its child blocks. */
export function bodyJson(doc: LoroDoc): Json {
  const convert = (n: TreeJson): Json => {
    const { nodeName, attributes, children } = n.meta as { nodeName?: string; attributes?: Record<string, unknown>; children?: unknown[] };
    return { nodeName, attributes: attributes ?? {}, children: Array.isArray(children) ? children : n.children.map(convert) };
  };
  return { nodeName: "doc", attributes: {}, children: (bodyTree(doc).toJSON() as TreeJson[]).map(convert) };
}

export type CardKind = "note" | "journal";
export type EditorMode = "document" | "outline";

/** Origins of edits that are not the user's editing and must not be undone. */
export const META_ORIGIN = "meta:";

/** A tag renamed everywhere (tags/rename.ts): open editors show it, and
 *  Mod+Z in one card does not take it back there alone. */
export const TAG_RENAME_ORIGIN = `${APP_EDIT_ORIGIN}tag`;

export interface CardMeta {
  kind: CardKind;
  title: string;
  editorMode: EditorMode;
  createdAt: number | null;
  deletedAt: number | null;
  /** Pinned to the sidebar since. */
  pinnedAt: number | null;
  /** "human", "ai:<model>" or "import:<source>" (§0.3 provenance). */
  source: string;
  /** In the inbox since (design/inbox-and-tags.md §2). */
  inboxAt: number | null;
  /** Collected in the inbox at, and dealt with since (a clip dealt with
   *  before this was kept: when its card was made). */
  inboxFrom: number | null;
  /** Dealt with and kept under 已整理 since, out of the card library. */
  archivedAt: number | null;
  /** The link it keeps, when it is a clipped one. */
  clip: Clip | null;
}

/** A clipped link: the page's own summary, never the page. Same fields as
 *  `folio_core::card::Clip`, stored flat in `meta` as `clip_*`. */
export interface Clip {
  url: string;
  site: string;
  excerpt: string;
  author: string;
}

/** Writes the card's metadata. Safe on two devices at once for the same
 *  document: blocks live in one tree that both devices add to (§4.5). */
export function initCard(doc: LoroDoc, kind: CardKind, title: string, now: number, source = "human") {
  const meta = doc.getMap(META);
  meta.set("kind", kind);
  meta.set("title", title);
  meta.set("editor_mode", kind === "journal" ? "outline" : "document");
  meta.set("created_at", now);
  meta.set("source", source);
  doc.commit({ origin: `${META_ORIGIN}init` });
}

export function readMeta(doc: LoroDoc): CardMeta {
  const m = doc.getMap(META);
  const str = (k: string) => (typeof m.get(k) === "string" ? (m.get(k) as string) : "");
  const num = (k: string) => (typeof m.get(k) === "number" ? (m.get(k) as number) : null);
  return {
    kind: str("kind") === "journal" ? "journal" : "note",
    title: str("title"),
    editorMode: str("editor_mode") === "outline" ? "outline" : "document",
    createdAt: num("created_at"),
    deletedAt: num("deleted_at"),
    pinnedAt: num("pinned_at"),
    source: str("source") || "human",
    inboxAt: num("inbox_at"),
    inboxFrom: num("inbox_from") ?? (str("clip_url") && num("inbox_at") === null ? num("created_at") : null),
    archivedAt: num("archived_at"),
    clip: str("clip_url") ? { url: str("clip_url"), site: str("clip_site"), excerpt: str("clip_excerpt"), author: str("clip_author") } : null,
  };
}

/** Puts a link on a new card and the card in the inbox (made once, by one
 *  device). Same as `folio_core::card::set_clip`. */
export function setClip(doc: LoroDoc, clip: Clip, inboxAt: number) {
  const meta = doc.getMap(META);
  for (const k of ["url", "site", "excerpt", "author"] as const) if (clip[k]) meta.set(`clip_${k}`, clip[k]);
  meta.set("inbox_at", inboxAt);
  doc.commit({ origin: `${META_ORIGIN}clip` });
}

/** Where a card from the inbox stands (design/inbox-and-tags.md §2):
 *  waiting in it, dealt with and kept under 已整理 (out of the card
 *  library), or a card in the library. */
export type InboxPlace = "inbox" | "archived" | "library";

/** Moves the card there at `now`; leaving the inbox keeps when it was
 *  collected as `inbox_from` (the first time only), and going back puts it
 *  where it was collected, not at the top. Same as
 *  `folio_core::card::set_inbox_place`. */
export function setInboxPlace(doc: LoroDoc, place: InboxPlace, now: number) {
  const meta = doc.getMap(META);
  if (place === "inbox") {
    const from = meta.get("inbox_from");
    if (meta.get("inbox_at") === undefined) meta.set("inbox_at", typeof from === "number" ? from : now);
  } else {
    const was = meta.get("inbox_at");
    if (typeof was === "number" && meta.get("inbox_from") === undefined) meta.set("inbox_from", was);
    if (meta.get("inbox_at") !== undefined) meta.delete("inbox_at");
  }
  if (place === "archived") meta.set("archived_at", now);
  else if (meta.get("archived_at") !== undefined) meta.delete("archived_at");
  doc.commit({ origin: `${META_ORIGIN}inbox` });
}

/** A database field's value (design/inbox-and-tags.md §3). */
export type PropValue = string | number | boolean | string[] | null;

/** `meta.props`: a mergeable map from field id to value, so two devices
 *  filling different fields keep both. Same as `folio_core::card::CARD_PROPS`. */
const CARD_PROPS = "props";

export function readProps(doc: LoroDoc): Record<string, PropValue> {
  const m = doc.getMap(META).get(CARD_PROPS);
  return m instanceof LoroMap ? (m.toJSON() as Record<string, PropValue>) : {};
}

/** Sets a field; null or "" clears it. */
export function setProp(doc: LoroDoc, field: string, value: PropValue) {
  const m = doc.getMap(META).ensureMergeableMap(CARD_PROPS);
  if (value === null || value === "" || (Array.isArray(value) && value.length === 0)) m.delete(field);
  else m.set(field, value);
  doc.commit({ origin: `${META_ORIGIN}props` });
}

export function setTitle(doc: LoroDoc, title: string) {
  doc.getMap(META).set("title", title);
  doc.commit({ origin: `${META_ORIGIN}title` });
}

export function setDeleted(doc: LoroDoc, at: number | null) {
  const meta = doc.getMap(META);
  if (at === null) meta.delete("deleted_at");
  else meta.set("deleted_at", at);
  doc.commit({ origin: `${META_ORIGIN}trash` });
}

export function setPinned(doc: LoroDoc, at: number | null) {
  const meta = doc.getMap(META);
  if (at === null) meta.delete("pinned_at");
  else meta.set("pinned_at", at);
  doc.commit({ origin: `${META_ORIGIN}pin` });
}

/** The card's topics (§4.7): `meta.topics`, a mergeable map from a topic's
 *  id to when the card was added. Same as `folio_core::card::*_card_topic`. */
const CARD_TOPICS = "topics";

export function readCardTopics(doc: LoroDoc): string[] {
  const m = doc.getMap(META).get(CARD_TOPICS);
  return m instanceof LoroMap ? m.keys().sort() : [];
}

export function addCardTopic(doc: LoroDoc, topic: string, now = Date.now()) {
  doc.getMap(META).ensureMergeableMap(CARD_TOPICS).set(topic, now);
  doc.commit({ origin: `${META_ORIGIN}topic` });
}

export function removeCardTopic(doc: LoroDoc, topic: string) {
  doc.getMap(META).ensureMergeableMap(CARD_TOPICS).delete(topic);
  doc.commit({ origin: `${META_ORIGIN}topic` });
}

/** Card-level header tags: `meta.tags`, a mergeable map from lowercase key
 *  to display name (mirrors `folio_core::card::CARD_TAGS`). */
const CARD_TAGS = "tags";

export const cleanTag = (name: string) => name.trim().replace(/^#+/, "").trim();
export const tagKeyOf = (name: string) => cleanTag(name).toLowerCase();

export function readCardTags(doc: LoroDoc): string[] {
  const m = doc.getMap(META).get(CARD_TAGS);
  if (!(m instanceof LoroMap)) return [];
  const pairs: [string, string][] = [];
  for (const k of m.keys()) {
    const v = m.get(k);
    if (typeof v !== "string") continue;
    const clean = cleanTag(v);
    if (clean) pairs.push([k, clean]);
  }
  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return pairs.map(([, v]) => v);
}

export function addCardTag(doc: LoroDoc, name: string) {
  const clean = cleanTag(name);
  const key = clean.toLowerCase();
  if (!key) return;
  doc.getMap(META).ensureMergeableMap(CARD_TAGS).set(key, clean);
  doc.commit({ origin: `${META_ORIGIN}tag` });
}

export function removeCardTag(doc: LoroDoc, name: string) {
  const key = tagKeyOf(name);
  if (!key) return;
  doc.getMap(META).ensureMergeableMap(CARD_TAGS).delete(key);
  doc.commit({ origin: `${META_ORIGIN}tag` });
}

/** The text an inline node adds to its line; null for block nodes. */
function inlineText(n: Exclude<Json, string>): string | null {
  const a = (k: string) => String(n.attributes?.[k] ?? "");
  switch (n.nodeName) {
    case "cardLink":
      return a("title");
    case "blockRef":
    case "blockEmbed":
      return "";
    case "tag":
      return `#${a("name")}`;
    case "hardBreak":
      return " ";
    case "inlineMath":
      return a("latex");
    default:
      return null;
  }
}
const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
/** Leaf blocks that count as content even without text. */
const CONTENT_LEAVES = new Set(["image", "file", "horizontalRule", "cardLink", "query"]);

/** One line per text block; tabs mark depth below the outermost list. Same
 *  output as `folio_core::card::summarize(..).text`. */
export function bodyLines(doc: LoroDoc): string[] {
  const out: string[] = [];
  const walk = (node: Json, lists: number) => {
    if (typeof node === "string" || !Array.isArray(node.children)) return;
    const indent = "\t".repeat(Math.max(0, lists - 1));
    let own = "";
    for (const child of node.children as Json[]) {
      if (typeof child === "string") own += child;
      else if (child && typeof child === "object") {
        // Inline nodes stay in their line: a card link reads as its title.
        const inline = inlineText(child);
        if (inline !== null) {
          own += inline;
          continue;
        }
        if (own) out.push(indent + own), (own = "");
        walk(child, lists + (LISTS.has(child.nodeName ?? "") ? 1 : 0));
      }
    }
    if (own) out.push(indent + own);
  };
  walk(bodyJson(doc), 0);
  return out;
}

/** A line of a body with its links, for the journal's days without an
 *  editor. Same output as `folio_core::body::lines`. */
export function dayLines(doc: LoroDoc): DayLine[] {
  const out: DayLine[] = [];
  const visit = (nodes: LoroTreeNode[] | undefined, lists: number, out: DayLine[]) => {
    for (const node of nodes ?? []) {
      if (node.data.get("nodeName") === "table") {
        // A line per row, its cells side by side.
        for (const row of node.children() ?? []) {
          const parts: DayPart[] = [];
          (row.children() ?? []).forEach((cell, i) => {
            if (i > 0) parts.push({ text: " | " });
            const lines: DayLine[] = [];
            visit(cell.children(), 1, lines);
            lines.forEach((l, j) => {
              if (j > 0) parts.push({ text: " " });
              parts.push(...l.parts);
            });
          });
          if (parts.some((p) => (p.text ?? "").replace(/^[ |]+|[ |]+$/g, "") || p.block !== undefined || p.card !== undefined)) out.push(lists > 1 ? { depth: lists - 1, parts } : { parts });
        }
        continue;
      }
      const inline = node.data.get("children");
      if (inline instanceof LoroMovableList) {
        const parts = inlineParts(inline);
        if (parts.some((p) => p.text || p.block !== undefined)) out.push(lists > 1 ? { depth: lists - 1, parts } : { parts });
      } else visit(node.children(), lists + (LISTS.has(String(node.data.get("nodeName") ?? "")) ? 1 : 0), out);
    }
  };
  visit(bodyTree(doc).roots(), 0, out);
  return out;
}

function inlineParts(inline: LoroMovableList): DayPart[] {
  const parts: DayPart[] = [];
  const plain = (p: DayPart) => p.card === undefined && p.block === undefined && p.tag === undefined;
  const push = (p: DayPart) => {
    const last = parts[parts.length - 1];
    // Runs differing only in styles the view does not draw are one part.
    if (last && plain(last) && plain(p) && last.href === p.href) last.text = (last.text ?? "") + (p.text ?? "");
    else parts.push(p);
    // As serialized from Rust: no empty text.
    if (parts[parts.length - 1].text === "") delete parts[parts.length - 1].text;
  };
  for (let i = 0; i < inline.length; i++) {
    const item = inline.get(i);
    if (item instanceof LoroText) {
      for (const d of item.toDelta()) {
        if (typeof d.insert !== "string") continue;
        const link = d.attributes?.link as { href?: unknown } | undefined;
        const href = link && typeof link.href === "string" && link.href ? link.href : undefined;
        push(href ? { text: d.insert, href } : { text: d.insert });
      }
    } else if (typeof item === "string") push({ text: item });
    else if (item instanceof LoroMap) {
      const attrs = item.get("attributes");
      const a = (k: string) => {
        const v = attrs instanceof LoroMap ? attrs.get(k) : undefined;
        return typeof v === "string" ? v : "";
      };
      switch (item.get("nodeName")) {
        case "cardLink":
          push({ text: a("title"), card: a("cardId") });
          break;
        case "blockRef":
          push({ block: a("bid") });
          break;
        case "blockEmbed":
          if (a("bid")) push({ block: a("bid") });
          else push({ text: "", card: a("cardId") });
          break;
        case "tag":
          push({ text: `#${a("name")}`, tag: a("name") });
          break;
        case "hardBreak":
          push({ text: " " });
          break;
        case "inlineMath":
          push({ text: a("latex") });
          break;
      }
    }
  }
  return parts;
}

/** What the details panel and card stats show about a card body: its
 *  headings (the outline), #tags, word/character counts, and structure. */
export interface BodyFacts {
  headings: { bid: string; level: number; text: string }[];
  tags: string[];
  /** Chinese characters plus other words (docs/words.ts). */
  words: number;
  /** Non-whitespace characters in the body. */
  chars: number;
  tasksDone: number;
  tasksTotal: number;
  /** Distinct cards linked from the body. */
  links: number;
  files: number;
}

export function bodyFacts(doc: LoroDoc): BodyFacts {
  const facts: BodyFacts = { headings: [], tags: [], words: 0, chars: 0, tasksDone: 0, tasksTotal: 0, links: 0, files: 0 };
  const tags = new Map<string, string>();
  for (const name of readCardTags(doc)) {
    const k = name.toLowerCase();
    if (!tags.has(k)) tags.set(k, name);
  }
  const links = new Set<string>();
  const textOf = (n: Exclude<Json, string>) => {
    let s = "";
    for (const c of (n.children ?? []) as Json[]) {
      if (typeof c === "string") s += c;
      else if (c && typeof c === "object") {
        if (c.nodeName === "tag") {
          const name = String(c.attributes?.name ?? "");
          if (name && !tags.has(name.toLowerCase())) tags.set(name.toLowerCase(), name);
        } else if (c.nodeName === "cardLink") {
          const id = String(c.attributes?.cardId ?? "");
          if (id) links.add(id);
        }
        s += inlineText(c) ?? "";
      }
    }
    return s;
  };
  const walk = (node: Json) => {
    if (typeof node === "string" || !Array.isArray(node.children)) return;
    for (const child of node.children as Json[]) {
      if (typeof child !== "object" || !child || inlineText(child) !== null) continue;
      if (child.nodeName === "paragraph" || child.nodeName === "heading" || child.nodeName === "codeBlock") {
        const text = textOf(child);
        facts.words += countWords(text);
        for (const ch of text) if (!/\s/.test(ch)) facts.chars++;
        const bid = String(child.attributes?.bid ?? "");
        if (child.nodeName === "heading" && bid && text.trim()) facts.headings.push({ bid, level: Number(child.attributes?.level ?? 1), text: text.trim() });
      } else {
        if (child.nodeName === "taskItem") {
          facts.tasksTotal++;
          if (child.attributes?.checked === true || child.attributes?.status === "done") facts.tasksDone++;
        } else if (child.nodeName === "image" || child.nodeName === "file") {
          facts.files++;
        }
        walk(child);
      }
    }
  };
  walk(bodyJson(doc));
  facts.tags = [...tags.values()];
  facts.links = links.size;
  return facts;
}

/** True once the body holds anything a person wrote. An opened but untouched
 *  journal day is not written to disk (§5.2a). */
export function hasContent(doc: LoroDoc): boolean {
  let found = false;
  const walk = (node: Json) => {
    if (found || typeof node === "string" || !Array.isArray(node.children)) return;
    if (CONTENT_LEAVES.has(node.nodeName ?? "")) found = true;
    for (const child of node.children as Json[]) {
      if (typeof child === "string") {
        if (child.trim()) found = true;
      } else if (child && typeof child === "object") walk(child);
    }
  };
  walk(bodyJson(doc));
  return found;
}

export const PREVIEW_CHARS = 160;

export function preview(lines: string[]): string {
  return Array.from(lines.map((l) => l.trimStart()).join(" ")).slice(0, PREVIEW_CHARS).join("");
}

/** Appends a block to the tree (under `parent`, or at the top level), in
 *  the layout the editor binding reads (vendor/loro-prosemirror/tree.ts). */
function addNode(doc: LoroDoc, parent: TreeID | undefined, name: string, attrs: Record<string, string | boolean | null>): LoroTreeNode {
  const node = bodyTree(doc).createNode(parent);
  node.data.set("nodeName", name);
  const a = node.data.ensureMergeableMap("attributes");
  for (const [k, v] of Object.entries(attrs)) if (v !== null) a.set(k, v);
  return node;
}

function addParagraph(doc: LoroDoc, parent: TreeID | undefined, text: string, source: string | null) {
  const kids = addNode(doc, parent, "paragraph", { bid: newBid(), source }).data.ensureMergeableMovableList("children");
  if (text) kids.insertContainer(0, new LoroText()).insert(0, text);
}

/** Appends a paragraph holding just `#tag` (a new card in a tag's
 *  database belongs to it this way). The caller commits. */
export function appendTag(doc: LoroDoc, tag: string) {
  const kids = addNode(doc, undefined, "paragraph", { bid: newBid(), source: null }).data.ensureMergeableMovableList("children");
  const node = kids.insertContainer(0, new LoroMap());
  node.set("nodeName", "tag");
  node.ensureMergeableMap("attributes").set("name", tag);
  node.ensureMergeableMovableList("children");
}

/** Appends a query block holding `spec` (as stored, JSON), then an empty
 *  paragraph to write on under it. The caller commits. */
export function appendQuery(doc: LoroDoc, spec: string) {
  addNode(doc, undefined, "query", { bid: newBid(), spec });
  addParagraph(doc, undefined, "", null);
}

/** The first query block's spec, wherever it sits; null when the card has
 *  none (a card in the sidebar shows what it lists, design/query.md §13). */
export function firstQuerySpec(doc: LoroDoc): string | null {
  const find = (nodes: LoroTreeNode[] | undefined): string | null => {
    for (const node of nodes ?? []) {
      if (node.data.get("nodeName") === "query") {
        const attrs = node.data.get("attributes");
        const spec = attrs instanceof LoroMap ? attrs.get("spec") : undefined;
        return typeof spec === "string" ? spec : "";
      }
      const found = find(node.children());
      if (found !== null) return found;
    }
    return null;
  };
  return find(bodyTree(doc).roots());
}

/** A query's spec with tag `from` named `to` (both lower case), and how
 *  many it renamed; null when it has none (or is not JSON). Whatever else
 *  it holds is kept as it is. */
export function renameTagInSpec(raw: string, from: string, to: string): { spec: string; count: number } | null {
  let count = 0;
  const walk = (where: unknown) => {
    if (!Array.isArray(where)) return;
    for (const c of where as { k?: unknown; v?: unknown; where?: unknown }[]) {
      if (c?.k === "tag" && Array.isArray(c.v) && c.v.includes(from)) {
        count += 1;
        c.v = [...new Set((c.v as string[]).map((t) => (t === from ? to : t)))];
      }
      if (c?.k === "group") walk(c.where);
    }
  };
  try {
    const spec = JSON.parse(raw) as { where?: unknown };
    walk(spec?.where);
    return count && from !== to ? { spec: JSON.stringify(spec), count } : null;
  } catch {
    return null;
  }
}

/** Renames every `#from` (any case) in the body to `#to`: only the tag's
 *  name changes, so blocks keep their ids and another device's edits to
 *  the same lines merge. A line that has `#to` already loses its `#from`
 *  instead (merging two tags), rather than saying `#to` twice. Answers how
 *  many it changed; the caller commits. */
export function renameTagIn(doc: LoroDoc, from: string, to: string): number {
  const key = from.trim().toLowerCase();
  const toKey = to.trim().toLowerCase();
  let changed = 0;
  const nameOf = (item: unknown) => {
    if (!(item instanceof LoroMap) || item.get("nodeName") !== "tag") return null;
    const attrs = item.get("attributes");
    const name = attrs instanceof LoroMap ? attrs.get("name") : undefined;
    return typeof name === "string" ? { attrs: attrs as LoroMap, name } : null;
  };
  const visit = (nodes: LoroTreeNode[] | undefined) => {
    for (const node of nodes ?? []) {
      // A query block names tags in its conditions (design/query.md §6).
      if (node.data.get("nodeName") === "query") {
        const attrs = node.data.get("attributes");
        const spec = attrs instanceof LoroMap ? attrs.get("spec") : undefined;
        const next = typeof spec === "string" ? renameTagInSpec(spec, key, toKey) : null;
        if (next) (attrs as LoroMap).set("spec", next.spec), (changed += next.count);
      }
      const inline = node.data.get("children");
      if (inline instanceof LoroMovableList) {
        let hasTo = false;
        for (let i = 0; i < inline.length && key !== toKey; i++) if (nameOf(inline.get(i))?.name.trim().toLowerCase() === toKey) hasTo = true;
        const drop: number[] = [];
        for (let i = 0; i < inline.length; i++) {
          const tag = nameOf(inline.get(i));
          if (!tag || tag.name.trim().toLowerCase() !== key || tag.name === to) continue;
          if (hasTo) drop.push(i);
          else tag.attrs.set("name", to);
          hasTo = key !== toKey;
          changed++;
        }
        for (const i of drop.reverse()) inline.delete(i, 1);
      }
      visit(node.children());
    }
  };
  visit(bodyTree(doc).roots());
  const cardTags = doc.getMap(META).get(CARD_TAGS);
  if (cardTags instanceof LoroMap) {
    const cur = cardTags.get(key);
    if (typeof cur === "string" && cleanTag(cur) !== cleanTag(to)) {
      if (key !== toKey) cardTags.delete(key);
      cardTags.set(toKey, cleanTag(to));
      changed++;
    }
  }
  return changed;
}

/** A task finished or reopened from outside its editor (the task list):
 *  open editors show it, and it does not join their undo. */
export const TASK_ORIGIN = `${APP_EDIT_ORIGIN}task`;

/** Sets attributes of the task item `bid` (its status, dates); null clears
 *  one. Answers whether it found it; the caller commits with TASK_ORIGIN. */
export function setTaskAttrs(doc: LoroDoc, bid: string, values: Record<string, string | boolean | null>): boolean {
  const find = (nodes: LoroTreeNode[] | undefined): LoroMap | null => {
    for (const node of nodes ?? []) {
      const attrs = node.data.get("attributes");
      if (node.data.get("nodeName") === "taskItem" && attrs instanceof LoroMap && attrs.get("bid") === bid) return attrs;
      const found = find(node.children());
      if (found) return found;
    }
    return null;
  };
  const attrs = find(bodyTree(doc).roots());
  if (!attrs) return false;
  for (const [k, v] of Object.entries(values)) attrs.set(k, v);
  return true;
}

/** Marks the task item `bid` done, or open again (todo), as the editor's
 *  status menu does: `checked`, and no other status. */
export const setTaskDone = (doc: LoroDoc, bid: string, done: boolean) => setTaskAttrs(doc, bid, { checked: done, status: null });

/** Appends one block per line: paragraphs in a document card, items of the
 *  last top-level list in an outline (journal). `source` marks blocks not
 *  written by a person (§0.3); `taskAttrs` are given to each task (its
 *  date). Returns nothing; the caller commits. */
export function appendBlocks(doc: LoroDoc, lines: string[], outline: boolean, source: string | null, taskAttrs: Record<string, string> = {}) {
  if (!outline) {
    for (const line of lines) addParagraph(doc, undefined, line, source);
    return;
  }
  const roots = bodyTree(doc).roots();
  const last = roots[roots.length - 1];
  const list = last && last.data.get("nodeName") === "bulletList" ? last : addNode(doc, undefined, "bulletList", {});
  for (const raw of lines) {
    // "- " is just a bullet; "[ ] " / "[x] " make a task (as typed).
    const line = raw.replace(/^\s*[-*+]\s+/, "");
    const task = line.match(/^\[([ xX])\]\s+(.*)$/);
    const item = addNode(doc, list.id, task ? "taskItem" : "listItem", { bid: newBid(), source, ...(task ? { checked: task[1] !== " ", ...taskAttrs } : {}) });
    addParagraph(doc, item.id, task ? task[2] : line, source);
  }
}
