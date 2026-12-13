// Mobile widget deep-link routing (`folio://...`) and widget snapshot sync.

import { isTauri } from "@tauri-apps/api/core";
import { docs } from "../app";
import { openQuickCapture } from "../capture/QuickCapture";
import { CARDS_CHANGED } from "../card/actions";
import { openAt } from "../card/reveal";
import { localDate } from "../docs/ids";
import { DOC_SAVED } from "../docs/persistence";
import i18n from "../i18n";
import { keepClip } from "../inbox/clip";
import { backend } from "../platform";
import { jumpToDay } from "./journalJump";
import { layoutRestored } from "./layout";
import { useShell } from "./tabs";

export type DeepLinkAction =
  | { kind: "capture" }
  | { kind: "search" }
  | { kind: "inbox" }
  | { kind: "inboxPaste" }
  | { kind: "journalToday" }
  | { kind: "tasks" }
  | { kind: "card"; cardId: string; bid: string | null };

/** Parses `folio://...` URIs emitted by iOS WidgetKit and Android AppWidgets. */
export function parseDeepLink(raw: string): DeepLinkAction | null {
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith("folio://")) return null;
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname.replace(/^\/+|\/+$/g, "");
  if (host === "capture" && !path) return { kind: "capture" };
  if (host === "search" && !path) return { kind: "search" };
  if (host === "inbox" && !path) return { kind: "inbox" };
  if (host === "inbox" && path === "paste") return { kind: "inboxPaste" };
  if (host === "journal" && (path === "today" || !path)) return { kind: "journalToday" };
  if (host === "tasks" && !path) return { kind: "tasks" };
  if (host === "card" && path) {
    const cardId = decodeURIComponent(path.split("/")[0]);
    const bid = u.searchParams.get("bid");
    return cardId ? { kind: "card", cardId, bid: bid || null } : null;
  }
  return null;
}

export async function executeDeepLink(action: DeepLinkAction): Promise<void> {
  const shell = useShell.getState();
  shell.setDialog(null);
  shell.setChatOpen(false);
  if (action.kind === "capture") {
    shell.setSearchOpen(false);
    openQuickCapture();
    return;
  }
  if (action.kind === "search") {
    shell.setSearchOpen(true);
    return;
  }
  shell.setSearchOpen(false);
  if (action.kind === "inbox") {
    shell.open({ kind: "inbox" });
    return;
  }
  if (action.kind === "inboxPaste") {
    shell.open({ kind: "inbox" });
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) return void shell.setNotice(i18n.t("inbox.clipboardEmpty"));
      await keepClip(text);
    } catch {
      shell.setNotice(i18n.t("inbox.clipboardBlocked"));
    }
    return;
  }
  if (action.kind === "journalToday") {
    shell.open({ kind: "journal" });
    jumpToDay(localDate(new Date()), null, true);
    return;
  }
  if (action.kind === "tasks") {
    shell.open({ kind: "tasks" });
    return;
  }
  if (action.kind === "card") {
    const found = await backend.titles([action.cardId]).catch(() => []);
    const title = found[0]?.[1] ?? null;
    openAt(action.cardId, title, action.bid);
  }
}

/** Starts deep-link reception and keeps mobile widget snapshots fresh. */
export function receiveDeepLinks() {
  let busy = false;
  let again = false;
  const take = async (): Promise<void> => {
    if (document.visibilityState !== "visible") return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    again = false;
    try {
      for (let raw = await backend.takeDeepLink(); raw; raw = await backend.takeDeepLink()) {
        const action = parseDeepLink(raw);
        if (!action) continue;
        await Promise.race([layoutRestored(), new Promise((r) => setTimeout(r, 3000))]);
        await executeDeepLink(action);
      }
    } catch {
      // Unsupported or empty.
    } finally {
      busy = false;
    }
    if (again) return take();
  };

  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  const syncNow = async () => {
    try {
      await docs().flushAll();
    } catch {
      // Docs may still be empty in tests.
    }
    await backend.syncWidgetState(localDate(new Date())).catch(() => {});
  };
  const syncSoon = () => {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      void syncNow();
    }, 350);
  };

  void take();
  void syncNow();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void take();
    else void syncNow();
  });
  window.addEventListener("pagehide", () => void syncNow());
  window.addEventListener(CARDS_CHANGED, syncSoon);
  window.addEventListener(DOC_SAVED, syncSoon);
  if (isTauri()) {
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen<string>("deep-link", () => void take()),
    );
  }
}
