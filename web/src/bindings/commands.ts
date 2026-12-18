// Types of the Tauri commands in src-tauri/src/lib.rs, written by hand for now.
// tauri-specta is still a release candidate; switch to generated bindings once
// it is stable (design/ARCHITECTURE.md §7). Keep this file in step with Rust.

/** Where the library is (§5.7). */
export interface LibraryLocation {
  path: string;
  isDefault: boolean;
  /** FOLIO_DATA_DIR chose it; it cannot be changed in the app. */
  fixed: boolean;
  cloudSynced: boolean;
  /** A chosen library that was not found at start. */
  missing: string | null;
  defaultPath: string | null;
}

/** A folder picked to move the library to or open a library from. */
export interface PickedFolder {
  path: string;
  kind: "library" | "empty" | "other";
  cloudSynced: boolean;
  /** For a move: where the library would go. */
  target: string | null;
  problem: "same" | "intoItself" | "occupied" | "notEmpty" | null;
}

export interface AppInfo {
  version: string;
  dataDir: string;
  /** u64 as a decimal string: it does not fit a JavaScript number. */
  frontendPeer: string;
  /** Peer id of the API replica (web/src/api). */
  apiPeer: string;
  /** Rust's own peer id; with the two above, every edit this device makes. */
  storePeer: string;
  /** "macos", "windows", "linux", "android" or "ios" ("web" in a browser). */
  platform: string;
}

/** The newest release as latest.json describes it (phones). */
export interface LatestRelease {
  version: string;
  notes: string;
  date: string | null;
  apk: string;
}

export type DocKind = "workspace" | "card" | "board";

export interface CardRow {
  id: string;
  kind: string;
  title: string;
  preview: string;
  createdAt: number | null;
  updatedAt: number;
  /** When it was collected in the inbox, if it came from there and has
   *  been dealt with. */
  fromInbox: number | null;
}

/** A link clipped into the inbox (folio_core::card::Clip). */
export interface ClipInfo {
  url: string;
  site: string;
  excerpt: string;
  author: string;
}

/** What a link's page says of itself; `fetched` false: the page could not
 *  be read and this is the bare link. */
export interface LinkPreview extends ClipInfo {
  title: string;
  fetched: boolean;
}

export interface InboxItem {
  id: string;
  title: string;
  /** The notes on it, or the page's summary. */
  preview: string;
  clip: ClipInfo | null;
  /** When it was collected. */
  inboxAt: number;
  updatedAt: number;
  /** Under 已整理 since; null while it waits in the inbox. */
  archivedAt: number | null;
}

/** A row of a tag's database. */
export interface TagCard {
  id: string;
  title: string;
  preview: string;
  createdAt: number | null;
  updatedAt: number;
  /** Field values by field id, a JSON object. */
  props: string;
  url: string | null;
}

/** The stats dialog's numbers (design/stats.md). */
export interface LibraryStats {
  /** Cards in the card library, as its header counts them. */
  cards: number;
  /** Words (docs/words.ts) in cards and journal days not in the trash. */
  words: number;
  /** Images and other files those cards use, and their size. */
  files: number;
  fileBytes: number;
  /** Days a card was made or the journal written; the first of them. */
  daysRecorded: number;
  firstDay: string | null;
  /** Those days from the asked date on, oldest first. */
  heat: HeatDay[];
  /** Databases, local files and backups; 0 where unknown. */
  libraryBytes: number;
}

export interface HeatDay {
  date: string;
  cards: number;
  journal: boolean;
}

export interface JournalDay {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** One line per block; tabs mark outline depth. */
  text: string;
  /** The same lines with their links and tags. */
  lines: DayLine[];
  updatedAt: number;
}

/** A line of a journal day as the read-only view draws it. */
export interface DayLine {
  /** Outline depth; left out when 0. */
  depth?: number;
  parts: DayPart[];
}

/** Text, or a card link (`card`, with the title it was made with), a block
 *  reference (`block`), a #tag (`tag`) or text linked to a web address. */
export interface DayPart {
  /** Left out when empty. */
  text?: string;
  card?: string;
  block?: string;
  tag?: string;
  href?: string;
}

export interface Backlink {
  cardId: string;
  cardTitle: string;
  cardKind: string;
  bid: string;
  text: string;
  /** "link" ([[card]]), "ref" (((block)) of the card), "mention" (unlinked) or "tag" (a tag page). */
  via: "link" | "ref" | "mention" | "tag" | "query";
  /** The blocks nested under it, in document order (tag pages only). */
  children?: ChildBlock[];
}

/** A block nested under another; `depth` 1 is directly under it. */
export interface ChildBlock {
  bid: string;
  depth: number;
  text: string;
}

/** A task item somewhere in the library (folio-store's `tasks`). */
export interface TaskRow {
  cardId: string;
  cardTitle: string;
  cardKind: string;
  bid: string;
  text: string;
  /** todo, doing, done, backlog, review or canceled. */
  status: string;
  priority: string | null;
  /** YYYY-MM-DD */
  deadline: string | null;
  scheduled: string | null;
  updatedAt: number;
}

/** One condition of a query as the store runs it (folio-store's
 *  `query`; query/resolve.ts): dates and ids already worked out. */
export interface ResolvedCond {
  k: "tag" | "task" | "priority" | "date" | "time" | "text" | "in" | "links" | "group";
  not: boolean;
  /** tag: any of these (lower case); task, priority: any of these; text:
   *  [words]; in: ["cards"], ["journal"], ["inbox"], ["card", id] or
   *  ["topic", id]. */
  v?: string[];
  /** date: due, deadline, scheduled or day; time: created or updated. */
  field?: string;
  /** date: YYYY-MM-DD, inclusive; null is open. */
  from?: string | null;
  to?: string | null;
  /** date: has no such date. */
  none?: boolean;
  /** time: ms, from inclusive, to exclusive. */
  fromMs?: number | null;
  toMs?: number | null;
  /** links: to this card, or to this block. */
  card?: string;
  block?: string;
  /** group */
  match?: "all" | "any";
  where?: ResolvedCond[];
}

export interface ResolvedQuery {
  show: "tasks" | "blocks" | "cards";
  match: "all" | "any";
  where: ResolvedCond[];
  sort: { by: string; desc: boolean }[];
  /** Cards never listed (templates). */
  exclude: string[];
  /** Cards still in the inbox are listed only when a condition names it. */
  includeInbox: boolean;
  limit: number;
}

/** A query's rows, the kind asked for, and how many there are in all. */
export interface QueryRows {
  tasks: TaskRow[];
  blocks: Backlink[];
  cards: CardRow[];
  total: number;
}

export interface SearchHit {
  cardId: string;
  cardTitle: string;
  cardKind: string;
  /** null for a match on the card's title. */
  bid: string | null;
  text: string;
  /** When the card last changed; left out by pinyin title matches. */
  updatedAt?: number;
}

/** What a search is narrowed to (folio_store::SearchFilter). */
export interface SearchFilter {
  scope?: "all" | "cards" | "journal" | "inbox";
  /** A tag the card has. */
  tag?: string | null;
  /** Changed at or after (ms). */
  since?: number | null;
  newestFirst?: boolean;
}

export interface BlockText {
  bid: string;
  cardId: string;
  text: string;
  deleted: boolean;
}

/** A local backup of the library (§5.4). */
export interface BackupInfo {
  /** File name; also the backup's id. */
  name: string;
  createdAt: number;
  size: number;
  /** Made automatically before the library was replaced or rewritten. */
  safety: boolean;
  /** Why: "restore", "upgrade" (a new storage layout) or "repair" (a document that could not be read). */
  reason: string | null;
}

/** Whose backups a folder holds: none yet, this library's, or another's. */
export type CopyOwner = "none" | "ours" | "other";

/** The second copy of the backups in another folder (§5.4, backup_copy.rs). */
export interface BackupCopyStatus {
  /** The chosen folder; null when no copy is made. */
  path: string | null;
  /** The "Folio Backup" folder inside it. */
  copyPath: string | null;
  /** The chosen folder is there now (the drive is plugged in). */
  available: boolean;
  owner: CopyOwner;
  /** The copy is encrypted under a passphrase. */
  encrypted: boolean;
  /** Encrypted, and this computer does not have its key: the passphrase is
   *  needed to copy or restore. */
  locked: boolean;
  /** On the same disk as the library. */
  sameDisk: boolean;
  running: boolean;
  lastOk: number | null;
  /** "unavailable", "foreign", "locked", "mode" or a message. */
  lastError: string | null;
  lastErrorAt: number | null;
  /** Files that could not be copied last time (unreadable or damaged). */
  skippedFiles: number;
  size: { backups: number; files: number; bytes: number } | null;
}

/** A folder picked for the copy; nothing saved yet. */
export interface PickedCopyFolder {
  path: string;
  owner: CopyOwner;
  /** The folder already holds a copy: whether it is encrypted (the choice is
   *  made). Null: a new copy, encrypted or not as the user chooses. */
  encrypted: boolean | null;
  sameDisk: boolean;
  cloudSynced: boolean;
}

/** A place suggested for the copy: a cloud drive, or a disk other than the library's. */
export interface CopySuggestion {
  path: string;
  kind: "icloud" | "onedrive" | "googleDrive" | "dropbox" | "cloud" | "drive";
  /** The drive's or service's own name. */
  label: string;
  cloud: boolean;
}


/** The MCP server for AI tools (§0.3). */
export interface McpStatus {
  enabled: boolean;
  running: boolean;
  url: string;
  token: string;
  /** Approved clients, by name. */
  clients: string[];
  error: string | null;
}

/** Sync on this device (src-tauri/src/sync.rs). */
export interface SyncStatus {
  enabled: boolean;
  server: string;
  device: string;
  /** For another device to join, with the passphrase. */
  code: string;
  syncing: boolean;
  /** The live channel is connected. */
  live: boolean;
  lastSync: number | null;
  /** Local changes not yet on the server. */
  pending: number;
  error: string | null;
  /** What went wrong, to word it in the interface's language. */
  errorKind: "network" | "unauthorized" | "removed" | "key-missing" | "wrong-passphrase" | "other" | null;
  /** Files waiting to go up; files cards use that are not on this device. */
  filesUp: number;
  filesDown: number;
  /** True on computers (every file is downloaded); phones download what
   *  is looked at. */
  filesAll: boolean;
  /** The sync space's files on the server, in bytes. */
  serverFileBytes: number | null;
  /** The last file transfer that failed. */
  filesError: string | null;
  filesErrorKind: "network" | "unauthorized" | "removed" | "too-large" | "server-full" | "other" | null;
}

/** A file asked for arrived, or why it cannot (src-tauri/src/sync.rs). */
export type AssetEvent =
  | { sha256: string; ready: true }
  | { sha256: string; ready: false; reason: "elsewhere" | "damaged" | "offline" | "no-sync" };

/** A device of the sync workspace (src-tauri/src/sync.rs). */
export interface SyncDevice {
  id: string;
  /** Null when it never sent one (or it cannot be opened). */
  name: string | null;
  thisDevice: boolean;
  firstSeen: number;
  /** Its last request to the server. */
  lastSeen: number;
}

/** A #tag in use. */
export interface TagInfo {
  /** Lower case: what tags are matched by. */
  key: string;
  /** As most recently written. */
  name: string;
  blocks: number;
  cards: number;
  lastUsed: number | null;
}

/** A card's title and body text for a whiteboard (§4.3). */
export interface CardText {
  id: string;
  title: string;
  /** One line per block; tabs for depth below the outermost list. */
  text: string;
  deleted: boolean;
}

/** A topic's number of cards (§4.7). */
export interface TopicCount {
  id: string;
  cards: number;
}

/** A file added to the library (folio_store::AssetInfo). */
export interface AssetInfo {
  sha256: string;
  name: string;
  mime: string;
  size: number;
}

/** Where a saved image goes on phones ("photos": gallery, "files": system file picker). */
export type SaveImageTarget = "photos" | "files";

/** Input to `save_image` (library asset hash and/or image URL). */
export interface SaveImageRequest {
  asset?: string | null;
  src?: string | null;
  name?: string | null;
  mime?: string | null;
  target?: SaveImageTarget | null;
}
