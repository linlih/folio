// Triggering in-card find & replace from the card menu, commands palette,
// phone top bar, or keyboard shortcuts.

import { isMac } from "../shell/shortcuts";

const EVENT = "folio:card-find";

export function openCardFind(pane: string, cardId: string, replace = false) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { pane, cardId, replace } }));
}

export function onCardFind(pane: string, cardId: string, handler: (replace: boolean) => void): () => void {
  const listener = (e: Event) => {
    const d = (e as CustomEvent<{ pane?: string; cardId?: string; replace?: boolean }>).detail;
    if (d?.pane === pane && d?.cardId === cardId) handler(!!d.replace);
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

/** Recognizes Mod+F (find) and Alt+Mod+F / non-Mac Ctrl+H (replace). Checks
 *  `code` too so macOS Option+Cmd+F ("ƒ") matches reliably. */
export function matchCardFindShortcut(e: KeyboardEvent): "find" | "replace" | null {
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.shiftKey) return null;
  const key = e.key.toLowerCase();
  if (e.altKey && (e.code === "KeyF" || key === "f")) return "replace";
  if (!isMac && !e.altKey && (e.code === "KeyH" || key === "h")) return "replace";
  if (!e.altKey && (e.code === "KeyF" || key === "f")) return "find";
  return null;
}
