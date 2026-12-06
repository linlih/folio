// The table of contents (design/toc.md): the heading being read, and
// jumping to a heading that is folded away or outside a focused item.
import { describe, expect, it } from "vitest";
import { initCard } from "../src/docs/card";
import { currentHeading, headingTree, sampleTocBars, visibleCurrentBid, visibleHeadings } from "../src/card/tocState";
import { focusedBid, focusKey } from "../src/editor/outliner/focus";
import { flashBlock } from "../src/editor/reveal";
import { bind, device, settle } from "./helpers";

describe("currentHeading", () => {
  const boxes = [
    { bid: "a", top: -400, height: 30 },
    { bid: "b", top: 80, height: 30 },
    { bid: "c", top: 600, height: 30 },
  ];
  it("is the last heading above the reading line", () => {
    expect(currentHeading(boxes, 150, false)).toBe("b");
    expect(currentHeading(boxes, 50, false)).toBe("a");
  });
  it("is nothing above the first heading", () => {
    expect(currentHeading([{ bid: "a", top: 300, height: 30 }], 150, false)).toBeNull();
  });
  it("is the last shown heading at the end of the page", () => {
    expect(currentHeading(boxes, 150, true)).toBe("c");
  });
  it("skips headings hidden in a collapsed item, which lie at 0", () => {
    const hidden = [{ bid: "a", top: -400, height: 30 }, { bid: "x", top: 0, height: 0 }, { bid: "b", top: 500, height: 30 }];
    expect(currentHeading(hidden, 150, false)).toBe("a");
    expect(currentHeading([...hidden.slice(0, 2)], 150, true)).toBe("a");
  });
});

async function card(html: string) {
  const doc = device(1n);
  initCard(doc, "journal", "", 1);
  const { editor } = await bind(doc);
  editor.commands.setContent(html);
  await settle();
  return editor;
}

const bidOf = (editor: Awaited<ReturnType<typeof card>>, text: string) => {
  let bid: string | null = null;
  editor.state.doc.descendants((n) => {
    if (n.type.name === "heading" && n.textContent === text) bid = n.attrs.bid as string;
    return !bid;
  });
  return bid!;
};

const collapsedOf = (editor: Awaited<ReturnType<typeof card>>, text: string) => {
  let out: boolean | null = null;
  editor.state.doc.descendants((n) => {
    if (n.type.name === "listItem" && n.firstChild?.textContent === text) out = !!n.attrs.collapsed;
    return out === null;
  });
  return out;
};

describe("jumping to a heading", () => {
  // jsdom lays nothing out and has no scrolling.
  Element.prototype.scrollIntoView ??= () => {};

  it("unfolds the collapsed items around it", async () => {
    const editor = await card('<ul><li data-collapsed="true"><p>A</p><ul><li data-collapsed="true"><p>A1</p><ul><li><h2>Deep</h2></li></ul></li></ul></li><li><p>B</p></li></ul>');
    editor.state.doc.descendants((n, pos) => {
      if (n.type.name === "listItem" && n.childCount > 1) editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "collapsed", true));
      return true;
    });
    expect(collapsedOf(editor, "A")).toBe(true);
    expect(collapsedOf(editor, "A1")).toBe(true);
    expect(flashBlock(editor.view, bidOf(editor, "Deep"), "start")).toBe(true);
    expect(collapsedOf(editor, "A")).toBe(false);
    expect(collapsedOf(editor, "A1")).toBe(false);
  });

  it("leaves a focused item that does not hold it, and keeps one that does", async () => {
    const editor = await card("<ul><li><p>A</p><ul><li><h2>In A</h2></li></ul></li><li><p>B</p><ul><li><h2>In B</h2></li></ul></li></ul>");
    let aBid = "";
    editor.state.doc.descendants((n) => {
      if (n.type.name === "listItem" && n.firstChild?.textContent === "A") aBid = n.attrs.bid as string;
      return !aBid;
    });
    editor.view.dispatch(editor.state.tr.setMeta(focusKey, { bid: aBid }));
    flashBlock(editor.view, bidOf(editor, "In A"), "start");
    expect(focusedBid(editor.state)).toBe(aBid);
    flashBlock(editor.view, bidOf(editor, "In B"), "start");
    expect(focusedBid(editor.state)).toBeNull();
  });
});

describe("heading hierarchy and collapsing", () => {
  const sample = [
    { bid: "h1a", level: 1, text: "One" },
    { bid: "h2a", level: 2, text: "One.One" },
    { bid: "h3a", level: 3, text: "One.One.One" },
    { bid: "h2b", level: 2, text: "One.Two" },
    { bid: "h1b", level: 1, text: "Two" },
    { bid: "h3b", level: 3, text: "Two.Deep" },
  ];

  it("builds parent links and relative depths including skipped levels", () => {
    const tree = headingTree(sample);
    expect(tree.map((n) => [n.bid, n.depth, n.parentBid, n.hasChildren])).toEqual([
      ["h1a", 0, null, true],
      ["h2a", 1, "h1a", true],
      ["h3a", 2, "h2a", false],
      ["h2b", 1, "h1a", false],
      ["h1b", 0, null, true],
      ["h3b", 2, "h1b", false],
    ]);

    const onlyH2H3 = headingTree([
      { bid: "a", level: 2, text: "A" },
      { bid: "b", level: 3, text: "B" },
    ]);
    expect(onlyH2H3.map((n) => [n.bid, n.depth, n.parentBid])).toEqual([
      ["a", 0, null],
      ["b", 1, "a"],
    ]);
  });

  it("filters collapsed subtrees and maps active bid to nearest visible ancestor", () => {
    const tree = headingTree(sample);
    expect(visibleHeadings(tree, new Set()).map((n) => n.bid)).toEqual(["h1a", "h2a", "h3a", "h2b", "h1b", "h3b"]);

    const collapsedH2 = new Set(["h2a"]);
    expect(visibleHeadings(tree, collapsedH2).map((n) => n.bid)).toEqual(["h1a", "h2a", "h2b", "h1b", "h3b"]);
    expect(visibleCurrentBid("h3a", tree, collapsedH2)).toBe("h2a");
    expect(visibleCurrentBid("h2b", tree, collapsedH2)).toBe("h2b");

    const collapsedBoth = new Set(["h1a", "h2a"]);
    expect(visibleHeadings(tree, collapsedBoth).map((n) => n.bid)).toEqual(["h1a", "h1b", "h3b"]);
    expect(visibleCurrentBid("h3a", tree, collapsedBoth)).toBe("h1a");
  });

  it("downsamples very long bar lists while keeping the active heading bar", () => {
    const many = headingTree(Array.from({ length: 30 }, (_, i) => ({ bid: `b${i}`, level: i % 5 === 0 ? 1 : 2, text: `H${i}` })));
    const bars = sampleTocBars(many, "b7", 12);
    expect(bars).toHaveLength(12);
    expect(bars.some((b) => b.bid === "b7")).toBe(true);
    expect(sampleTocBars(many.slice(0, 1), "b0", 12).map((b) => b.bid)).toEqual(["b0"]);
  });
});
