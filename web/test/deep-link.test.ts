import { describe, expect, it } from "vitest";
import { parseDeepLink } from "../src/shell/deepLink";

describe("widget deep links", () => {
  it("parses supported folio:// widget routes", () => {
    expect(parseDeepLink("folio://capture")).toEqual({ kind: "capture" });
    expect(parseDeepLink("folio://search")).toEqual({ kind: "search" });
    expect(parseDeepLink("folio://inbox")).toEqual({ kind: "inbox" });
    expect(parseDeepLink("folio://inbox/paste")).toEqual({ kind: "inboxPaste" });
    expect(parseDeepLink("folio://journal/today")).toEqual({ kind: "journalToday" });
    expect(parseDeepLink("folio://journal")).toEqual({ kind: "journalToday" });
    expect(parseDeepLink("folio://tasks")).toEqual({ kind: "tasks" });
    expect(parseDeepLink("folio://card/abc-123?bid=blk-9")).toEqual({ kind: "card", cardId: "abc-123", bid: "blk-9" });
    expect(parseDeepLink("folio://card/journal%3A2026-12-12")).toEqual({ kind: "card", cardId: "journal:2026-12-12", bid: null });
  });

  it("ignores unknown or non-folio URLs", () => {
    expect(parseDeepLink("https://example.com")).toBeNull();
    expect(parseDeepLink("folio://card")).toBeNull();
    expect(parseDeepLink("folio://unknown")).toBeNull();
    expect(parseDeepLink("not a url")).toBeNull();
  });
});
