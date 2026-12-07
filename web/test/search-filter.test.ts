import { LoroDoc } from "loro-crdt";
import { describe, expect, it } from "vitest";
import { addCardTopic } from "../src/docs/card";
import { DEFAULT_SEARCH_SCOPE, isSearchScope, normalizeSearchScope, SEARCH_SCOPES } from "../src/search/scope";
import { filtering, toFilter } from "../src/search/SearchPalette";
import { memoryBackend } from "../src/platform/memory";

describe("search filters", () => {
  const now = new Date(2026, 10, 8, 15, 0);

  it("orders scopes as cards, journal, inbox, all and defaults to cards", () => {
    expect(SEARCH_SCOPES).toEqual(["cards", "journal", "inbox", "all"]);
    expect(DEFAULT_SEARCH_SCOPE).toBe("cards");
    expect(isSearchScope("inbox")).toBe(true);
    expect(isSearchScope("unknown")).toBe(false);
    expect(normalizeSearchScope("inbox")).toBe("inbox");
    expect(normalizeSearchScope("invalid")).toBe("cards");
  });

  it("turn the bar's choices into the host's filter", () => {
    expect(toFilter("all", "any", "", false, now)).toEqual({ scope: "all", tag: null, since: null, newestFirst: false });
    expect(toFilter("journal", "week", "读书", true, now)).toEqual({ scope: "journal", tag: "读书", since: now.getTime() - 7 * 86_400_000, newestFirst: true });
    expect(toFilter("inbox", "any", "", false, now)).toEqual({ scope: "inbox", tag: null, since: null, newestFirst: false });
    expect(toFilter("all", "year", "", false, now).since).toBe(new Date(2026, 0, 1).getTime());
  });

  it("count sorting alone as no narrowing", () => {
    expect(filtering(toFilter("all", "any", "", true, now))).toBe(false);
    expect(filtering(toFilter("cards", "any", "", false, now))).toBe(true);
    expect(filtering(toFilter("cards", "any", "", false, now), "cards")).toBe(false);
    expect(filtering(toFilter("all", "any", "", false, now), "cards")).toBe(false);
    expect(filtering(toFilter("inbox", "any", "", false, now), "cards")).toBe(true);
    expect(filtering(toFilter("journal", "any", "", false, now), "cards")).toBe(true);
    expect(filtering(toFilter("all", "month", "", false, now))).toBe(true);
    expect(filtering(toFilter("all", "any", "x", false, now))).toBe(true);
  });

  it("narrow the web mode's search and isolate inbox from cards", async () => {
    let t = 1000;
    const b = memoryBackend(() => t);
    const old = await b.createCard("plan old");
    t = 5000;
    const fresh = await b.createCard("plan new");
    t = 6000;
    const clipped = await b.clipCreate("plan clip", { url: "https://example.com/plan", site: "", author: "", excerpt: "" }, "");
    t = 7000;
    const archived = await b.clipCreate("plan archived", { url: "https://example.com/archived", site: "", author: "", excerpt: "" }, "");
    await b.setInboxPlace(archived, "archived");
    t = 8000;
    const topicClip = await b.clipCreate("plan topic", { url: "https://example.com/topic", site: "", author: "", excerpt: "" }, "");
    const snap = await b.docSnapshot(topicClip);
    const doc = new LoroDoc();
    doc.setPeerId(9n);
    doc.import(snap!);
    addCardTopic(doc, "topic-read");
    doc.commit();
    await b.applyUpdate(topicClip, "card", doc.export({ mode: "update" }));

    const ids = async (q: string, f: Parameters<typeof b.search>[2]) => (await b.search(q, 20, f)).map((h) => h.cardId);
    expect(await ids("plan", {})).toEqual([old, fresh, clipped, archived, topicClip]);
    expect(await ids("plan", { scope: "cards" })).toEqual([old, fresh, topicClip]);
    expect(await ids("plan", { scope: "inbox" })).toEqual([clipped, archived]);
    expect(await ids("plan", { newestFirst: true })).toEqual([topicClip, archived, clipped, fresh, old]);
    expect(await ids("plan", { since: 2000, scope: "cards" })).toEqual([fresh, topicClip]);
    expect(await ids("plan", { scope: "journal" })).toEqual([]);
    expect(await ids("", { scope: "cards" })).toEqual([topicClip, fresh, old]);
    expect(await ids("", { scope: "inbox" })).toEqual([archived, clipped]);
    expect(await ids("", {})).toEqual([]);
  });
});
