// Highlighted callout blocks (`info`, `tip`, `warn`, `danger`), modeled as
// container blocks in LoroTree alongside blockquotes.

import { InputRule, mergeAttributes, Node, type CommandProps } from "@tiptap/core";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import i18n from "../i18n";
import { insertAfterLine } from "./outliner/tree";

export const CALLOUT_TONES = ["info", "tip", "warn", "danger"] as const;
export type CalloutTone = (typeof CALLOUT_TONES)[number];

export function isCalloutTone(v: unknown): v is CalloutTone {
  return CALLOUT_TONES.includes(v as CalloutTone);
}

export function nextCalloutTone(tone: CalloutTone): CalloutTone {
  const i = CALLOUT_TONES.indexOf(tone);
  return CALLOUT_TONES[(i + 1) % CALLOUT_TONES.length];
}

const CALLOUT_PREFIX = /^(?:\[!(info|note|tip|warn|warning|danger|caution)\]|!!)\s$/i;

function toneFromToken(raw: string | undefined): CalloutTone {
  switch (raw?.toLowerCase()) {
    case "tip":
      return "tip";
    case "warn":
    case "warning":
      return "warn";
    case "danger":
    case "caution":
      return "danger";
    default:
      return "info";
  }
}

const TONE_SVG: Record<CalloutTone, string> = {
  info: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 9v5M10 6.2h.01"/></svg>`,
  tip: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 14.5h5M8 17h4M10 3a4.5 4.5 0 00-2.5 8.2c.4.3.7.8.7 1.3v.5h3.6v-.5c0-.5.3-1 .7-1.3A4.5 4.5 0 0010 3z"/></svg>`,
  warn: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5L2.8 16h14.4L10 3.5z"/><path d="M10 8.5v3.5M10 14h.01"/></svg>`,
  danger: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 6.5v4.5M10 13.5h.01"/></svg>`,
};

function findCallout($pos: ResolvedPos): { node: PMNode; pos: number; depth: number } | null {
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d);
    if (node.type.name === "callout") return { node, pos: $pos.before(d), depth: d };
  }
  return null;
}

/** Inserts a callout at the cursor and places the caret inside its paragraph. */
export function insertCallout(tr: Transaction, tone: CalloutTone = "info"): Transaction {
  const { callout, paragraph } = tr.doc.type.schema.nodes;
  if (!callout || !paragraph) return tr;
  const created = callout.create({ tone }, paragraph.create());
  const beforeSteps = tr.steps.length;
  insertAfterLine(tr, created, false);
  // Find the newly inserted callout position in the transformed doc.
  for (let i = beforeSteps; i < tr.steps.length; i++) {
    const step = tr.steps[i] as { from?: number; to?: number; slice?: { content?: { firstChild?: PMNode | null } } };
    if (typeof step.from === "number" && step.slice?.content?.firstChild?.type.name === "callout") {
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(step.from + 2, tr.doc.content.size))));
      return tr;
    }
  }
  return tr;
}

const calloutPluginKey = new PluginKey("calloutBadge");

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: {
      insertCallout: (tone?: CalloutTone) => ReturnType;
      setCalloutTone: (tone: CalloutTone) => ReturnType;
    };
  }
}

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      tone: {
        default: "info" as CalloutTone,
        parseHTML: (el) => {
          const t = el.getAttribute("data-tone");
          return isCalloutTone(t) ? t : "info";
        },
        renderHTML: (attrs) => ({ "data-tone": isCalloutTone(attrs.tone) ? attrs.tone : "info" }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "callout", class: "callout" }), 0];
  },

  addCommands() {
    return {
      insertCallout:
        (tone: CalloutTone = "info") =>
        ({ state, dispatch }: CommandProps) => {
          if (dispatch) dispatch(insertCallout(state.tr, tone).scrollIntoView());
          return true;
        },
      setCalloutTone:
        (tone: CalloutTone) =>
        ({ state, dispatch }: CommandProps) => {
          const found = findCallout(state.selection.$head);
          if (!found) return false;
          if (dispatch) dispatch(state.tr.setNodeAttribute(found.pos, "tone", tone));
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { $head, empty } = editor.state.selection;
        if (!empty || $head.parent.type.name !== "paragraph" || $head.parent.content.size !== 0) return false;
        const found = findCallout($head);
        if (!found || $head.depth !== found.depth + 1) return false;
        const idx = $head.index(found.depth);
        // Double-Enter at the end of a callout lifts cleanly out into the parent container.
        if (found.node.childCount < 2 || idx !== found.node.childCount - 1) return false;
        const tr = editor.state.tr;
        const trimmed = found.node.content.cut(0, found.node.content.size - $head.parent.nodeSize);
        const after = tr.doc.type.schema.nodes.paragraph.create();
        const nextCallout = found.node.type.create(found.node.attrs, trimmed);
        tr.replaceWith(found.pos, found.pos + found.node.nodeSize, [nextCallout, after]);
        tr.setSelection(TextSelection.near(tr.doc.resolve(found.pos + nextCallout.nodeSize + 1)));
        editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
      Backspace: ({ editor }) => {
        const { selection } = editor.state;
        const { $head, empty } = selection;
        if (!empty || $head.parentOffset !== 0) return false;
        const found = findCallout($head);
        if (!found || $head.depth !== found.depth + 1 || $head.index(found.depth) !== 0) return false;
        // Lift the first child out of a callout when pressing Backspace at its very start.
        const first = found.node.firstChild;
        if (!first) return false;
        const tr = editor.state.tr;
        if (found.node.childCount === 1) {
          tr.replaceWith(found.pos, found.pos + found.node.nodeSize, first);
          tr.setSelection(TextSelection.near(tr.doc.resolve(found.pos + 1)));
        } else {
          const rest = found.node.content.cut(first.nodeSize);
          tr.replaceWith(found.pos, found.pos + found.node.nodeSize, [first, found.node.type.create(found.node.attrs, rest)]);
          tr.setSelection(TextSelection.near(tr.doc.resolve(found.pos + 1)));
        }
        editor.view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },

  addInputRules() {
    return [
      new InputRule({
        find: CALLOUT_PREFIX,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          if (findCallout($from) || $from.parent.type.spec.code) return null;
          const tone = toneFromToken(match[1]);
          state.tr.delete(range.from, range.to);
          insertCallout(state.tr, tone);
        },
      }),
    ];
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: calloutPluginKey,
        props: {
          decorations(state) {
            const decs: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name !== "callout") return;
              const tone: CalloutTone = isCalloutTone(node.attrs.tone) ? node.attrs.tone : "info";
              decs.push(
                Decoration.widget(
                  pos + 1,
                  (view) => {
                    const btn = document.createElement("button");
                    btn.type = "button";
                    btn.className = "callout-badge";
                    btn.contentEditable = "false";
                    btn.dataset.calloutPos = String(pos);
                    const label = i18n.t(`callout.tones.${tone}`);
                    btn.setAttribute("aria-label", i18n.t("callout.cycleTone", { tone: label }));
                    btn.title = `${label} · ${i18n.t("callout.switchHint")}`;
                    btn.innerHTML = TONE_SVG[tone];
                    btn.addEventListener("mousedown", (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      let calloutPos = pos;
                      try {
                        const domPos = view.posAtDOM(btn, 0);
                        const $p = view.state.doc.resolve(domPos);
                        const found = findCallout($p);
                        if (found) calloutPos = found.pos;
                      } catch {
                        // Fall back to captured pos in headless DOM.
                      }
                      const nodeAt = view.state.doc.nodeAt(calloutPos);
                      if (!nodeAt || nodeAt.type.name !== "callout") return;
                      const current: CalloutTone = isCalloutTone(nodeAt.attrs.tone) ? nodeAt.attrs.tone : "info";
                      view.dispatch(view.state.tr.setNodeAttribute(calloutPos, "tone", nextCalloutTone(current)));
                    });
                    return btn;
                  },
                  { side: -1, ignoreSelection: true, key: `callout-${pos}-${tone}` },
                ),
              );
            });
            return DecorationSet.create(state.doc, decs);
          },
        },
      }),
    ];
  },
});
