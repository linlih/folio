import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backend } from "../src/platform";
import { useShell } from "../src/shell/tabs";

let restoreReady!: () => void;
let restoreGate: Promise<void> = Promise.resolve();
// Shares open the inbox after saved tabs return; tests can control when restore settles.
vi.mock("../src/shell/layout", async (orig) => ({ ...(await orig<object>()), layoutRestored: () => restoreGate }));
const { receiveShares } = await import("../src/inbox/clip");
const { InboxView } = await import("../src/inbox/InboxView");

const until = async (ok: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 300 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 10));
};

let cleanups: Array<() => void> = [];
const listenShares = () => {
  const stop = receiveShares();
  cleanups.push(stop);
  return stop;
};

describe("receiving shares", () => {
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
    vi.restoreAllMocks();
    restoreGate = Promise.resolve();
    useShell.setState({ searchOpen: false, dialog: null, chatOpen: false });
  });

  it("keeps a share that comes just after the page last looked", async () => {
    // The phone holds what was shared until the page takes it. The page's
    // second look finds nothing, and a new share lands right after it.
    let held: string | null = "第一次分享的笔记";
    let looks = 0;
    let lookDone!: () => void;
    const secondLook = new Promise<void>((r) => (lookDone = r));
    let looking = false;
    vi.spyOn(backend, "takeShared").mockImplementation(async () => {
      looks++;
      const text = held;
      held = null;
      if (looks === 2) {
        looking = true;
        await secondLook;
      }
      return text;
    });
    const before = (await backend.inbox()).length;
    listenShares();
    await until(() => looking);
    held = "第二次分享的笔记";
    document.dispatchEvent(new Event("visibilitychange"));
    lookDone();
    await until(async () => (await backend.inbox()).length === before + 2);
    const titles = (await backend.inbox()).map((i) => i.title);
    expect(titles).toEqual(expect.arrayContaining(["第一次分享的笔记", "第二次分享的笔记"]));
  });

  it("saves an X link via focus even when not on Inbox and clears overlays", async () => {
    useShell.getState().open({ kind: "journal" });
    useShell.getState().setSearchOpen(true);
    useShell.getState().setChatOpen(true);
    useShell.getState().setDialog({ kind: "settings" });

    let held: string | null = null;
    vi.spyOn(backend, "takeShared").mockImplementation(async () => {
      const next = held;
      held = null;
      return next;
    });
    const before = (await backend.inbox()).length;
    listenShares();

    // Share arrives when returning via focus without a visibilitychange toggle.
    held = "https://x.com/jack/status/20";
    window.dispatchEvent(new Event("focus"));

    await until(async () => (await backend.inbox()).length === before + 1);
    const items = await backend.inbox();
    expect(items.some((i) => i.clip?.url === "https://x.com/jack/status/20")).toBe(true);
    const s = useShell.getState();
    expect(s.panes[0].tabs.find((t) => t.key === s.panes[0].active)?.target.kind).toBe("inbox");
    expect(s.searchOpen).toBe(false);
    expect(s.chatOpen).toBe(false);
    expect(s.dialog).toBeNull();
  });

  it("saves shared link immediately even while non-Inbox layout restore is still pending, then opens Inbox", async () => {
    restoreGate = new Promise<void>((r) => {
      restoreReady = r;
    });
    useShell.getState().open({ kind: "journal" });

    let held: string | null = "https://x.com/LexnLin/status/2116662591363690999";
    vi.spyOn(backend, "takeShared").mockImplementation(async () => {
      const next = held;
      held = null;
      return next;
    });
    const before = (await backend.inbox()).length;
    listenShares();

    // Must be persisted to inbox BEFORE layoutRestored() resolves.
    await until(async () => (await backend.inbox()).length === before + 1);
    expect((await backend.inbox()).some((i) => i.clip?.url.includes("x.com/LexnLin"))).toBe(true);

    // Simulate layout restore finishing with non-Inbox active tab.
    useShell.getState().open({ kind: "journal" });
    restoreReady();
    await until(() => {
      const s = useShell.getState();
      return s.panes[0].tabs.find((t) => t.key === s.panes[0].active)?.target.kind === "inbox";
    });
  });

  it("switches Inbox back to waiting tab when a share arrives after user left Inbox on archived", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(InboxView, { active: true }));
      });
      const archivedTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')][1]!;
      await act(async () => {
        archivedTab.click();
      });
      expect(archivedTab.getAttribute("aria-selected")).toBe("true");

      // User navigates away from Inbox (InboxView becomes inactive), then a share arrives.
      await act(async () => {
        root.render(createElement(InboxView, { active: false }));
      });
      let held: string | null = "X帖子标题\nhttps://x.com/someone/status/999";
      vi.spyOn(backend, "takeShared").mockImplementation(async () => {
        const next = held;
        held = null;
        return next;
      });
      listenShares();
      await act(async () => {
        root.render(createElement(InboxView, { active: true }));
      });
      await until(async () => (await backend.inbox()).some((i) => i.clip?.url === "https://x.com/someone/status/999"));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      const waitingTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')][0]!;
      expect(waitingTab.getAttribute("aria-selected")).toBe("true");
      expect(host.textContent).toContain("X帖子标题");
    } finally {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });
});
