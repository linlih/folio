import { create } from "zustand";
import { isJournalId, journalDate } from "../docs/ids";
import { jumpToDay } from "./journalJump";

export type TabTarget =
  | { kind: "library" }
  | { kind: "journal" }
  | { kind: "trash" }
  | { kind: "inbox" }
  | { kind: "tasks" }
  | { kind: "card"; cardId: string }
  | { kind: "tag"; name: string }
  | { kind: "boards" }
  | { kind: "board"; boardId: string };

export interface Tab {
  key: string;
  target: TabTarget;
  /** Card title as last seen; null shows "Untitled". Views localise the rest. */
  title: string | null;
}

/** One column of the main area, with its own tabs (split view, §0.2). */
export interface Pane {
  id: string;
  tabs: Tab[];
  active: string;
}

export function tabKey(target: TabTarget): string {
  if (target.kind === "card") return `card:${target.cardId}`;
  // Tags match case-insensitively: one tab per tag.
  if (target.kind === "tag") return `tag:${target.name.trim().toLowerCase()}`;
  if (target.kind === "board") return `board:${target.boardId}`;
  return target.kind;
}

/** Shift+click opens in the other pane (Logseq's Shift+click to the side). */
export const toSide = (e: { shiftKey: boolean }) => e.shiftKey;

export interface NavEntry {
  key: string;
  target: TabTarget;
  title: string | null;
  /** Topic open in the Library when leaving/visiting the library tab. */
  libraryTopic?: string | null;
}

export interface PaneHistory {
  back: NavEntry[];
  forward: NavEntry[];
}

export interface OpenOptions {
  /** Jumped here from a link inside content (keeps Phone Back visible even on a root page like Journal). */
  fromLink?: boolean;
}

const RECENT_LIMIT = 8;
const HISTORY_LIMIT = 50;
/** Two panes for now; the list leaves room for more columns later. */
const MAX_PANES = 2;
export const DEFAULT_SPLIT = 0.5;

interface ShellState {
  panes: Pane[];
  /** The pane worked in last: the sidebar, search and library open there. */
  focused: string;
  /** Width of the first pane, as a fraction of the main area. */
  split: number;
  /** Cards opened most recently first, for the sidebar. */
  recent: { cardId: string; title: string | null }[];
  notice: string | null;
  /** The notice offers to undo what it reports (appUndo's last step). */
  noticeUndo: boolean;
  /** A button of its own in the notice ("Open" what was just made). */
  noticeAction: NoticeAction | null;
  /** The sidebar is shown (it can be hidden for more room, like Claude's). */
  sidebarOpen: boolean;
  setSidebarOpen(open: boolean): void;
  /** The details panel on the right: the focused card's outline, backlinks
   *  and facts. */
  panelOpen: boolean;
  setPanelOpen(open: boolean): void;
  /** The assistant's panel (design/ai.md), in the details panel's place;
   *  full screen on a phone. */
  chatOpen: boolean;
  setChatOpen(open: boolean): void;
  /** The topic the card library shows (§4.7); null for all cards. */
  libraryTopic: string | null;
  setLibraryTopic(topic: string | null, record?: boolean): void;
  /** Opens the card library on a topic. */
  openTopic(topic: string, side?: boolean): void;
  /** Per-pane back/forward history stacks. */
  history: Record<string, PaneHistory>;
  /** Root tab key entered via a content link on each pane (for Phone Back). */
  linkedRoot: Record<string, string | null>;
  /** The global search palette (Cmd+K). */
  searchOpen: boolean;
  setSearchOpen(open: boolean): void;
  /** A dialog over everything (backups, shortcuts, AI access). */
  dialog: ShellDialog | null;
  setDialog(dialog: ShellDialog | null): void;
  /** Opens in the focused pane, or with `side` in the other one (made if
   *  needed). Switches to the tab if that pane has it already (§0.2); the
   *  same card may be open in both panes. The pane opened in gets focus. */
  open(target: TabTarget, title?: string | null, side?: boolean, options?: OpenOptions): void;
  /** Goes back one step in `pane` (focused pane by default). Returns true if it moved. */
  goBack(pane?: string, options?: { closeCurrent?: boolean }): boolean;
  /** Goes forward one step in `pane` (focused pane by default). Returns true if it moved. */
  goForward(pane?: string): boolean;
  /** Closes a tab (in the focused pane by default). A pane whose last tab
   *  closes goes away, unless it is the only one. */
  close(key: string, pane?: string): void;
  activate(key: string, pane?: string): void;
  focusPane(pane: string): void;
  /** Moves a tab to the other pane (made if needed). */
  moveToOther(key: string, pane: string): void;
  /** Drags a tab (§0.2): to a place in a pane's tab bar (`index`, before
   *  that tab; the end when absent), or into a new pane on the right. The
   *  moved tab becomes active and its pane focused. */
  moveTab(key: string, from: string, to: TabDrop): void;
  /** Mod+\: splits with the focused tab, or joins the panes back into one. */
  toggleSplit(): void;
  setSplit(fraction: number): void;
  /** Shows a card's new title in its tabs and in the recent list. */
  renameCard(cardId: string, title: string): void;
  /** Closes a card's tabs and drops it from the recent list (moved to trash). */
  forgetCard(cardId: string): void;
  /** Points a tag's tabs at its new name (renamed, or merged into a tag
   *  whose tab may be open already). */
  renameTag(from: string, to: string): void;
  /** Restores a saved layout (startup). */
  restore(layout: { panes: Pane[]; focused: string; split: number }): void;
  setNotice(text: string | null, options?: { undo?: boolean; action?: NoticeAction }): void;
}

export interface NoticeAction {
  label: string;
  run(): void;
}

export type TabDrop = { pane: string; index?: number } | { newPane: true };

export type SettingsSection = "general" | "sync" | "backup" | "ai" | "about";

/** Settings without a section: the list of sections on a phone, General on a desktop. */
export type ShellDialog = { kind: "settings"; section?: SettingsSection } | { kind: "shortcuts" } | { kind: "stats" } | { kind: "history"; cardId: string } | { kind: "mcpApproval"; id: string; client: string };

const LIBRARY: Tab = { key: "library", target: { kind: "library" }, title: null };

let paneSeq = 0;
const newPaneId = () => `pane-${++paneSeq}`;
const firstPane = (): Pane => ({ id: newPaneId(), tabs: [LIBRARY], active: LIBRARY.key });

/** Adds or activates a tab in a pane, after its active tab. */
function withTab(pane: Pane, tab: Tab): Pane {
  if (pane.tabs.some((t) => t.key === tab.key)) return { ...pane, active: tab.key };
  const at = pane.tabs.findIndex((t) => t.key === pane.active) + 1;
  return { ...pane, tabs: [...pane.tabs.slice(0, at), tab, ...pane.tabs.slice(at)], active: tab.key };
}

function withoutTab(pane: Pane, key: string): Pane {
  const i = pane.tabs.findIndex((t) => t.key === key);
  if (i < 0) return pane;
  const tabs = pane.tabs.filter((t) => t.key !== key);
  const active = pane.active === key && tabs.length ? tabs[Math.min(i, tabs.length - 1)].key : pane.active;
  return { ...pane, tabs, active };
}

/** The pane next to `id`; a new one at the right when there is room. */
function otherPane(panes: Pane[], id: string): { panes: Pane[]; other: Pane } {
  const i = panes.findIndex((p) => p.id === id);
  const next = panes[i + 1] ?? panes[i - 1];
  if (next) return { panes, other: next };
  const other: Pane = { id: newPaneId(), tabs: [], active: "" };
  return { panes: panes.length < MAX_PANES ? [...panes, other] : panes, other };
}

/** Drops empty panes; there is always at least one, with at least one tab. */
function tidy(panes: Pane[], focused: string): { panes: Pane[]; focused: string } {
  const kept = panes.filter((p) => p.tabs.length > 0);
  if (kept.length === 0) {
    const p = { ...panes[0], tabs: [LIBRARY], active: LIBRARY.key };
    return { panes: [p], focused: p.id };
  }
  return { panes: kept, focused: kept.some((p) => p.id === focused) ? focused : kept[0].id };
}

const replace = (panes: Pane[], pane: Pane) => panes.map((p) => (p.id === pane.id ? pane : p));

const entryOf = (pane: Pane, libraryTopic: string | null): NavEntry | null => {
  const tab = pane.tabs.find((t) => t.key === pane.active);
  if (!tab) return null;
  return {
    key: tab.key,
    target: tab.target,
    title: tab.title,
    ...(tab.target.kind === "library" ? { libraryTopic } : {}),
  };
};

const sameEntry = (a: NavEntry | undefined, b: NavEntry) =>
  !!a && a.key === b.key && (b.target.kind !== "library" || (a.libraryTopic ?? null) === (b.libraryTopic ?? null));

const pushNav = (list: NavEntry[], entry: NavEntry) => (sameEntry(list.at(-1), entry) ? list : [...list, entry].slice(-HISTORY_LIMIT));

function recordStep(history: Record<string, PaneHistory>, pane: Pane, nextKey: string, nextKind: TabTarget["kind"], curTopic: string | null, nextTopic: string | null): Record<string, PaneHistory> {
  const prev = entryOf(pane, curTopic);
  if (!prev) return history;
  if (prev.key === nextKey && (nextKind !== "library" || curTopic === nextTopic)) return history;
  const h = history[pane.id] ?? { back: [], forward: [] };
  return { ...history, [pane.id]: { back: pushNav(h.back, prev), forward: [] } };
}

function pruneMap<T>(map: Record<string, T>, panes: Pane[]): Record<string, T> {
  const live = new Set(panes.map((p) => p.id));
  const out: Record<string, T> = {};
  for (const [id, v] of Object.entries(map)) if (live.has(id)) out[id] = v;
  return out;
}

function dropKey(entries: NavEntry[], key: string): NavEntry[] {
  const out: NavEntry[] = [];
  for (const e of entries) {
    if (e.key !== key && !sameEntry(out.at(-1), e)) out.push(e);
  }
  return out;
}

function stepHistory(s: ShellState, dir: "back" | "forward", paneId?: string, closeCurrent = false): Partial<ShellState> | null {
  const pane = paneId ? s.panes.find((p) => p.id === paneId) : focusedPane(s);
  if (!pane) return null;
  const h = s.history[pane.id];
  const src = dir === "back" ? h?.back : h?.forward;
  const dst = dir === "back" ? h?.forward : h?.back;
  if (!h || !src?.length || !dst) return null;
  const dest = src[src.length - 1];
  const restSrc = src.slice(0, -1);
  const cur = entryOf(pane, s.libraryTopic);
  const closeCur = Boolean(closeCurrent && cur && cur.key !== dest.key && !SINGLE.has(cur.target.kind));
  const nextDst = !closeCur && cur && !sameEntry(cur, dest) ? pushNav(dst, cur) : dst;
  const holder = SINGLE.has(dest.target.kind) ? s.panes.find((p) => p.tabs.some((t) => t.key === dest.key)) : undefined;
  let panes = s.panes;
  let nextFocused = pane.id;
  if (holder && holder.id !== pane.id) {
    if (closeCur && cur) panes = replace(panes, withoutTab(pane, cur.key));
    panes = replace(panes, { ...holder, active: dest.key });
    nextFocused = holder.id;
  } else {
    let nextPane = withTab(pane, { key: dest.key, target: dest.target, title: dest.title });
    if (closeCur && cur) nextPane = { ...withoutTab(nextPane, cur.key), active: dest.key };
    panes = replace(panes, nextPane);
  }
  const t = tidy(panes, nextFocused);
  const nextPaneHistory: PaneHistory = dir === "back" ? { back: restSrc, forward: nextDst } : { back: nextDst, forward: restSrc };
  return {
    ...t,
    libraryTopic: dest.target.kind === "library" && dest.libraryTopic !== undefined ? dest.libraryTopic : s.libraryTopic,
    history: pruneMap({ ...s.history, [pane.id]: nextPaneHistory }, t.panes),
    linkedRoot: pruneMap({ ...s.linkedRoot, [pane.id]: null }, t.panes),
  };
}

/** Pages that exist once in the window: the card library in both panes
 *  would only show the same list twice. Opening one goes to where it is. */
export const SINGLE: ReadonlySet<TabTarget["kind"]> = new Set(["library", "boards"]);

export const useShell = create<ShellState>((set) => {
  const initial = firstPane();
  return {
    panes: [initial],
    focused: initial.id,
    split: DEFAULT_SPLIT,
    recent: [],
    history: {},
    linkedRoot: {},
    notice: null,
    noticeUndo: false,
    noticeAction: null,
    sidebarOpen: true,
    setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
    panelOpen: false,
    setPanelOpen: (panelOpen) => set(panelOpen ? { panelOpen, chatOpen: false } : { panelOpen }),
    chatOpen: false,
    setChatOpen: (chatOpen) => set(chatOpen ? { chatOpen, panelOpen: false } : { chatOpen }),
    libraryTopic: null,
    setLibraryTopic: (libraryTopic, record = true) =>
      set((s) => {
        if (!record || s.libraryTopic === libraryTopic) return s.libraryTopic === libraryTopic ? s : { libraryTopic };
        const pane = focusedPane(s);
        if (pane?.active !== "library") return { libraryTopic };
        return {
          libraryTopic,
          history: recordStep(s.history, pane, "library", "library", s.libraryTopic, libraryTopic),
        };
      }),
    openTopic: (topic, side = false) =>
      set((s) => {
        let panes = s.panes;
        let pane = panes.find((p) => p.id === s.focused) ?? panes[0];
        const holder = panes.find((p) => p.tabs.some((t) => t.key === "library"));
        if (holder && side && holder.id === pane.id) {
          const tab = holder.tabs.find((t) => t.key === "library")!;
          const { panes: withOther, other } = otherPane(panes, holder.id);
          if (other.id !== holder.id) {
            const history = recordStep(s.history, other, "library", "library", s.libraryTopic, topic);
            const moved = replace(replace(withOther, withoutTab(holder, "library")), withTab(other, tab));
            const t = tidy(moved, other.id);
            return { ...t, libraryTopic: topic, history: pruneMap(history, t.panes), linkedRoot: pruneMap({ ...s.linkedRoot, [other.id]: null }, t.panes) };
          }
        }
        if (holder) pane = holder;
        else if (side) ({ panes, other: pane } = otherPane(panes, pane.id));
        const history = recordStep(s.history, pane, "library", "library", s.libraryTopic, topic);
        const next = withTab(pane, { key: "library", target: { kind: "library" }, title: null });
        return { panes: replace(panes, next), focused: next.id, libraryTopic: topic, history, linkedRoot: { ...s.linkedRoot, [next.id]: null } };
      }),
    searchOpen: false,
    setSearchOpen: (searchOpen) => set({ searchOpen }),
    dialog: null,
    setDialog: (dialog) => set({ dialog }),

    open: (target, title = null, side = false, options) => {
      // A journal day opens in the journal, at that day.
      let fromLink = Boolean(options?.fromLink);
      if (target.kind === "card" && isJournalId(target.cardId)) {
        jumpToDay(journalDate(target.cardId));
        target = { kind: "journal" };
        title = null;
        fromLink = true;
      }
      set((s) => {
        const recent =
          target.kind === "card"
            ? [{ cardId: target.cardId, title }, ...s.recent.filter((r) => r.cardId !== target.cardId)].slice(0, RECENT_LIMIT)
            : s.recent;
        let panes = s.panes;
        let pane = panes.find((p) => p.id === s.focused) ?? panes[0];
        const key = tabKey(target);
        const holder = SINGLE.has(target.kind) ? panes.find((p) => p.tabs.some((t) => t.key === key)) : undefined;
        if (holder && side && holder.id === pane.id) {
          // Asked for beside this pane while it holds the page: move it over
          // (the library beside a whiteboard, to drag cards across).
          const tab = holder.tabs.find((t) => t.key === key)!;
          const { panes: withOther, other } = otherPane(panes, holder.id);
          if (other.id !== holder.id) {
            const history = recordStep(s.history, other, key, target.kind, s.libraryTopic, s.libraryTopic);
            const moved = replace(replace(withOther, withoutTab(holder, key)), withTab(other, tab));
            const t = tidy(moved, other.id);
            return { ...t, recent, history: pruneMap(history, t.panes), linkedRoot: pruneMap({ ...s.linkedRoot, [other.id]: null }, t.panes) };
          }
        }
        if (holder) pane = holder;
        else if (side) ({ panes, other: pane } = otherPane(panes, pane.id));
        const prevKind = pane.tabs.find((t) => t.key === pane.active)?.target.kind;
        const linked = fromLink && prevKind && (prevKind === "card" || prevKind === "tag" || prevKind === "board" || prevKind === "trash") && key !== pane.active ? key : null;
        const history = recordStep(s.history, pane, key, target.kind, s.libraryTopic, s.libraryTopic);
        const next = withTab(pane, { key, target, title });
        return { panes: replace(panes, next), focused: next.id, recent, history, linkedRoot: { ...s.linkedRoot, [next.id]: linked } };
      });
    },

    close: (key, paneId) =>
      set((s) => {
        const id = paneId ?? s.focused;
        const panes = s.panes.map((p) => (p.id === id ? withoutTab(p, key) : p));
        const t = tidy(panes, s.focused);
        let history = pruneMap(s.history, t.panes);
        const closedPane = t.panes.find((p) => p.id === id);
        const nextCur = closedPane ? entryOf(closedPane, s.libraryTopic) : null;
        if (nextCur && history[id]) {
          let back = history[id].back;
          while (back.length && sameEntry(back[back.length - 1], nextCur)) back = back.slice(0, -1);
          let forward = history[id].forward;
          while (forward.length && sameEntry(forward[forward.length - 1], nextCur)) forward = forward.slice(0, -1);
          history = { ...history, [id]: { back, forward } };
        }
        return {
          ...t,
          history,
          linkedRoot: pruneMap(s.linkedRoot[id] === key ? { ...s.linkedRoot, [id]: null } : s.linkedRoot, t.panes),
        };
      }),

    activate: (key, paneId) =>
      set((s) => {
        const id = paneId ?? s.focused;
        const pane = s.panes.find((p) => p.id === id);
        if (!pane) return s;
        if (pane.active === key) return s.focused === id ? s : { focused: id };
        const history = recordStep(s.history, pane, key, pane.tabs.find((t) => t.key === key)?.target.kind ?? "card", s.libraryTopic, s.libraryTopic);
        return {
          panes: s.panes.map((p) => (p.id === id ? { ...p, active: key } : p)),
          focused: id,
          history,
          linkedRoot: { ...s.linkedRoot, [id]: null },
        };
      }),

    goBack: (paneId, options) => {
      let moved = false;
      set((s) => {
        const res = stepHistory(s, "back", paneId, Boolean(options?.closeCurrent));
        if (!res) return s;
        moved = true;
        return res;
      });
      return moved;
    },

    goForward: (paneId) => {
      let moved = false;
      set((s) => {
        const res = stepHistory(s, "forward", paneId, false);
        if (!res) return s;
        moved = true;
        return res;
      });
      return moved;
    },

    focusPane: (focused) => set((s) => (s.focused === focused ? s : { focused })),

    moveToOther: (key, paneId) =>
      set((s) => {
        const from = s.panes.find((p) => p.id === paneId);
        const tab = from?.tabs.find((t) => t.key === key);
        if (!from || !tab) return s;
        const { panes, other } = otherPane(s.panes, from.id);
        if (other.id === from.id) return s;
        const moved = replace(replace(panes, withoutTab(from, key)), withTab(other, tab));
        const t = tidy(moved, other.id);
        return { ...t, history: pruneMap(s.history, t.panes), linkedRoot: pruneMap(s.linkedRoot, t.panes) };
      }),

    moveTab: (key, fromId, to) =>
      set((s) => {
        const from = s.panes.find((p) => p.id === fromId);
        const tab = from?.tabs.find((t) => t.key === key);
        if (!from || !tab) return s;
        if ("newPane" in to) {
          // Splitting off the only tab would leave nothing behind.
          if (s.panes.length >= MAX_PANES || from.tabs.length < 2) return s;
          const other: Pane = { id: newPaneId(), tabs: [tab], active: key };
          return { panes: [...replace(s.panes, withoutTab(from, key)), other], focused: other.id };
        }
        const dest = s.panes.find((p) => p.id === to.pane);
        if (!dest) return s;
        // Where it lands, counted without the tab itself.
        const others = dest.tabs.filter((t) => t.key !== key);
        let at = to.index ?? dest.tabs.length;
        at -= dest.tabs.slice(0, at).filter((t) => t.key === key).length;
        at = Math.max(0, Math.min(at, others.length));
        const placed: Pane = { ...dest, tabs: [...others.slice(0, at), tab, ...others.slice(at)], active: key };
        const panes = dest.id === from.id ? replace(s.panes, placed) : replace(replace(s.panes, withoutTab(from, key)), placed);
        const t = tidy(panes, dest.id);
        return { ...t, history: pruneMap(s.history, t.panes), linkedRoot: pruneMap(s.linkedRoot, t.panes) };
      }),

    toggleSplit: () =>
      set((s) => {
        if (s.panes.length > 1) {
          // Join: the other panes' tabs follow the first pane's.
          const [first, ...rest] = s.panes;
          const joined = rest.reduce((p, r) => r.tabs.reduce((acc, t) => (acc.tabs.some((x) => x.key === t.key) ? acc : { ...acc, tabs: [...acc.tabs, t] }), p), first);
          const focusedPane = s.panes.find((p) => p.id === s.focused)!;
          const panes = [{ ...joined, active: focusedPane.active }];
          return { panes, focused: first.id, history: pruneMap(s.history, panes), linkedRoot: pruneMap(s.linkedRoot, panes) };
        }
        const pane = s.panes[0];
        let tab = pane.tabs.find((t) => t.key === pane.active) ?? pane.tabs[0];
        // Splitting from the library: the other side shows the latest card
        // opened (or the journal), not a second library.
        if (SINGLE.has(tab.target.kind)) {
          const r = s.recent[0];
          const target: TabTarget = r ? { kind: "card", cardId: r.cardId } : { kind: "journal" };
          tab = pane.tabs.find((t) => t.key === tabKey(target)) ?? { key: tabKey(target), target, title: r?.title ?? null };
        }
        const other: Pane = { id: newPaneId(), tabs: [tab], active: tab.key };
        return { panes: [pane, other], focused: other.id };
      }),

    setSplit: (fraction) => set({ split: Math.min(0.8, Math.max(0.2, fraction)) }),

    renameCard: (cardId, title) =>
      set((s) => {
        const key = `card:${cardId}`;
        const history: Record<string, PaneHistory> = {};
        for (const [id, h] of Object.entries(s.history)) {
          history[id] = {
            back: h.back.map((e) => (e.key === key ? { ...e, title } : e)),
            forward: h.forward.map((e) => (e.key === key ? { ...e, title } : e)),
          };
        }
        return {
          panes: s.panes.map((p) => ({ ...p, tabs: p.tabs.map((t) => (t.key === key ? { ...t, title } : t)) })),
          recent: s.recent.map((r) => (r.cardId === cardId ? { ...r, title } : r)),
          history,
        };
      }),

    forgetCard: (cardId) =>
      set((s) => {
        const key = `card:${cardId}`;
        const t = tidy(s.panes.map((p) => withoutTab(p, key)), s.focused);
        const history: Record<string, PaneHistory> = {};
        for (const [id, h] of Object.entries(pruneMap(s.history, t.panes))) {
          history[id] = { back: dropKey(h.back, key), forward: dropKey(h.forward, key) };
        }
        return { ...t, recent: s.recent.filter((r) => r.cardId !== cardId), history, linkedRoot: pruneMap(s.linkedRoot, t.panes) };
      }),

    renameTag: (from, to) =>
      set((s) => {
        const old = tabKey({ kind: "tag", name: from });
        const tab: Tab = { key: tabKey({ kind: "tag", name: to }), target: { kind: "tag", name: to }, title: null };
        const panes = s.panes.map((p) => {
          if (!p.tabs.some((t) => t.key === old)) return p;
          if (old !== tab.key && p.tabs.some((t) => t.key === tab.key)) {
            const rest = withoutTab(p, old);
            return p.active === old ? { ...rest, active: tab.key } : rest;
          }
          return { ...p, tabs: p.tabs.map((t) => (t.key === old ? tab : t)), active: p.active === old ? tab.key : p.active };
        });
        const mapEntry = (e: NavEntry): NavEntry => (e.key === old ? { ...e, key: tab.key, target: tab.target } : e);
        const history: Record<string, PaneHistory> = {};
        for (const [id, h] of Object.entries(s.history)) {
          history[id] = { back: h.back.map(mapEntry), forward: h.forward.map(mapEntry) };
        }
        return { panes, history };
      }),

    restore: (layout) =>
      set(() => {
        // A single page saved in both panes stays in the first.
        const seen = new Set<string>();
        const panes = layout.panes
          .slice(0, MAX_PANES)
          .map((p) => {
            const tabs = p.tabs.filter((t) => !SINGLE.has(t.target.kind) || (!seen.has(t.key) && seen.add(t.key)));
            return { ...p, tabs, id: newPaneId(), active: tabs.some((t) => t.key === p.active) ? p.active : (tabs[0]?.key ?? "") };
          });
        const focusedIndex = Math.max(0, layout.panes.findIndex((p) => p.id === layout.focused));
        const t = tidy(panes, panes[focusedIndex]?.id ?? "");
        return { ...t, split: Math.min(0.8, Math.max(0.2, layout.split || DEFAULT_SPLIT)), history: {}, linkedRoot: {} };
      }),

    setNotice: (notice, options) => set({ notice, noticeUndo: Boolean(options?.undo), noticeAction: options?.action ?? null }),
  };
});

/** The focused pane. */
export const focusedPane = (s: Pick<ShellState, "panes" | "focused">) => s.panes.find((p) => p.id === s.focused) ?? s.panes[0];

/** Next history entry for back / forward in `paneId`. */
export const backEntry = (s: Pick<ShellState, "history">, paneId: string) => s.history[paneId]?.back.at(-1) ?? null;
export const forwardEntry = (s: Pick<ShellState, "history">, paneId: string) => s.history[paneId]?.forward.at(-1) ?? null;
