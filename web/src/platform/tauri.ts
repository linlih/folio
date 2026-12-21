import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { AppInfo, AssetInfo, BackupCopyStatus, BackupInfo, CopySuggestion, PickedCopyFolder, Backlink, BlockText, CardRow, JournalDay, LibraryStats, McpStatus, SearchHit, SyncDevice, SyncStatus, TagInfo, TopicCount, CardText } from "../bindings/commands";
import type { AiKeyInfo, Backend, ExportResult } from "./backend";
import i18n from "../i18n";
import type { AiEvent, AiModelInfo, AiReply, AiTool } from "../ai/types";
import type { LatestRelease, LibraryLocation, PickedFolder } from "../bindings/commands";
import type { InboxItem, LinkPreview, QueryRows, TagCard, TaskRow } from "../bindings/commands";

const ANDROID = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

export function tauriBackend(): Backend {
  return {
    kind: "tauri",
    appInfo: () => invoke<AppInfo>("app_info"),
    listCards: (limit) => invoke<CardRow[]>("list_cards", { limit }),
    createCard: (title) => invoke<string>("create_card", { title }),
    docSnapshot: async (id) => {
      const bytes = new Uint8Array(await invoke<ArrayBuffer>("doc_snapshot", { id }));
      // Empty means "does not exist yet"; a Loro snapshot is never empty.
      return bytes.byteLength === 0 ? null : bytes;
    },
    // Raw body plus headers: no JSON number array for binary data (§7.1).
    // Android has no raw IPC body: Tauri sends JSON there, where a plain
    // array is half the size of a Uint8Array's JSON object.
    applyUpdate: (id, kind, bytes) =>
      invoke<void>("apply_update", ANDROID ? Array.from(bytes) : bytes, { headers: { "x-doc-id": id, "x-doc-kind": kind } }),
    trashCard: (id) => invoke<void>("trash_card", { id }),
    restoreCard: (id) => invoke<void>("restore_card", { id }),
    listTrash: (limit) => invoke<CardRow[]>("list_trash", { limit }),
    tasks: (closed, limit) => invoke<TaskRow[]>("tasks", { closed, limit }),
    query: (q) => invoke<QueryRows>("query", { q }),
    emptyTrash: () => invoke<string[]>("empty_trash"),
    journalDays: (from, to) => invoke<JournalDay[]>("journal_days", { from, to }),
    libraryStats: (from) => invoke<LibraryStats>("library_stats", { from }),
    backlinks: (id) => invoke<Backlink[]>("backlinks", { id }),
    unlinkedReferences: (id, limit) => invoke<Backlink[]>("unlinked_references", { id, limit }),
    search: (query, limit, filter) => invoke<SearchHit[]>("search", { query, limit, filter }),
    blockTexts: (bids) => invoke<BlockText[]>("block_texts", { bids }),
    titles: (ids) => invoke<[string, string][]>("titles", { ids }),
    getLocalSetting: <T,>(key: string) => invoke<T | null>("get_local_setting", { key }),
    setLocalSetting: (key, value) => invoke<void>("set_local_setting", { key, value }),
    exportDiagnostics: () => invoke<string>("export_diagnostics"),
    // WKWebView ignores window.print(): the host opens the dialog.
    exportPdf: (fileName) => invoke<string | null>("export_pdf", { fileName }),
    exportMarkdown: (folderName, untitled) => invoke<ExportResult | null>("export_markdown", { folderName, untitled, lang: i18n.language }),
    tags: (limit) => invoke<TagInfo[]>("tags", { limit }),
    topicCards: (topic) => invoke<CardRow[]>("topic_cards", { topic }),
    topicCounts: () => invoke<TopicCount[]>("topic_counts"),
    cardTexts: (ids) => invoke<CardText[]>("card_texts", { ids }),
    cardTopicPairs: () => invoke<[string, string][]>("card_topic_pairs"),
    cardTagPairs: () => invoke<[string, string][]>("card_tag_pairs"),
    tagged: (tag, limit) => invoke<Backlink[]>("tagged", { tag, limit }),
    cardMarkdown: (id) => invoke<string>("card_markdown", { id, lang: i18n.language }),
    exportCard: (id, fileName) => invoke<string | null>("export_card", { id, fileName, lang: i18n.language }),
    saveTextFile: (fileName, content) => invoke<string | null>("save_canvas", { fileName, content }),
    pinCard: (id, pinned) => invoke<void>("pin_card", { id, pinned }),
    pinnedCards: () => invoke<CardRow[]>("pinned_cards"),
    listBackups: () => invoke<BackupInfo[]>("list_backups"),
    backupNow: () => invoke<BackupInfo>("backup_now"),
    restoreLibrary: (backup) => invoke<void>("restore_library", { backup }),
    revealBackups: () => invoke<void>("reveal_backups"),
    backupCopyStatus: () => invoke<BackupCopyStatus>("backup_copy_status"),
    pickBackupCopyFolder: () => invoke<PickedCopyFolder | null>("pick_backup_copy_folder"),
    inspectBackupCopyFolder: (path) => invoke<PickedCopyFolder>("inspect_backup_copy_folder", { path }),
    backupCopySuggestions: () => invoke<CopySuggestion[]>("backup_copy_suggestions"),
    setBackupCopy: (path, encrypt, passphrase) => invoke<void>("set_backup_copy", { path, encrypt, passphrase }),
    unlockBackupCopy: (passphrase) => invoke<void>("unlock_backup_copy", { passphrase }),
    stopBackupCopy: () => invoke<void>("stop_backup_copy"),
    copyBackupsNow: () => invoke<void>("copy_backups_now"),
    listCopyBackups: () => invoke<BackupInfo[]>("list_copy_backups"),
    revealBackupCopy: () => invoke<void>("reveal_backup_copy"),
    restoreLibraryFromCopy: (backup) => invoke<void>("restore_library_from_copy", { backup }),
    libraryLocation: () => invoke<LibraryLocation>("library_location"),
    pickLibraryFolder: (purpose) => invoke<PickedFolder | null>("pick_library_folder", { purpose }),
    moveLibrary: (to) => invoke<string>("move_library", { to }),
    openLibrary: (path) => invoke<string>("open_library", { path }),
    revealLibrary: () => invoke<void>("reveal_library"),
    latestRelease: () => invoke<LatestRelease>("latest_release"),
    downloadUpdate: (url, onProgress) => {
      const progress = new Channel<number>();
      progress.onmessage = onProgress;
      return invoke<string>("download_update", { url, progress });
    },
    installUpdate: (path) => invoke<boolean>("install_update", { path }),
    openReleaseDownload: (url) => invoke<void>("open_release_download", { url }),
    setAppearance: (theme) => invoke<void>("set_appearance", { theme }),
    aiKeys: () => invoke<AiKeyInfo[]>("ai_keys"),
    aiSetKey: (provider, key) => invoke<void>("ai_set_key", { provider, key }),
    aiSealKey: (provider) => invoke<string | null>("ai_seal_key", { provider }),
    aiOpenKey: (provider, sealed) => invoke<void>("ai_open_key", { provider, sealed }),
    aiMoveKey: (from, to) => invoke<void>("ai_move_key", { from, to }),
    aiModels: (request) => invoke<AiModelInfo[]>("ai_models", request),
    aiTools: () => invoke<AiTool[]>("ai_tools"),
    aiTool: (name, input) => invoke<{ content: string; isError: boolean }>("ai_tool", { name, input }),
    aiTurn: (request, onEvent) => {
      const events = new Channel<AiEvent>();
      events.onmessage = onEvent;
      return invoke<AiReply>("ai_turn", { ...request, events });
    },
    aiCancel: (turn) => invoke<void>("ai_cancel", { turn }),
    mcpStatus: () => invoke<McpStatus>("mcp_status"),
    setMcpEnabled: (enabled) => invoke<McpStatus>("set_mcp_enabled", { enabled }),
    regenerateMcpToken: () => invoke<McpStatus>("regenerate_mcp_token"),
    revokeMcpClient: (client) => invoke<McpStatus>("revoke_mcp_client", { client }),
    answerMcpApproval: (id, allow) => invoke<void>("answer_mcp_approval", { id, allow }),
    openLink: (url) => invoke<void>("open_link", { url }),
    clipPreview: (url) => invoke<LinkPreview>("clip_preview", { url }),
    clipCreate: (title, clip, note) => invoke<string>("clip_create", { title, clip, note }),
    inbox: () => invoke<InboxItem[]>("inbox"),
    inboxArchived: () => invoke<InboxItem[]>("inbox_archived"),
    setInboxPlace: (id, place) => invoke<void>("set_inbox_place", { id, place }),
    takeShared: () => invoke<string | null>("take_shared"),
    takeDeepLink: () => invoke<string | null>("take_deep_link"),
    syncWidgetState: (today) => invoke<void>("sync_widget_state", { today }),
    toBackground: () => invoke<void>("to_background"),
    tagCards: (tag) => invoke<TagCard[]>("tag_cards", { tag }),
    tagDocs: (tag) => invoke<string[]>("tag_docs", { tag }),
    syncStatus: () => invoke<SyncStatus>("sync_status"),
    syncCreate: (server, token, passphrase) => invoke<SyncStatus>("sync_create", { server, token, passphrase }),
    syncJoin: (code, passphrase) => invoke<SyncStatus>("sync_join", { code, passphrase }),
    syncJoinRecovery: (code, recovery, passphrase) =>
      invoke<SyncStatus>("sync_join_recovery", { code, recovery, passphrase }),
    syncRecoveryCreate: () => invoke<string>("sync_recovery_create"),
    syncRecoveryExists: () => invoke<boolean>("sync_recovery_exists"),
    syncChangePassphrase: (passphrase) => invoke<void>("sync_change_passphrase", { passphrase }),
    syncNow: () => invoke<void>("sync_now"),
    syncDisable: () => invoke<SyncStatus>("sync_disable"),
    syncDevices: () => invoke<SyncDevice[]>("sync_devices"),
    syncRenameDevice: (name) => invoke<SyncDevice[]>("sync_rename_device", { name }),
    syncRemoveDevice: (id) => invoke<SyncDevice[]>("sync_remove_device", { id }),
    // In pieces: a whole photo as one Android JSON body would be slow.
    addAsset: async (file) => {
      const id = await invoke<string>("asset_begin");
      try {
        const piece = ANDROID ? 1 << 20 : 4 << 20;
        for (let at = 0; at < file.size; at += piece) {
          const bytes = new Uint8Array(await file.slice(at, at + piece).arrayBuffer());
          await invoke<void>("asset_write", ANDROID ? Array.from(bytes) : bytes, { headers: { "x-asset-id": id } });
        }
        return await invoke<AssetInfo>("asset_finish", { id, name: file.name, mime: file.type });
      } catch (e) {
        void invoke("asset_cancel", { id }).catch(() => {});
        throw e;
      }
    },
    assetUrl: (sha256) => convertFileSrc(sha256, "folio-asset"),
    openAsset: (sha256, name) => invoke<void>("asset_open", { sha256, name }),
    saveImage: (image) => invoke<string | null>("save_image", { ...image }),
    assetsHere: (sha256s) => invoke<string[]>("asset_have", { sha256s }),
    fetchAssets: (sha256s) => invoke<void>("asset_fetch", { sha256s }),
    onAssetEvent: (listener) => {
      let gone = false;
      const unlisten: (() => void)[] = [];
      void import("@tauri-apps/api/event").then(({ listen }) => {
        const keep = (u: () => void) => (gone ? u() : unlisten.push(u));
        void listen<string>("asset-ready", (e) => listener({ sha256: e.payload, ready: true })).then(keep);
        void listen<{ sha256: string; reason: "elsewhere" | "damaged" | "offline" | "no-sync" }>("asset-missing", (e) =>
          listener({ sha256: e.payload.sha256, ready: false, reason: e.payload.reason }),
        ).then(keep);
      });
      return () => {
        gone = true;
        unlisten.forEach((u) => u());
      };
    },
  };
}
