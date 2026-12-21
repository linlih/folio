import { LoroDoc } from "loro-crdt";
import type { AssetEvent, BackupInfo, Backlink, CardRow, ChildBlock, JournalDay, SearchHit, TaskRow } from "../bindings/commands";
import { appendBlocks, bodyLines, dayLines, initCard, preview, readCardTags, readCardTopics, readMeta, readProps, setClip, setDeleted, setInboxPlace, setPinned } from "../docs/card";
import { isJournalId, journalDate, localDate, uuidv7 } from "../docs/ids";
import { extractIndex } from "../docs/index";
import { isBoardId } from "../docs/board";
import { countWords } from "../docs/words";
import { WORKSPACE_ID } from "../docs/workspace";
import type { AiModelInfo } from "../ai/types";
import type { Backend } from "./backend";
import { runQuery } from "../query/engine";

/** The peer ids this fake host uses: its own replica and the one it hands to
 *  the frontend, like the Rust store does (§4.5 rule 3). */
const HOST_PEER = 2n;
export const MEMORY_FRONTEND_PEER = "1";
export const MEMORY_API_PEER = "3";

/** Web mode and tests: a host that keeps real Loro documents in memory, with
 *  the same behaviour as folio-store (single write path, trash, journal days).
 *  Everything is gone on reload. */
export function memoryBackend(now: () => number = Date.now): Backend {
  const docs = new Map<string, { doc: LoroDoc; updatedAt: number }>();

  const allDocTags = (doc: LoroDoc): [string, string][] => [
    ...extractIndex(doc).tags,
    ...readCardTags(doc).map((t): [string, string] => ["", t]),
  ];
  /** Deleted for good: later updates are dropped, as the host does. */
  const purged = new Set<string>();
  const settings = new Map<string, unknown>();
  /** Documents written as whiteboards, chats among them (bare ids, not cards). */
  const boards = new Set<string>();
  /** Keys by provider, and the synced copy each matches. */
  const aiKeys = new Map<string, { key: string; synced: string | null }>();
  const backups: { info: BackupInfo; docs: Map<string, Uint8Array> }[] = [];
  /** Added files: hash → object URL. */
  const assets = new Map<string, string>();
  const assetListeners = new Set<(e: AssetEvent) => void>();

  const hostDoc = () => {
    const doc = new LoroDoc();
    doc.setPeerId(HOST_PEER);
    doc.setRecordTimestamp(true);
    return doc;
  };

  const row = (id: string, e: { doc: LoroDoc; updatedAt: number }): CardRow => {
    const m = readMeta(e.doc);
    return { id, kind: m.kind, title: m.title, preview: cardPreview(e.doc), createdAt: m.createdAt, updatedAt: e.updatedAt, fromInbox: m.inboxAt === null ? m.inboxFrom : null };
  };

  /** The body's start; a clipped link with no notes shows its summary. */
  const cardPreview = (doc: LoroDoc) => preview(bodyLines(doc)) || preview([readMeta(doc).clip?.excerpt ?? ""]);

  /** Card documents: not the workspace document or whiteboards. */
  const cards = () => [...docs].filter(([id]) => id !== WORKSPACE_ID && !isBoardId(id) && !boards.has(id));

  const rows = (keep: (meta: ReturnType<typeof readMeta>) => boolean) =>
    cards().filter(([, e]) => keep(readMeta(e.doc))).map(([id, e]) => row(id, e));

  /** Cards not in the trash. */
  const live = () => cards().filter(([, e]) => readMeta(e.doc).deletedAt === null);

  const edit = (id: string, f: (doc: LoroDoc) => void) => {
    const e = docs.get(id);
    if (!e) throw new Error(`unknown document ${id}`);
    f(e.doc);
    e.updatedAt = now();
  };

  const backend: Backend = {
    kind: "memory",
    appInfo: async () => ({ version: "web", dataDir: "(memory)", frontendPeer: MEMORY_FRONTEND_PEER, apiPeer: MEMORY_API_PEER, storePeer: String(HOST_PEER), platform: "web" }),
    listCards: async (limit = 200) =>
      rows((m) => m.deletedAt === null && m.kind !== "journal")
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit),
    createCard: async (title) => {
      const id = uuidv7(now());
      const doc = hostDoc();
      initCard(doc, "note", title, now());
      docs.set(id, { doc, updatedAt: now() });
      return id;
    },
    docSnapshot: async (id) => docs.get(id)?.doc.export({ mode: "snapshot" }) ?? null,
    applyUpdate: async (id, kind, bytes) => {
      if (purged.has(id)) return;
      if (kind === "board") boards.add(id);
      const e = docs.get(id) ?? { doc: hostDoc(), updatedAt: 0 };
      e.doc.import(bytes);
      e.updatedAt = now();
      docs.set(id, e);
    },
    trashCard: async (id) => edit(id, (d) => setDeleted(d, now())),
    restoreCard: async (id) => edit(id, (d) => setDeleted(d, null)),
    pinCard: async (id, pinned) => edit(id, (d) => setPinned(d, pinned ? now() : null)),
    openLink: async (url) => {
      window.open(url, "_blank", "noopener");
    },
    // A page cannot read other sites (CORS): web mode keeps the bare link.
    clipPreview: async (url) => {
      const u = url.trim();
      if (!/^https?:\/\/[^/?#\s]+/i.test(u)) throw new Error("[not-a-link] not a web address");
      const host = new URL(u).hostname.replace(/^www\./, "");
      return { url: u, title: host, site: host, excerpt: "", author: "", fetched: false };
    },
    clipCreate: async (title, clip, note) => {
      const id = uuidv7(now());
      const doc = hostDoc();
      initCard(doc, "note", title, now());
      setClip(doc, clip, now());
      if (note.trim()) {
        appendBlocks(doc, [note.trim()], false, null);
        doc.commit();
      }
      docs.set(id, { doc, updatedAt: now() });
      return id;
    },
    inbox: async () =>
      live()
        .filter(([, e]) => readMeta(e.doc).inboxAt !== null)
        .map(([id, e]) => {
          const m = readMeta(e.doc);
          return { id, title: m.title, preview: cardPreview(e.doc), clip: m.clip, inboxAt: m.inboxAt!, updatedAt: e.updatedAt, archivedAt: null };
        })
        .sort((a, b) => b.inboxAt - a.inboxAt),
    inboxArchived: async () =>
      live()
        .filter(([, e]) => {
          const m = readMeta(e.doc);
          return m.archivedAt !== null && m.inboxAt === null;
        })
        .map(([id, e]) => {
          const m = readMeta(e.doc);
          return { id, title: m.title, preview: cardPreview(e.doc), clip: m.clip, inboxAt: m.inboxFrom ?? m.createdAt ?? m.archivedAt!, updatedAt: e.updatedAt, archivedAt: m.archivedAt };
        })
        .sort((a, b) => b.archivedAt! - a.archivedAt!),
    setInboxPlace: async (id, place) => edit(id, (d) => setInboxPlace(d, place, now())),
    takeShared: async () => null,
    takeDeepLink: async () => null,
    syncWidgetState: async () => {},
    toBackground: async () => {},
    tagDocs: async (tag) => {
      const key = tag.trim().toLowerCase();
      return cards()
        .filter(([, e]) => {
          const x = extractIndex(e.doc);
          return allDocTags(e.doc).some(([, name]) => name.trim().toLowerCase() === key) || !!x.queryTags?.some(([, t]) => t.trim().toLowerCase() === key);
        })
        .map(([id]) => id)
        .sort();
    },
    tagCards: async (tag) => {
      const key = tag.trim().toLowerCase();
      return live()
        .filter(([id, e]) => !isJournalId(id) && allDocTags(e.doc).some(([, name]) => name.trim().toLowerCase() === key))
        .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
        .map(([id, e]) => {
          const m = readMeta(e.doc);
          return { id, title: m.title, preview: cardPreview(e.doc), createdAt: m.createdAt, updatedAt: e.updatedAt, props: JSON.stringify(readProps(e.doc)), url: m.clip?.url ?? null };
        });
    },
    pinnedCards: async () =>
      cards()
        .filter(([, e]) => readMeta(e.doc).pinnedAt !== null && readMeta(e.doc).deletedAt === null)
        .sort(([, a], [, b]) => (readMeta(a.doc).pinnedAt ?? 0) - (readMeta(b.doc).pinnedAt ?? 0))
        .map(([id, e]) => row(id, e)),
    emptyTrash: async () => {
      const gone = cards()
        .filter(([id, e]) => readMeta(e.doc).deletedAt !== null && !isJournalId(id))
        .map(([id]) => id);
      for (const id of gone) {
        docs.delete(id);
        purged.add(id);
      }
      return gone;
    },
    listTrash: async (limit = 200) =>
      cards()
        .filter(([, e]) => readMeta(e.doc).deletedAt !== null)
        .sort(([, a], [, b]) => (readMeta(b.doc).deletedAt ?? 0) - (readMeta(a.doc).deletedAt ?? 0))
        .slice(0, limit)
        .map(([id, e]) => row(id, e)),
    tasks: async (closed, limit = 500) => {
      const out: TaskRow[] = [];
      for (const [cid, e] of [...live()].sort((a, b) => b[1].updatedAt - a[1].updatedAt)) {
        const m = readMeta(e.doc);
        for (const b of extractIndex(e.doc).blocks) {
          if (!b.task || ["done", "canceled"].includes(b.task.status) !== closed) continue;
          out.push({ cardId: cid, cardTitle: m.title, cardKind: m.kind, bid: b.bid, text: b.text, ...b.task, updatedAt: e.updatedAt });
        }
      }
      return out.slice(0, limit);
    },
    query: async (q) =>
      runQuery(
        live().map(([id, e]) => {
          const m = readMeta(e.doc);
          const x = extractIndex(e.doc);
          return { id, kind: m.kind, title: m.title, preview: cardPreview(e.doc), createdAt: m.createdAt, updatedAt: e.updatedAt, inboxAt: m.inboxAt, archivedAt: m.archivedAt, fromInbox: m.inboxAt === null ? m.inboxFrom : null, topics: readCardTopics(e.doc), index: { ...x, tags: allDocTags(e.doc) } };
        }),
        q,
      ),
    journalDays: async (from, to) => {
      const days: JournalDay[] = [];
      for (const [id, e] of docs) {
        if (!isJournalId(id) || readMeta(e.doc).deletedAt !== null) continue;
        const date = journalDate(id);
        if (date < from || date > to) continue;
        days.push({ id, date, text: bodyLines(e.doc).join("\n"), lines: dayLines(e.doc), updatedAt: e.updatedAt });
      }
      return days.sort((a, b) => (a.date < b.date ? 1 : -1));
    },
    // As folio-store's library_stats, without files or sizes (none here).
    libraryStats: async (from) => {
      const inTopic = (doc: LoroDoc) => readCardTopics(doc).length > 0;
      const days = new Map<string, { cards: number; journal: boolean }>();
      const at = (d: string) => days.get(d) ?? days.set(d, { cards: 0, journal: false }).get(d)!;
      let cards = 0;
      let words = 0;
      for (const [id, e] of live()) {
        const m = readMeta(e.doc);
        const text = bodyLines(e.doc).join("\n");
        words += countWords(text);
        if (isJournalId(id)) {
          if (text.trim()) at(journalDate(id)).journal = true;
          continue;
        }
        if (!((m.inboxAt !== null || m.archivedAt !== null) && !inTopic(e.doc))) cards++;
        if (m.createdAt !== null) at(localDate(new Date(m.createdAt))).cards++;
      }
      const all = [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({ date, ...d }));
      return { cards, words, files: 0, fileBytes: 0, daysRecorded: all.length, firstDay: all[0]?.date ?? null, heat: all.filter((d) => d.date >= from), libraryBytes: 0 };
    },
    backlinks: async (id) => {
      const own = new Set(docs.has(id) ? extractIndex(docs.get(id)!.doc).blocks.map((b) => b.bid) : []);
      const out: Backlink[] = [];
      // As the Rust store: the card edited last first.
      for (const [cid, e] of [...live()].sort((a, b) => b[1].updatedAt - a[1].updatedAt)) {
        if (cid === id) continue;
        const m = readMeta(e.doc);
        const x = extractIndex(e.doc);
        const text = (bid: string) => x.blocks.find((b) => b.bid === bid)?.text ?? "";
        const seen = new Set<string>();
        for (const [bid, to] of x.links) if (to === id && !seen.has(bid)) seen.add(bid), out.push({ cardId: cid, cardTitle: m.title, cardKind: m.kind, bid, text: text(bid), via: "link" });
        for (const [bid, to] of x.refs) if (own.has(to)) out.push({ cardId: cid, cardTitle: m.title, cardKind: m.kind, bid, text: text(bid), via: "ref" });
      }
      return out;
    },
    unlinkedReferences: async (id, limit = 50) => {
      const title = docs.has(id) ? readMeta(docs.get(id)!.doc).title.trim() : "";
      if ([...title].length < 2) return [];
      const out: Backlink[] = [];
      for (const [cid, e] of live()) {
        if (cid === id) continue;
        const m = readMeta(e.doc);
        const x = extractIndex(e.doc);
        const linked = new Set(x.links.filter(([, to]) => to === id).map(([b]) => b));
        for (const b of x.blocks) if (b.text.toLowerCase().includes(title.toLowerCase()) && !linked.has(b.bid)) out.push({ cardId: cid, cardTitle: m.title, cardKind: m.kind, bid: b.bid, text: b.text, via: "mention" });
      }
      return out.slice(0, limit);
    },
    search: async (query, limit = 30, filter = {}) => {
      // Every word must appear (as folio-store's search), narrowed by the filter.
      const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const tag = filter.tag?.replace(/^#/, "").toLowerCase() || null;
      const filtered = (filter.scope ?? "all") !== "all" || !!tag || filter.since != null;
      if (terms.length === 0 && !filtered) return [];
      const all = (text: string) => terms.every((t) => text.toLowerCase().includes(t));
      const titles: SearchHit[] = [];
      const blocks: SearchHit[] = [];
      for (const [cid, e] of live()) {
        if (filter.since != null && e.updatedAt < filter.since) continue;
        const m = readMeta(e.doc);
        const journal = isJournalId(cid);
        const inInbox = !journal && (m.inboxAt !== null || m.archivedAt !== null) && readCardTopics(e.doc).length === 0;
        if (filter.scope === "journal" && !journal) continue;
        if (filter.scope === "cards" && (journal || inInbox)) continue;
        if (filter.scope === "inbox" && (journal || !inInbox)) continue;
        const x = extractIndex(e.doc);
        if (tag && !allDocTags(e.doc).some(([, name]) => name.toLowerCase() === tag)) continue;
        const clip = m.clip ? `\n${m.clip.site}\n${m.clip.author}\n${m.clip.excerpt}` : "";
        const hit = { cardId: cid, cardTitle: m.title, cardKind: m.kind, updatedAt: e.updatedAt };
        if (all(m.title + clip)) titles.push({ ...hit, bid: null, text: m.title });
        if (terms.length) for (const b of x.blocks) if (all(b.text)) blocks.push({ ...hit, bid: b.bid, text: b.text });
      }
      const out = [...titles, ...blocks];
      if (filter.newestFirst || terms.length === 0) out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      return out.slice(0, limit);
    },
    blockTexts: async (bids) => {
      const want = new Set(bids);
      const found = new Map<string, { bid: string; cardId: string; text: string; deleted: boolean }>();
      for (const [cid, e] of docs) {
        const deleted = readMeta(e.doc).deletedAt !== null;
        for (const b of extractIndex(e.doc).blocks) {
          if (!want.has(b.bid)) continue;
          const prev = found.get(b.bid);
          if (!prev || (prev.deleted && !deleted)) found.set(b.bid, { bid: b.bid, cardId: cid, text: b.text, deleted });
        }
      }
      return [...found.values()];
    },
    titles: async (ids) => ids.filter((id) => docs.has(id)).map((id) => [id, readMeta(docs.get(id)!.doc).title] as [string, string]),
    getLocalSetting: async <T,>(key: string) => (settings.has(key) ? (structuredClone(settings.get(key)) as T) : null),
    setLocalSetting: async (key, value) => {
      settings.set(key, structuredClone(value));
    },
    exportDiagnostics: async () => null,
    exportPdf: async () => null,
    exportMarkdown: async () => null,
    cardMarkdown: async () => null,
    exportCard: async () => null,
    saveTextFile: async () => null,
    tags: async (limit = 200) => {
      const by = new Map<string, { name: string; blocks: number; cards: Set<string>; lastUsed: number }>();
      for (const [cid, e] of [...live()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)) {
        for (const [, name] of allDocTags(e.doc)) {
          const key = name.trim().toLowerCase();
          const t = by.get(key) ?? { name, blocks: 0, cards: new Set<string>(), lastUsed: 0 };
          // Oldest first, so the newest card's spelling wins.
          t.name = name;
          t.blocks += 1;
          t.cards.add(cid);
          t.lastUsed = e.updatedAt;
          by.set(key, t);
        }
      }
      return [...by]
        .map(([key, t]) => ({ key, name: t.name, blocks: t.blocks, cards: t.cards.size, lastUsed: t.lastUsed }))
        .sort((a, b) => b.lastUsed - a.lastUsed)
        .slice(0, limit);
    },
    topicCards: async (topic) =>
      [...live()]
        .filter(([, e]) => readCardTopics(e.doc).includes(topic))
        .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
        .map(([id, e]) => row(id, e)),
    cardTexts: async (ids) =>
      ids.flatMap((id) => {
        const e = docs.get(id);
        if (!e || isBoardId(id) || boards.has(id) || id === WORKSPACE_ID) return [];
        const m = readMeta(e.doc);
        return [{ id, title: m.title, text: bodyLines(e.doc).join("\n"), deleted: m.deletedAt !== null }];
      }),
    cardTopicPairs: async () => live().flatMap(([id, e]) => readCardTopics(e.doc).map((t): [string, string] => [id, t])),
    cardTagPairs: async () => {
      const canonical = new Map<string, string>();
      for (const [, e] of [...live()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)) {
        for (const [, name] of allDocTags(e.doc)) canonical.set(name.trim().toLowerCase(), name);
      }
      const out: [string, string][] = [];
      for (const [id, e] of live()) {
        const seen = new Set<string>();
        for (const [, name] of allDocTags(e.doc)) {
          const k = name.trim().toLowerCase();
          if (seen.has(k)) continue;
          seen.add(k);
          out.push([id, canonical.get(k) ?? name]);
        }
      }
      return out;
    },
    topicCounts: async () => {
      const counts = new Map<string, number>();
      for (const [, e] of live()) for (const t of readCardTopics(e.doc)) counts.set(t, (counts.get(t) ?? 0) + 1);
      return [...counts].map(([id, cards]) => ({ id, cards }));
    },
    tagged: async (tag, limit = 500) => {
      const key = tag.trim().toLowerCase();
      const out: Backlink[] = [];
      // Newest first, as the host: a journal day by its date, other cards
      // by the day they were last edited, then by when.
      const day = (id: string, at: number) => (isJournalId(id) ? journalDate(id) : localDate(new Date(at)));
      const order = [...live()].sort(([ia, a], [ib, b]) => day(ib, b.updatedAt).localeCompare(day(ia, a.updatedAt)) || b.updatedAt - a.updatedAt);
      for (const [cid, e] of order) {
        const x = extractIndex(e.doc);
        const allTags = allDocTags(e.doc);
        const bids = new Set(x.tags.filter(([, name]) => name.trim().toLowerCase() === key).map(([bid]) => bid));
        const m = readMeta(e.doc);
        let matchedBlock = false;
        for (const b of x.blocks) {
          if (!bids.has(b.bid)) continue;
          matchedBlock = true;
          // Blocks come in document order, so the ones under it follow it.
          const children: ChildBlock[] = [];
          const depth = new Map([[b.bid, 0]]);
          for (const c of x.blocks.slice(x.blocks.indexOf(b) + 1)) {
            const d = c.parent === null ? undefined : depth.get(c.parent);
            if (d === undefined) break;
            depth.set(c.bid, d + 1);
            children.push({ bid: c.bid, depth: d + 1, text: c.text });
          }
          out.push({ cardId: cid, cardTitle: m.title, cardKind: m.kind, bid: b.bid, text: b.text, via: "tag", ...(children.length > 0 && { children }) });
        }
        if (!matchedBlock && allTags.some(([bid, name]) => !bid && name.trim().toLowerCase() === key)) {
          out.push({ cardId: cid, cardTitle: m.title, cardKind: m.kind, bid: "", text: cardPreview(e.doc), via: "tag" });
        }
      }
      return out.slice(0, limit);
    },
    // Backups in memory, so restoring a card can be tried in web mode.
    listBackups: async () => backups.map((b) => b.info),
    backupNow: async () => {
      const at = now();
      const info = { name: `store-${at}.db`, createdAt: at, size: 0, safety: false, reason: null };
      backups.unshift({ info, docs: new Map([...docs].map(([id, e]) => [id, e.doc.export({ mode: "snapshot" })])) });
      return info;
    },
    restoreLibrary: async () => {
      throw new Error("not available in the browser");
    },
    revealBackups: async () => {},
    // No folders in the browser: the copy elsewhere is a desktop feature.
    backupCopyStatus: async () => ({ path: null, copyPath: null, available: false, owner: "none", encrypted: false, locked: false, sameDisk: false, running: false, lastOk: null, lastError: null, lastErrorAt: null, skippedFiles: 0, size: null }),
    pickBackupCopyFolder: async () => null,
    inspectBackupCopyFolder: async () => {
      throw new Error("not available in the browser");
    },
    backupCopySuggestions: async () => [],
    setBackupCopy: async () => {},
    unlockBackupCopy: async () => {},
    stopBackupCopy: async () => {},
    copyBackupsNow: async () => {},
    listCopyBackups: async () => [],
    revealBackupCopy: async () => {},
    restoreLibraryFromCopy: async () => {
      throw new Error("not available in the browser");
    },
    // The browser keeps the library in memory: nothing to move.
    libraryLocation: async () => ({ path: "(memory)", isDefault: true, fixed: true, cloudSynced: false, missing: null, defaultPath: null }),
    pickLibraryFolder: async () => null,
    moveLibrary: async () => {
      throw new Error("not available in the browser");
    },
    openLibrary: async () => {
      throw new Error("not available in the browser");
    },
    revealLibrary: async () => {},
    latestRelease: async () => {
      throw new Error("not available in the browser");
    },
    downloadUpdate: async () => {
      throw new Error("not available in the browser");
    },
    installUpdate: async () => {
      throw new Error("not available in the browser");
    },
    openReleaseDownload: async () => {},
    setAppearance: async () => {},
    // No server in the browser.
    // No model here: a test may stand one in (globalThis.__folioFakeAi).
    aiKeys: async () => [...aiKeys].map(([provider, k]) => ({ provider, synced: k.synced })),
    aiSetKey: async (provider, key) => void (key.trim() ? aiKeys.set(provider, { key: key.trim(), synced: null }) : aiKeys.delete(provider)),
    // "Sealed" in the open: there is no sync here; for tests of what syncs.
    aiSealKey: async (provider) => {
      const k = aiKeys.get(provider);
      if (!k) return null;
      k.synced = `sealed:${provider}:${k.key}:${now()}`;
      return k.synced;
    },
    aiOpenKey: async (provider, sealed) => {
      const m = sealed.match(/^sealed:([^:]+):(.*):\d+$/);
      if (!m || m[1] !== provider) throw new Error("cannot open the secret");
      aiKeys.set(provider, { key: m[2], synced: sealed });
    },
    aiMoveKey: async (from, to) => {
      const k = aiKeys.get(from);
      if (!k) return;
      aiKeys.set(to, { key: k.key, synced: null });
      aiKeys.delete(from);
    },
    // The browser cannot reach providers; a test may stand a list in
    // (globalThis.__folioFakeModels: the models, or why not).
    aiModels: async () => {
      const fake = (globalThis as { __folioFakeModels?: (string | AiModelInfo)[] | string }).__folioFakeModels;
      if (fake === undefined) throw new Error("unavailable");
      if (typeof fake === "string") throw new Error(fake);
      return fake.map((m) => (typeof m === "string" ? { id: m } : m));
    },
    aiTools: async () => [{ name: "search", description: "Search notes", schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }],
    aiTool: async (name, input) => {
      if (name !== "search") return { content: `unknown tool ${name}`, isError: true };
      const hits = await backend.search(String((input as { query?: string }).query ?? ""), 20);
      const lines = hits.map((h) => (h.bid ? `- in “${h.cardTitle}” (id ${h.cardId}, block ${h.bid}): ${h.text}` : `- card “${h.cardTitle}” (id ${h.cardId})`));
      return { content: lines.join("\n") || "Nothing found.", isError: false };
    },
    aiTurn: async (request, onEvent) => {
      const fake = (globalThis as { __folioFakeAi?: Backend["aiTurn"] }).__folioFakeAi;
      if (!fake) throw new Error("unavailable");
      return fake(request, onEvent);
    },
    aiCancel: async () => {},
    mcpStatus: async () => null,
    setMcpEnabled: async () => {
      throw new Error("not available in the browser");
    },
    regenerateMcpToken: async () => {
      throw new Error("not available in the browser");
    },
    revokeMcpClient: async () => {
      throw new Error("not available in the browser");
    },
    answerMcpApproval: async () => {},
    syncStatus: async () => null,
    syncCreate: async () => {
      throw new Error("not available in the browser");
    },
    syncJoin: async () => {
      throw new Error("not available in the browser");
    },
    syncJoinRecovery: async () => {
      throw new Error("not available in the browser");
    },
    syncRecoveryCreate: async () => {
      throw new Error("not available in the browser");
    },
    syncRecoveryExists: async () => false,
    syncChangePassphrase: async () => {
      throw new Error("not available in the browser");
    },
    syncNow: async () => {},
    syncDisable: async () => {
      throw new Error("not available in the browser");
    },
    syncDevices: async () => [],
    syncRenameDevice: async () => {
      throw new Error("not available in the browser");
    },
    syncRemoveDevice: async () => {
      throw new Error("not available in the browser");
    },
    addAsset: async (file) => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const sha256 = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
      const mime = file.type || "application/octet-stream";
      if (!assets.has(sha256)) assets.set(sha256, URL.createObjectURL(new Blob([bytes], { type: mime })));
      return { sha256, name: file.name, mime, size: bytes.byteLength };
    },
    assetUrl: (sha256) => assets.get(sha256) ?? "",
    openAsset: async (sha256) => {
      const url = assets.get(sha256);
      if (!url) throw new Error("[not-here] this file is not on this device");
      window.open(url, "_blank");
    },
    saveImage: async ({ asset, src, name }) => {
      const url = (asset ? assets.get(asset) : null) ?? src ?? null;
      if (!url) throw new Error("[not-here] this file is not on this device");
      if (typeof document !== "undefined") {
        const a = document.createElement("a");
        a.href = url;
        a.download = name || "folio-image";
        a.style.display = "none";
        document.body.append(a);
        a.click();
        a.remove();
      }
      return name || "folio-image";
    },
    assetsHere: async (sha256s) => sha256s.filter((s) => assets.has(s)),
    // Nothing syncs here: a file not added in this session never comes.
    fetchAssets: async (sha256s) => {
      for (const sha256 of sha256s) {
        for (const l of assetListeners) l(assets.has(sha256) ? { sha256, ready: true } : { sha256, ready: false, reason: "no-sync" });
      }
    },
    onAssetEvent: (listener) => {
      assetListeners.add(listener);
      return () => assetListeners.delete(listener);
    },
  };
  return backend;
}
