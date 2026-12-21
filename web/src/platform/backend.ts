import type { AssetEvent, AssetInfo, BackupInfo, McpStatus, SaveImageRequest, SyncDevice, SyncStatus, TagInfo, TopicCount, CardText } from "../bindings/commands";
import type { BackupCopyStatus, CopySuggestion, LatestRelease, LibraryLocation, PickedCopyFolder, PickedFolder } from "../bindings/commands";
import type { AppInfo, Backlink, BlockText, CardRow, DocKind, JournalDay, LibraryStats, SearchFilter, SearchHit } from "../bindings/commands";
import type { ClipInfo, InboxItem, LinkPreview, QueryRows, ResolvedQuery, TagCard, TaskRow } from "../bindings/commands";
import type { AiEvent, AiModelInfo, AiProtocol, AiReply, AiTool, AiTurnRequest } from "../ai/types";
import type { InboxPlace } from "../docs/card";

/** A provider with a key on this device, and the synced copy it matches. */
export interface AiKeyInfo {
  provider: string;
  synced: string | null;
}

/** Everything the UI may ask of the host. The Tauri app and web mode each
 *  implement it; UI code never imports `@tauri-apps/api` directly. */
export interface Backend {
  readonly kind: "tauri" | "memory";
  appInfo(): Promise<AppInfo>;
  listCards(limit?: number): Promise<CardRow[]>;
  /** Creates an empty note on the host and returns its id. */
  createCard(title: string): Promise<string>;
  /** The document as a Loro snapshot; null when it was never written (an
   *  untouched journal day). */
  docSnapshot(id: string): Promise<Uint8Array | null>;
  /** A Loro update made by this device's frontend replica. Creates the
   *  document if it does not exist yet. */
  applyUpdate(id: string, kind: DocKind, bytes: Uint8Array): Promise<void>;
  trashCard(id: string): Promise<void>;
  restoreCard(id: string): Promise<void>;
  listTrash(limit?: number): Promise<CardRow[]>;
  /** Task items in cards not in the trash, most recently changed card
   *  first: open ones (not done or canceled), or the closed ones. */
  tasks(closed: boolean, limit?: number): Promise<TaskRow[]>;
  /** A query block's rows (design/query.md §7). */
  query(q: ResolvedQuery): Promise<QueryRows>;
  /** Deletes every card in the trash for good, on every device (journal
   *  days stay); returns their ids. */
  emptyTrash(): Promise<string[]>;
  /** Pins a card to the sidebar, or unpins it (a card field: it syncs). */
  pinCard(id: string, pinned: boolean): Promise<void>;
  /** Pinned cards not in the trash, in the order they were pinned. */
  pinnedCards(): Promise<CardRow[]>;
  /** Opens a web link in the system's browser. */
  openLink(url: string): Promise<void>;
  /** A link's title, site and summary, read from the site by this device
   *  (design/inbox-and-tags.md §2); the bare link when it cannot be read.
   *  Fails with "[not-a-link]" for anything but an http(s) address. */
  clipPreview(url: string): Promise<LinkPreview>;
  /** A new card for a link, in the inbox; `note` becomes its first line. */
  clipCreate(title: string, clip: ClipInfo, note: string): Promise<string>;
  /** Clipped links not dealt with yet, newest first. */
  inbox(): Promise<InboxItem[]>;
  /** 已整理: dealt with and kept out of the card library, most recently
   *  dealt with first. */
  inboxArchived(): Promise<InboxItem[]>;
  /** Moves a card to the inbox, 已整理 or the card library. */
  setInboxPlace(id: string, place: InboxPlace): Promise<void>;
  /** Text another app shared to Folio since the last call (Android's share
   *  sheet); null where there is none or no such thing. */
  takeShared(): Promise<string | null>;
  /** Deep-link URL (`folio://...`) passed at launch or resume; null when none. */
  takeDeepLink(): Promise<string | null>;
  /** Writes the mobile widget snapshot (`widget_state.json`) for `today`. */
  syncWidgetState(today: string): Promise<void>;
  /** Android: leaves for the background, as Home does. */
  toBackground(): Promise<void>;
  /** Every document with the tag: journal days and the trash too. */
  tagDocs(tag: string): Promise<string[]>;
  /** The cards of a tag's database with their field values (§3). */
  tagCards(tag: string): Promise<TagCard[]>;
  /** Written journal days between two dates (inclusive), newest first. */
  journalDays(from: string, to: string): Promise<JournalDay[]>;
  /** The stats dialog's numbers; the heat map from `from` (YYYY-MM-DD). */
  libraryStats(from: string): Promise<LibraryStats>;
  /** Blocks in other cards that link to this card or reference its blocks. */
  backlinks(id: string): Promise<Backlink[]>;
  /** Blocks in other cards that mention this card's title without a link. */
  unlinkedReferences(id: string, limit?: number): Promise<Backlink[]>;
  /** Cards by title and blocks by text, title matches first; narrowed by
   *  `filter`, which alone (no words) lists the cards it matches. */
  search(query: string, limit?: number, filter?: SearchFilter): Promise<SearchHit[]>;
  /** Current text of blocks (for block references). */
  blockTexts(bids: string[]): Promise<BlockText[]>;
  /** #tags in use, most recently used first. */
  tags(limit?: number): Promise<TagInfo[]>;
  /** Cards in a topic (§4.7, by id), most recently changed first. */
  topicCards(topic: string): Promise<CardRow[]>;
  /** How many cards each topic has. */
  topicCounts(): Promise<TopicCount[]>;
  /** Titles and body text of cards (trashed ones too). */
  cardTexts(ids: string[]): Promise<CardText[]>;
  /** Every [card, topic] pair (cards not in the trash). */
  cardTopicPairs(): Promise<[string, string][]>;
  /** Every [card, tag] pair (cards not in the trash; header + body tags). */
  cardTagPairs(): Promise<[string, string][]>;
  /** Blocks with a tag (any case), newest cards first; `via` is "tag". */
  tagged(tag: string, limit?: number): Promise<Backlink[]>;
  /** Current titles of cards (card links show them). */
  titles(ids: string[]): Promise<[string, string][]>;
  /** Settings that stay on this device (§4.4 `local_settings`). */
  getLocalSetting<T>(key: string): Promise<T | null>;
  setLocalSetting(key: string, value: unknown): Promise<void>;
  /** Writes a diagnostics file and returns its path; null where unsupported. */
  exportDiagnostics(): Promise<string | null>;
  /** Saves the page's #print-root as a PDF where the user picks, with no
   *  print dialog (print/print.ts); its path, or null when cancelled. */
  exportPdf(fileName: string): Promise<string | null>;
  /** Asks for a folder and exports every card as Markdown into a new
   *  subfolder `folderName`; null when cancelled or unsupported. */
  exportMarkdown(folderName: string, untitled: string): Promise<ExportResult | null>;
  /** One card as Markdown with its title as a heading; null where unsupported. */
  cardMarkdown(id: string): Promise<string | null>;
  /** Saves one card as a Markdown file (asks where); the path, or null. */
  exportCard(id: string, fileName: string): Promise<string | null>;
  /** Saves a whiteboard as a .canvas file (asks where); the path, or null. */
  saveTextFile(fileName: string, content: string): Promise<string | null>;
  /** Local backups, newest first (§5.4). */
  listBackups(): Promise<BackupInfo[]>;
  backupNow(): Promise<BackupInfo>;
  /** Replaces the whole library with a backup (the page must reload after). */
  restoreLibrary(backup: string): Promise<void>;
  revealBackups(): Promise<void>;
  /** A second copy of the backups and files in another folder (desktop). */
  backupCopyStatus(): Promise<BackupCopyStatus>;
  pickBackupCopyFolder(): Promise<PickedCopyFolder | null>;
  /** What a suggested folder holds, as picking it would say. */
  inspectBackupCopyFolder(path: string): Promise<PickedCopyFolder>;
  /** Cloud drives and other disks worth suggesting. */
  backupCopySuggestions(): Promise<CopySuggestion[]>;
  /** Copies into `path` from now on. A folder already holding a copy keeps
   *  its kind (an encrypted one needs its passphrase); a new one is
   *  encrypted under `passphrase` when `encrypt`. Fails with
   *  "wrong-passphrase" or "passphrase-short". */
  setBackupCopy(path: string, encrypt: boolean, passphrase: string | null): Promise<void>;
  /** Gives this computer the encrypted copy's key, by its passphrase. */
  unlockBackupCopy(passphrase: string): Promise<void>;
  /** Stops copying (the copy stays). */
  stopBackupCopy(): Promise<void>;
  copyBackupsNow(): Promise<void>;
  /** The backups in the copy, newest first. */
  listCopyBackups(): Promise<BackupInfo[]>;
  revealBackupCopy(): Promise<void>;
  /** Replaces the whole library with a backup from the copy, files too. */
  restoreLibraryFromCopy(backup: string): Promise<void>;
  /** The library folder (§5.7): where it is, moving it, opening another.
   *  Moving and opening swap the open library; the window reloads after. */
  libraryLocation(): Promise<LibraryLocation>;
  pickLibraryFolder(purpose: "move" | "open"): Promise<PickedFolder | null>;
  moveLibrary(to: string): Promise<string>;
  openLibrary(path: string): Promise<string>;
  revealLibrary(): Promise<void>;
  /** Updates on Android (desktop uses the updater plugin): the newest
   *  release; downloading its APK (the fraction done goes to `onProgress`)
   *  and handing it to the system installer, which answers false when the
   *  system page that allows installing opened instead; and, when the app
   *  cannot download it, opening the download in the browser. */
  latestRelease(): Promise<LatestRelease>;
  downloadUpdate(url: string, onProgress: (done: number) => void): Promise<string>;
  installUpdate(path: string): Promise<boolean>;
  openReleaseDownload(url: string): Promise<void>;
  /** The theme of the phone's system bars and keyboard: "system", "light" or "dark". */
  setAppearance(theme: string): Promise<void>;
  /** The assistant (design/ai.md). The providers with an API key on this
   *  device, and keeping one (an empty key removes it); keys never come
   *  back to the page. */
  aiKeys(): Promise<AiKeyInfo[]>;
  aiSetKey(provider: string, key: string): Promise<void>;
  /** The provider's key sealed with the sync workspace key, for the other
   *  devices; null where this device does not sync or has no key. */
  aiSealKey(provider: string): Promise<string | null>;
  /** Keeps a key another device sealed. Fails with "no-sync" here without sync. */
  aiOpenKey(provider: string, sealed: string): Promise<void>;
  /** Keeps a provider's key under another provider instead. */
  aiMoveKey(from: string, to: string): Promise<void>;
  /** The models a provider offers, which checks its address and key too:
   *  `key` as typed, or else the one kept for `provider`. Fails with the
   *  provider's error. */
  aiModels(request: { protocol: AiProtocol; baseUrl: string; key?: string; provider?: string }): Promise<AiModelInfo[]>;
  /** The read-only tools, and running one. */
  aiTools(): Promise<AiTool[]>;
  aiTool(name: string, input: unknown): Promise<{ content: string; isError: boolean }>;
  /** The model's next message, its text streamed to `onEvent`. Fails with
   *  "no-key" or "no-provider", or the provider's error. */
  aiTurn(request: AiTurnRequest, onEvent: (e: AiEvent) => void): Promise<AiReply>;
  aiCancel(turn: string): Promise<void>;
  /** The read-only MCP server for AI tools (§0.3); desktop only. */
  mcpStatus(): Promise<McpStatus | null>;
  setMcpEnabled(enabled: boolean): Promise<McpStatus>;
  regenerateMcpToken(): Promise<McpStatus>;
  revokeMcpClient(client: string): Promise<McpStatus>;
  answerMcpApproval(id: string, allow: boolean): Promise<void>;
  /** Sync with the self-hosted server (§5.3); null where unsupported. */
  syncStatus(): Promise<SyncStatus | null>;
  /** The first device: creates the workspace on the server. */
  syncCreate(server: string, token: string, passphrase: string): Promise<SyncStatus>;
  /** Another device: joins with the sync code and passphrase. */
  syncJoin(code: string, passphrase: string): Promise<SyncStatus>;
  /** Joins with the sync code and the recovery code when the passphrase
   *  is forgotten; the passphrase becomes the workspace's new one. */
  syncJoinRecovery(code: string, recovery: string, passphrase: string): Promise<SyncStatus>;
  /** Makes a new recovery code (the old one stops working); shown once. */
  syncRecoveryCreate(): Promise<string>;
  /** Whether the workspace has a recovery code. */
  syncRecoveryExists(): Promise<boolean>;
  /** The passphrase new devices join with; devices already in keep working. */
  syncChangePassphrase(passphrase: string): Promise<void>;
  syncNow(): Promise<void>;
  syncDisable(): Promise<SyncStatus>;
  /** The workspace's devices, most recently seen first (asks the server). */
  syncDevices(): Promise<SyncDevice[]>;
  /** Names this device; empty goes back to the system's name. */
  syncRenameDevice(name: string): Promise<SyncDevice[]>;
  /** Removes another device from the workspace. */
  syncRemoveDevice(id: string): Promise<SyncDevice[]>;
  /** Adds a file to the library (design/attachments.md §3); the same
   *  content is stored once. HEIC photos come back as JPEG. */
  addAsset(file: File): Promise<AssetInfo>;
  /** Where the web view reads a file the library holds. */
  assetUrl(sha256: string): string;
  /** Opens a file with the system's app for it. Fails with "[not-here]"
   *  when this device does not have it. */
  openAsset(sha256: string, name: string): Promise<void>;
  /** Saves an image to the device (Photos gallery on phones; save dialog on
   *  desktop). Returns `"photos"`, `"files"`, a file path, or `null` if cancelled. */
  saveImage(image: SaveImageRequest): Promise<string | null>;
  /** Which of these files this device has. */
  assetsHere(sha256s: string[]): Promise<string[]>;
  /** Asks for files this device does not have (design/attachments.md §5.4);
   *  each comes as an `onAssetEvent` ready, or not with the reason. */
  fetchAssets(sha256s: string[]): Promise<void>;
  /** Listens for files arriving or found missing; returns the unlisten. */
  onAssetEvent(listener: (e: AssetEvent) => void): () => void;
}

export interface ExportResult {
  dir: string;
  cards: number;
  journals: number;
}
