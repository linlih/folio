// Markdown inline and outline shortcuts, paste parsing, and IME commit support.

import { Extension, InputRule, PasteRule, getMarksBetween, markInputRule, markPasteRule } from "@tiptap/core";
import { Blockquote } from "@tiptap/extension-blockquote";
import { Bold } from "@tiptap/extension-bold";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { Italic } from "@tiptap/extension-italic";
import { isAllowedUri } from "@tiptap/extension-link";
import { InlineMath } from "@tiptap/extension-mathematics";
import { Strike } from "@tiptap/extension-strike";
import type { Mark, MarkType, Node as PMNode, Schema } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { insertAfterLine, itemAt } from "./outliner/tree";

type DelimKind = "boldItalic" | "bold" | "italic" | "strike";

interface InlineMatch {
  index: number;
  text: string;
  replaceWith: string;
  data?: Record<string, unknown>;
}

const ASCII_WORD = /[A-Za-z0-9_]/;
const PURE_NUMBER = /^\d+(?:[.,]\d+)?$/;
const CURRENCY_AFTER = /\d/;
const QUOTE_PREFIX = /^>\s$/;
const HR_PREFIX = /^(?:---|—-|___\s|\*\*\*\s)$/;
const CODE_FENCE_PREFIX = /^\s*```([a-zA-Z0-9_-]*)\s$/;
const MD_LINK_END = /\[([^[\]]+)\]\(((?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"(.*?)"|'(.*?)'|“(.*?)”|‘(.*?)’))?\)$/;
const MD_LINK_GLOBAL = /\[([^[\]]+)\]\(((?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"(.*?)"|'(.*?)'|“(.*?)”|‘(.*?)’))?\)/g;

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) backslashes++;
  return backslashes % 2 === 1;
}

function isWordBoundaryOk(char: string | undefined, delimChar: string): boolean {
  if (!char) return true;
  if (delimChar === "_") return !ASCII_WORD.test(char);
  return char !== delimChar;
}

function validInner(inner: string, delim: string): boolean {
  if (!inner || /^\s|\s$/.test(inner)) return false;
  if (inner.includes("\n")) return false;
  // Avoid matching `**a**b**` across an inner delimiter run of the same length.
  if (delim.length === 1 && inner.includes(delim)) return false;
  if (delim.length > 1 && inner.includes(delim)) return false;
  return true;
}

/** Finds all non-overlapping delimiter matches for `delim` (e.g. `**`, `_`, `~~`). */
function findDelimited(text: string, delim: string, checkAfter: boolean): InlineMatch[] {
  const out: InlineMatch[] = [];
  const dChar = delim[0];
  const dLen = delim.length;
  let i = 0;
  while (i <= text.length - dLen * 2 - 1) {
    if (text.startsWith(delim, i) && !isEscaped(text, i) && isWordBoundaryOk(text[i - 1], dChar)) {
      let j = i + dLen;
      let matched = false;
      while (j <= text.length - dLen) {
        if (text[j] === "\n") break;
        if (text.startsWith(delim, j) && !isEscaped(text, j)) {
          const after = text[j + dLen];
          const inner = text.slice(i + dLen, j);
          if ((!checkAfter || isWordBoundaryOk(after, dChar)) && validInner(inner, delim)) {
            out.push({
              index: i,
              text: text.slice(i, j + dLen),
              replaceWith: inner,
            });
            i = j + dLen;
            matched = true;
            break;
          }
        }
        j++;
      }
      if (matched) continue;
    }
    i++;
  }
  return out;
}

function findEndingDelimited(text: string, delim: string): InlineMatch | null {
  const dLen = delim.length;
  if (!text.endsWith(delim) || isEscaped(text, text.length - dLen)) return null;
  const closePos = text.length - dLen;
  const dChar = delim[0];
  // Scan backwards for the closest valid opening delimiter.
  for (let i = closePos - 1; i >= 0; i--) {
    if (text[i] === "\n") return null;
    if (text.startsWith(delim, i) && !isEscaped(text, i) && isWordBoundaryOk(text[i - 1], dChar)) {
      const inner = text.slice(i + dLen, closePos);
      if (validInner(inner, delim)) {
        return { index: i, text: text.slice(i), replaceWith: inner };
      }
    }
  }
  return null;
}

function validMathLatex(latex: string): boolean {
  if (!latex || /^\s|\s$/.test(latex) || latex.includes("\n")) return false;
  if (PURE_NUMBER.test(latex)) return false;
  return true;
}

function findInlineMathMatches(text: string, checkAfter: boolean): InlineMatch[] {
  const out: InlineMatch[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== "$" || isEscaped(text, i)) {
      i++;
      continue;
    }
    const isDouble = text[i + 1] === "$";
    const dLen = isDouble ? 2 : 1;
    // Do not start inside a longer run of `$` (e.g. `$$$` block math or 2nd `$` of `$$`).
    if (text[i - 1] === "$" || (isDouble && text[i + 2] === "$")) {
      i++;
      continue;
    }
    let j = i + dLen;
    let matched = false;
    while (j < text.length) {
      if (text[j] === "\n") break;
      if (text[j] === "$" && !isEscaped(text, j)) {
        if (isDouble) {
          if (text[j + 1] === "$" && text[j + 2] !== "$") {
            const latex = text.slice(i + 2, j);
            if (validMathLatex(latex)) {
              out.push({ index: i, text: text.slice(i, j + 2), replaceWith: latex, data: { latex } });
              i = j + 2;
              matched = true;
              break;
            }
          }
        } else {
          if (text[j + 1] !== "$" && (!checkAfter || !CURRENCY_AFTER.test(text[j + 1] ?? ""))) {
            const latex = text.slice(i + 1, j);
            if (validMathLatex(latex)) {
              out.push({ index: i, text: text.slice(i, j + 1), replaceWith: latex, data: { latex } });
              i = j + 1;
              matched = true;
              break;
            }
          }
        }
      }
      j++;
    }
    if (!matched) i++;
  }
  return out;
}

function findEndingInlineMath(text: string): InlineMatch | null {
  if (!text.endsWith("$")) return null;
  const isDouble = text.endsWith("$$") && !text.endsWith("$$$");
  const dLen = isDouble ? 2 : 1;
  if (isEscaped(text, text.length - dLen)) return null;
  if (!isDouble && text.length >= 2 && text[text.length - 2] === "$") return null;
  const closePos = text.length - dLen;
  for (let i = closePos - 1; i >= 0; i--) {
    if (text[i] === "\n") return null;
    if (text[i] !== "$" || isEscaped(text, i)) continue;
    if (isDouble) {
      if (i > 0 && text[i - 1] === "$" && text[i - 2] !== "$") {
        const start = i - 1;
        const latex = text.slice(start + 2, closePos);
        if (!latex.includes("$") && validMathLatex(latex)) {
          return { index: start, text: text.slice(start), replaceWith: latex, data: { latex } };
        }
      }
    } else if (text[i - 1] !== "$" && text[i + 1] !== "$") {
      const latex = text.slice(i + 1, closePos);
      if (!latex.includes("$") && validMathLatex(latex)) {
        return { index: i, text: text.slice(i), replaceWith: latex, data: { latex } };
      }
    }
  }
  return null;
}

function hasExcludedMark(doc: PMNode, from: number, to: number, textStart: number, types: MarkType[]): boolean {
  const existing = getMarksBetween(from, to, doc);
  return types.some((markType) =>
    existing.some((item) => item.to > textStart && item.mark.type !== markType && item.mark.type.excludes(markType)),
  );
}

function multiMarkRuleHandler(
  state: import("@tiptap/pm/state").EditorState,
  range: { from: number; to: number },
  match: RegExpMatchArray,
  types: (schema: Schema) => MarkType[],
  clearStoredMarks: boolean,
): null | undefined {
  const capture = match[match.length - 1];
  if (!capture) return null;
  const { tr } = state;
  const resolvedTypes = types(state.schema);
  const textStart = range.from + match[0].indexOf(capture);
  const textEnd = textStart + capture.length;
  if (hasExcludedMark(state.doc, range.from, range.to, textStart, resolvedTypes)) return null;
  if (textEnd < range.to) tr.delete(textEnd, range.to);
  if (textStart > range.from) tr.delete(range.from, textStart);
  const markEnd = range.from + capture.length;
  for (const markType of resolvedTypes) {
    tr.addMark(range.from, markEnd, markType.create());
    if (clearStoredMarks) tr.removeStoredMark(markType);
  }
}

function multiMarkInputRule(find: (text: string) => InlineMatch | null, types: (schema: Schema) => MarkType[]): InputRule {
  return new InputRule({
    find,
    handler: ({ state, range, match }) => multiMarkRuleHandler(state, range, match, types, true),
  });
}

function multiMarkPasteRule(
  find: (text: string) => InlineMatch[],
  types: (schema: Schema) => MarkType[],
): PasteRule {
  return new PasteRule({
    find: (text) => find(text),
    handler: ({ state, range, match }) => multiMarkRuleHandler(state, range, match, types, false),
  });
}

function applyMathInput(tr: Transaction, range: { from: number; to: number }, latex: string, mathType: PMNode["type"]) {
  tr.replaceWith(range.from, range.to, mathType.create({ latex }));
}

export const FolioBold = Bold.extend({
  addInputRules() {
    return [
      multiMarkInputRule(
        (text) => findEndingDelimited(text, "***") ?? findEndingDelimited(text, "___"),
        (s) => [s.marks.bold, s.marks.italic].filter(Boolean),
      ),
      markInputRule({
        find: (text) => findEndingDelimited(text, "**") ?? findEndingDelimited(text, "__"),
        type: this.type,
      }),
    ];
  },
  addPasteRules() {
    return [
      multiMarkPasteRule(
        (text) => [...findDelimited(text, "***", true), ...findDelimited(text, "___", true)],
        (s) => [s.marks.bold, s.marks.italic].filter(Boolean),
      ),
      markPasteRule({
        find: (text) => [...findDelimited(text, "**", true), ...findDelimited(text, "__", true)],
        type: this.type,
      }),
    ];
  },
});

export const FolioItalic = Italic.extend({
  addInputRules() {
    return [
      markInputRule({
        find: (text) => findEndingDelimited(text, "*") ?? findEndingDelimited(text, "_"),
        type: this.type,
      }),
    ];
  },
  addPasteRules() {
    return [
      markPasteRule({
        find: (text) => [...findDelimited(text, "*", true), ...findDelimited(text, "_", true)],
        type: this.type,
      }),
    ];
  },
});

export const FolioStrike = Strike.extend({
  addInputRules() {
    return [
      markInputRule({
        find: (text) => findEndingDelimited(text, "~~"),
        type: this.type,
      }),
    ];
  },
  addPasteRules() {
    return [
      markPasteRule({
        find: (text) => findDelimited(text, "~~", true),
        type: this.type,
      }),
    ];
  },
});

export const FolioInlineMath = InlineMath.extend({
  addInputRules() {
    return [
      new InputRule({
        find: findEndingInlineMath,
        handler: ({ state, range, match }) => {
          const latex = (match as RegExpExecArray & { data?: { latex?: string } }).data?.latex;
          if (!latex) return null;
          applyMathInput(state.tr, range, latex, this.type);
        },
      }),
    ];
  },
  addPasteRules() {
    return [
      new PasteRule({
        find: (text) => findInlineMathMatches(text, true),
        handler: ({ state, range, match }) => {
          const latex = (match as RegExpMatchArray & { data?: { latex?: string } }).data?.latex;
          if (!latex) return null;
          applyMathInput(state.tr, range, latex, this.type);
        },
      }),
    ];
  },
});

export const FolioBlockquote = Blockquote.extend({
  addInputRules() {
    const parentRules = this.parent?.() ?? [];
    return [
      ...parentRules,
      new InputRule({
        find: QUOTE_PREFIX,
        handler: ({ state, range }) => {
          const { $from } = state.selection;
          const item = itemAt($from);
          if (!item || $from.parent !== item.node.firstChild) return null;
          state.tr.delete(range.from, range.to);
          state.tr.setNodeAttribute(item.pos, "display", "quote");
        },
      }),
    ];
  },
});

export const FolioHorizontalRule = HorizontalRule.extend({
  addInputRules() {
    const parentRules = this.parent?.() ?? [];
    return [
      ...parentRules,
      new InputRule({
        find: HR_PREFIX,
        handler: ({ state, range }) => {
          const { $from } = state.selection;
          const item = itemAt($from);
          if (!item || $from.parent !== item.node.firstChild) return null;
          state.tr.delete(range.from, range.to);
          insertAfterLine(state.tr, this.type.create());
        },
      }),
    ];
  },
});

interface ParsedToken {
  start: number;
  end: number;
  build: (schema: Schema, inherited: readonly Mark[]) => PMNode[];
}

function appendMark(marks: readonly Mark[], mark: Mark): Mark[] {
  return marks.some((m) => m.eq(mark)) ? [...marks] : [...marks, mark];
}

function findNextInlineToken(schema: Schema, text: string, pos: number): ParsedToken | null {
  let best: ParsedToken | null = null;
  const consider = (tok: ParsedToken | null) => {
    if (!tok) return;
    if (!best || tok.start < best.start) best = tok;
  };

  // Inline code: `code` (no inner markdown parsing).
  if (schema.marks.code) {
    const sub = text.slice(pos);
    const m = /`([^`\n]+)`(?!`)/.exec(sub);
    if (m && !isEscaped(text, pos + m.index) && text[pos + m.index - 1] !== "`") {
      const start = pos + m.index;
      const content = m[1];
      consider({
        start,
        end: start + m[0].length,
        build: (s) => [s.text(content, [s.marks.code.create()])],
      });
    }
  }

  // Inline math: $$latex$$ or $latex$.
  if (schema.nodes.inlineMath) {
    const math = findInlineMathMatches(text.slice(pos), true)[0];
    if (math) {
      const start = pos + math.index;
      const latex = String(math.data?.latex ?? math.replaceWith);
      consider({
        start,
        end: start + math.text.length,
        build: (s) => [s.nodes.inlineMath.create({ latex })],
      });
    }
  }

  // Markdown link: [label](href "title") — not image `![...]`, not wiki `[[...]]`.
  if (schema.marks.link) {
    MD_LINK_GLOBAL.lastIndex = pos;
    let m: RegExpExecArray | null;
    while ((m = MD_LINK_GLOBAL.exec(text)) !== null) {
      const idx = m.index;
      const prev = text[idx - 1];
      if (prev === "!" || prev === "[" || isEscaped(text, idx)) continue;
      const [, label, href, q1, q2, q3, q4] = m;
      if (!label.trim() || !isAllowedUri(href, [])) continue;
      const title = q1 ?? q2 ?? q3 ?? q4 ?? null;
      consider({
        start: idx,
        end: idx + m[0].length,
        build: (s, inherited) =>
          parseInlineList(s, label, appendMark(inherited, s.marks.link.create({ href, title }))),
      });
      break;
    }
  }

  const delimSpecs: { delim: string; kind: DelimKind }[] = [
    { delim: "***", kind: "boldItalic" },
    { delim: "___", kind: "boldItalic" },
    { delim: "**", kind: "bold" },
    { delim: "__", kind: "bold" },
    { delim: "~~", kind: "strike" },
    { delim: "*", kind: "italic" },
    { delim: "_", kind: "italic" },
  ];
  const sub = text.slice(pos);
  for (const spec of delimSpecs) {
    const m = findDelimited(sub, spec.delim, true)[0];
    if (!m) continue;
    const absStart = pos + m.index;
    // Check character immediately before `pos` when match begins at `0` in `sub`.
    if (m.index === 0 && !isWordBoundaryOk(text[absStart - 1], spec.delim[0])) continue;
    consider({
      start: absStart,
      end: absStart + m.text.length,
      build: (s, inherited) => {
        let marks = [...inherited];
        if ((spec.kind === "bold" || spec.kind === "boldItalic") && s.marks.bold) marks = appendMark(marks, s.marks.bold.create());
        if ((spec.kind === "italic" || spec.kind === "boldItalic") && s.marks.italic) marks = appendMark(marks, s.marks.italic.create());
        if (spec.kind === "strike" && s.marks.strike) marks = appendMark(marks, s.marks.strike.create());
        return parseInlineList(s, m.replaceWith, marks);
      },
    });
  }

  return best;
}

function parseInlineList(schema: Schema, text: string, inherited: readonly Mark[]): PMNode[] {
  const out: PMNode[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const tok = findNextInlineToken(schema, text, cursor);
    if (!tok) {
      out.push(schema.text(text.slice(cursor), inherited.length ? inherited : undefined));
      break;
    }
    if (tok.start > cursor) {
      out.push(schema.text(text.slice(cursor, tok.start), inherited.length ? inherited : undefined));
    }
    out.push(...tok.build(schema, inherited));
    cursor = tok.end;
  }
  return out;
}

/** Converts a single line of inline Markdown text into ProseMirror inline nodes. */
export function parseInlineMarkdown(schema: Schema, text: string): PMNode[] | null {
  if (!text) return null;
  const nodes = parseInlineList(schema, text, []);
  return nodes.length ? nodes : null;
}

function convertMarkdownLinkAt(tr: Transaction, schema: Schema, endPos: number, extraCloseParen: number): boolean {
  const linkMark = schema.marks.link;
  if (!linkMark) return false;
  const $end = tr.doc.resolve(endPos);
  if ($end.parent.type.spec.code) return false;
  const blockStart = $end.start();
  const textBefore = tr.doc.textBetween(blockStart, endPos, "\ufffc", "\ufffc") + (extraCloseParen ? ")" : "");
  const m = MD_LINK_END.exec(textBefore);
  if (!m) return false;
  const idx = m.index;
  if (textBefore[idx - 1] === "!" || textBefore[idx - 1] === "[" || isEscaped(textBefore, idx)) return false;
  const [, label, href, q1, q2, q3, q4] = m;
  if (!label.trim() || !isAllowedUri(href, [])) return false;
  const from = blockStart + idx;
  const to = endPos + extraCloseParen;
  if (getMarksBetween(from, to, tr.doc).some((item) => item.mark.type.spec.code)) return false;
  const title = q1 ?? q2 ?? q3 ?? q4 ?? null;
  const labelNode = schema.text(label, [linkMark.create({ href, title })]);
  tr.replaceWith(from, to, labelNode);
  tr.removeStoredMark(linkMark);
  return true;
}

function overlapsCompose(tokStart: number, tokEnd: number, composeFrom: number, composeTo: number): boolean {
  if (composeFrom === composeTo) return tokEnd === composeTo;
  return tokEnd > composeFrom && tokStart <= composeTo;
}

function convertInlineInRange(
  tr: Transaction,
  schema: Schema,
  rangeFrom: number,
  rangeTo: number,
  endPos: number,
): boolean {
  const $pos = tr.doc.resolve(endPos);
  if ($pos.parent.type.spec.code) return false;
  const blockStart = $pos.start();
  const blockEnd = $pos.end();
  const textNodes: { pos: number; text: string; marks: readonly Mark[] }[] = [];
  tr.doc.nodesBetween(blockStart, blockEnd, (node, pos) => {
    if (!node.isText || !node.text) return;
    if (node.marks.some((m) => m.type.spec.code || m.type.name === "link")) return;
    textNodes.push({ pos, text: node.text, marks: node.marks });
  });
  if (!textNodes.length) return false;

  const stepStart = tr.steps.length;
  let changed = false;
  for (let idx = textNodes.length - 1; idx >= 0; idx--) {
    const run = textNodes[idx];
    const runStart = run.pos;
    const runEnd = run.pos + run.text.length;
    if (runEnd < rangeFrom || runStart > rangeTo) continue;

    // Only convert inline tokens that overlap the newly inserted/composed range so
    // prior literal markers (for instance undone with Backspace) remain untouched.
    const replacements: { from: number; to: number; nodes: PMNode[] }[] = [];
    let cursor = 0;
    while (cursor < run.text.length) {
      const tok = findNextInlineToken(schema, run.text, cursor);
      if (!tok) break;
      if (overlapsCompose(runStart + tok.start, runStart + tok.end, rangeFrom, rangeTo)) {
        replacements.push({
          from: runStart + tok.start,
          to: runStart + tok.end,
          nodes: tok.build(schema, run.marks),
        });
      }
      cursor = tok.end;
    }
    for (let r = replacements.length - 1; r >= 0; r--) {
      const rep = replacements[r];
      tr.replaceWith(rep.from, rep.to, rep.nodes);
      changed = true;
    }
  }
  if (!changed) return false;
  const mappedEnd = tr.mapping.slice(stepStart).map(endPos);
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(mappedEnd, tr.doc.content.size))));
  return true;
}

/** Handles `[label](url)` completion over Autopair's `)`, multi-char `insertText`,
 *  and IME `compositionend` inline Markdown conversion, plus ```` ```lang ```` fences
 *  inside outline items. */
export const MarkdownInput = Extension.create({
  name: "markdownInput",
  priority: 1100,
  addInputRules() {
    return [
      new InputRule({
        find: CODE_FENCE_PREFIX,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          const item = itemAt($from);
          if (!item || $from.parent !== item.node.firstChild) return null;
          const codeBlock = state.schema.nodes.codeBlock;
          if (!codeBlock) return null;
          const language = match[1] || null;
          state.tr.delete(range.from, range.to);
          insertAfterLine(state.tr, codeBlock.create({ language }), true);
        },
      }),
    ];
  },
  addProseMirrorPlugins() {
    let composeStartPos: number | null = null;
    return [
      new Plugin({
        key: new PluginKey("markdownInput"),
        props: {
          handleTextInput(view, from, to, text) {
            if (view.composing) return false;
            if (text === ")" && from === to) {
              const next = view.state.doc.textBetween(to, Math.min(to + 1, view.state.doc.content.size));
              if (next !== ")") return false;
              const tr = view.state.tr;
              if (!convertMarkdownLinkAt(tr, view.state.schema, from, 1)) return false;
              view.dispatch(tr.setMeta("inputRule", true));
              return true;
            }
            if (text.length > 1 && !text.includes("\n")) {
              const tr = view.state.tr.insertText(text, from, to);
              const endPos = from + text.length;
              if (convertInlineInRange(tr, view.state.schema, from, endPos, endPos)) {
                view.dispatch(tr.setMeta("inputRule", true));
                return true;
              }
            }
            return false;
          },
          handleDOMEvents: {
            compositionstart(view) {
              composeStartPos = view.state.selection.from;
              return false;
            },
            compositionend(view, event) {
              const recordedStart = composeStartPos;
              composeStartPos = null;
              const dataLen = typeof event.data === "string" ? event.data.length : 0;
              setTimeout(() => {
                if (view.isDestroyed || view.composing) return;
                const { selection } = view.state;
                if (!selection.empty) return;
                const endPos = selection.from;
                const startPos = recordedStart !== null ? Math.min(recordedStart, endPos) : Math.max(0, endPos - dataLen);
                const tr = view.state.tr;
                if (!convertInlineInRange(tr, view.state.schema, startPos, endPos, endPos)) return;
                view.dispatch(tr.setMeta("inputRule", true));
              });
              return false;
            },
          },
        },
      }),
    ];
  },
});
