import { Popover } from "@base-ui/react/popover";
import { Hash, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { addCardTag, readCardTags, removeCardTag } from "../docs/card";
import type { TagInfo } from "../bindings/commands";
import type { DocHandle } from "../docs/hub";
import { backend } from "../platform";
import { matches } from "../search/pinyin";
import { isTouch } from "../shell/phone";
import { toSide, useShell } from "../shell/tabs";
import { cleanTagName, validTagName } from "../tags/rename";

/** Card-level tags under its title (`meta.tags`): open the tag page, remove a
 *  tag, or pick/create one without inserting `#tag` prose into the card body. */
export function TagRow({ handle }: { handle: DocHandle }) {
  const { t } = useTranslation();
  const [tags, setTags] = useState(() => readCardTags(handle.doc));
  useEffect(
    () =>
      handle.doc.subscribe(() =>
        setTags((prev) => {
          const next = readCardTags(handle.doc);
          return next.join("\n") === prev.join("\n") ? prev : next;
        }),
      ),
    [handle],
  );

  return (
    <div className="tag-row">
      {tags.map((name) => (
        <span key={name} className="tag-chip">
          <button
            className="tag-chip-name"
            onClick={(e) => useShell.getState().open({ kind: "tag", name }, null, toSide(e))}
          >
            <Hash size={11} strokeWidth={2.2} />
            {name}
          </button>
          <button
            className="tag-chip-remove"
            aria-label={t("tags.remove", { name })}
            title={t("tags.remove", { name })}
            onClick={() => removeCardTag(handle.doc, name)}
          >
            <X size={11} />
          </button>
        </span>
      ))}
      <TagPicker
        taken={tags}
        onPick={(name) => addCardTag(handle.doc, name)}
        className={`tag-add${tags.length > 0 ? " compact" : ""}`}
      >
        <Hash size={12} strokeWidth={2} />
        {tags.length === 0 && <span>{t("tags.add")}</span>}
      </TagPicker>
    </div>
  );
}

/** Choose an existing tag or create a new one from what was typed; `children`
 *  is the button that opens it. */
export function TagPicker({
  taken,
  onPick,
  className,
  title,
  children,
}: {
  taken: string[];
  onPick: (name: string) => void;
  className: string;
  title?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [allTags, setAllTags] = useState<TagInfo[]>([]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setIndex(0);
    let dead = false;
    void backend.tags(200).then((rows) => {
      if (!dead) setAllTags(rows);
    });
    return () => {
      dead = true;
    };
  }, [open]);

  const cleaned = cleanTagName(query);
  const valid = cleaned !== "" && validTagName(cleaned);
  const takenKeys = useMemo(() => new Set(taken.map((s) => s.toLowerCase())), [taken]);

  const options = useMemo(() => {
    const q = cleaned.toLowerCase();
    const found = allTags
      .filter((tag) => !takenKeys.has(tag.name.toLowerCase()) && matches(tag.name, q))
      .slice(0, 8)
      .map((tag) => ({ name: tag.name, count: tag.cards, isNew: false }));
    const exactKnown = allTags.some((tag) => tag.name.toLowerCase() === q);
    const exactTaken = takenKeys.has(q);
    if (valid && !exactKnown && !exactTaken) {
      return [...found, { name: cleaned, count: 0, isNew: true }];
    }
    return found;
  }, [allTags, cleaned, takenKeys, valid]);

  const pick = (name: string) => {
    setOpen(false);
    onPick(name);
  };

  const showBadName = cleaned !== "" && !valid;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className={className} title={title ?? t("tags.add")}>
        {children}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={4}>
          <Popover.Popup className="popup topic-picker">
            <input
              autoFocus={!isTouch()}
              value={query}
              placeholder={t("tags.search")}
              onChange={(e) => {
                setQuery(e.target.value);
                setIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "ArrowDown") setIndex((i) => Math.min(i + 1, options.length - 1));
                else if (e.key === "ArrowUp") setIndex((i) => Math.max(i - 1, 0));
                else if (e.key === "Enter" && options[index]) pick(options[index].name);
                else return;
                e.preventDefault();
              }}
            />
            {showBadName ? (
              <p className="topic-picker-empty">{t("tags.badName")}</p>
            ) : options.length === 0 ? (
              <p className="topic-picker-empty">{t("tags.none")}</p>
            ) : (
              <ul>
                {options.map((o, i) => (
                  <li key={`${o.isNew ? "new" : "tag"}:${o.name}`}>
                    <button
                      className={`popup-item${i === index ? " active" : ""}`}
                      onMouseEnter={() => setIndex(i)}
                      onClick={() => pick(o.name)}
                    >
                      {o.isNew ? <Plus size={13} /> : <Hash size={13} />}
                      <span>{o.isNew ? t("tags.create", { name: o.name }) : o.name}</span>
                      {!o.isNew && o.count > 0 && <span className="topic-count">{o.count}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
