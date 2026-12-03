import { type ManageGroups, type Payee, unusedLabel } from "@budget/schema/payees";
import { RENAMING } from "@budget/schema/rename-rules";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "../shell/icons";
import { useWindowedRows } from "./manage-payees-window";
import { GearIcon } from "./rename-rules-icons";

export type GroupKey = "payees" | "transfers" | "hidden";
export const GROUP_LABEL: Record<GroupKey, string> = {
  payees: "Payees",
  transfers: "Transfer Payees",
  hidden: "Hidden Payees",
};
const ORDER: GroupKey[] = ["payees", "transfers", "hidden"];
const ROW = 33;

type Item =
  | { kind: "header"; group: GroupKey }
  | { kind: "row"; payee: Payee; group: GroupKey }
  | { kind: "unused" };
const itemKey = (i: Item) =>
  i.kind === "header" ? `h-${i.group}` : i.kind === "unused" ? "unused" : `r-${i.payee.id}`;

/** `Select N Unused Payees` shows from this many unused payees (the source's rule). */
export const UNUSED_LINK_MIN = 2;

/** The left pane's list: three groups, only the rows near the visible part are in the page. */
export function PayeeList({
  groups,
  open,
  onToggleGroup,
  selected,
  onSelectOnly,
  onToggle,
  onToggleGroupAll,
  active,
  onActive,
  showHidden,
  searching,
  unused,
  onSelectUnused,
}: {
  groups: ManageGroups;
  open: Record<GroupKey, boolean>;
  onToggleGroup: (g: GroupKey) => void;
  selected: ReadonlySet<string>;
  onSelectOnly: (id: string) => void;
  onToggle: (id: string) => void;
  onToggleGroupAll: (g: GroupKey) => void;
  active: string | null;
  onActive: (key: string | null) => void;
  /** Hidden Payees is listed only while a payee is hidden (the search does not change that). */
  showHidden: boolean;
  /** While a search is typed every group lists its matches, collapsed or not. */
  searching: boolean;
  /** The unused payees the search leaves; the link is the list's last row. */
  unused: string[];
  onSelectUnused: () => void;
}) {
  const isOpen = (g: GroupKey) => open[g] || searching;
  // While a search is typed the groups show their matches whatever their state: a toggle changes nothing stored.
  const toggleGroup = (g: GroupKey) => {
    if (!searching) onToggleGroup(g);
  };
  const scroller = useRef<HTMLDivElement>(null);
  // The active row's ring is for the keyboard: a mouse click shows only the ticked box.
  const [byKeyboard, setByKeyboard] = useState(false);
  const items = useMemo(() => {
    const out: Item[] = [];
    for (const g of ORDER) {
      if (g === "hidden" && !showHidden) continue;
      out.push({ kind: "header", group: g });
      if (open[g] || searching)
        for (const payee of groups[g]) out.push({ kind: "row", payee, group: g });
    }
    if (unused.length >= UNUSED_LINK_MIN) out.push({ kind: "unused" });
    return out;
  }, [groups, open, showHidden, searching, unused.length]);
  const w = useWindowedRows(items.length, ROW, scroller);
  const index = active === null ? -1 : items.findIndex((i) => itemKey(i) === active);

  // Keep the active item in view.
  useEffect(() => {
    const el = scroller.current;
    if (!el || index < 0) return;
    if (index * ROW < el.scrollTop) el.scrollTop = index * ROW;
    else if ((index + 1) * ROW > el.scrollTop + el.clientHeight)
      el.scrollTop = (index + 1) * ROW - el.clientHeight;
  }, [index]);

  const count = (g: GroupKey) => groups[g].filter((p) => selected.has(p.id)).length;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    setByKeyboard(true);
    const move = (to: number) => {
      const it = items[Math.max(0, Math.min(items.length - 1, to))];
      if (it) onActive(itemKey(it));
      e.preventDefault();
    };
    const cur = items[index];
    if (e.key === "ArrowDown") move(index < 0 ? 0 : index + 1);
    else if (e.key === "ArrowUp") move(index < 0 ? 0 : index - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(items.length - 1);
    else if (e.key === " " && cur) {
      e.preventDefault();
      if (cur.kind === "header") onToggleGroupAll(cur.group);
      else if (cur.kind === "unused") onSelectUnused();
      else onToggle(cur.payee.id);
    } else if (e.key === "Enter" && cur) {
      e.preventDefault();
      if (cur.kind === "header") toggleGroup(cur.group);
      else if (cur.kind === "unused") onSelectUnused();
      else onSelectOnly(cur.payee.id);
    } else if (e.key === "ArrowRight" && cur?.kind === "header" && !isOpen(cur.group)) {
      e.preventDefault();
      toggleGroup(cur.group);
    } else if (e.key === "ArrowLeft" && cur?.kind === "header" && isOpen(cur.group)) {
      e.preventDefault();
      toggleGroup(cur.group);
    }
  };

  return (
    <div
      ref={scroller}
      className={`mp-list${byKeyboard ? " is-keyboard" : ""}`}
      onPointerDown={() => setByKeyboard(false)}
      // biome-ignore lint/a11y/useSemanticElements: a windowed list with grouped headers and checkboxes is one composite widget
      role="listbox"
      aria-label="Payees"
      aria-multiselectable="true"
      tabIndex={0}
      aria-activedescendant={index >= 0 ? `mp-${itemKey(items[index] as Item)}` : undefined}
      onKeyDown={onKeyDown}
    >
      <div style={{ height: w.padTop }} aria-hidden="true" />
      {items.slice(w.start, w.end).map((it) => {
        const key = itemKey(it);
        const isActive = key === active;
        if (it.kind === "header") {
          const g = it.group;
          const rows = groups[g];
          const n = count(g);
          const all = rows.length > 0 && n === rows.length;
          const label = GROUP_LABEL[g];
          return (
            <div
              key={key}
              id={`mp-${key}`}
              role="option"
              tabIndex={-1}
              aria-selected={all}
              className={`mp-row mp-header${isActive ? " is-active" : ""}`}
            >
              <button
                type="button"
                tabIndex={-1}
                className="mp-chevron"
                aria-label={`${isOpen(g) ? "Collapse" : "Expand"} ${label}`}
                aria-expanded={isOpen(g)}
                aria-disabled={searching || undefined}
                title={searching ? "Clear the search to collapse or expand groups" : undefined}
                onClick={() => toggleGroup(g)}
              >
                {isOpen(g) ? (
                  <ChevronDownIcon width={10} height={10} />
                ) : (
                  <ChevronRightIcon width={10} height={10} />
                )}
              </button>
              <label className="mp-check">
                <input
                  type="checkbox"
                  tabIndex={-1}
                  aria-label={`${all ? "Uncheck all" : "Check all"} ${label}`}
                  checked={all}
                  ref={(el) => {
                    if (el) el.indeterminate = n > 0 && !all;
                  }}
                  onChange={() => onToggleGroupAll(g)}
                />
                <span className="mp-header-label">{n > 0 ? `${label} (${n})` : label}</span>
              </label>
            </div>
          );
        }
        if (it.kind === "unused") {
          return (
            <div
              key={key}
              id={`mp-${key}`}
              role="option"
              tabIndex={-1}
              aria-selected={false}
              className={`mp-row mp-unused${isActive ? " is-active" : ""}`}
            >
              <button type="button" tabIndex={-1} className="mp-link" onClick={onSelectUnused}>
                {unusedLabel(unused.length)}
              </button>
            </div>
          );
        }
        const p = it.payee;
        return (
          <div
            key={key}
            id={`mp-${key}`}
            role="option"
            tabIndex={-1}
            aria-selected={selected.has(p.id)}
            className={`mp-row mp-payee${isActive ? " is-active" : ""}${it.group === "hidden" ? " is-hidden" : ""}`}
          >
            <span className="mp-rules-slot">
              {p.has_rules ? (
                <span role="img" aria-label={RENAMING.listIcon} title={RENAMING.listIcon}>
                  <GearIcon />
                </span>
              ) : null}
            </span>
            <label className="mp-check">
              <input
                type="checkbox"
                tabIndex={-1}
                aria-label={`Check ${p.name}`}
                checked={selected.has(p.id)}
                onChange={() => onToggle(p.id)}
              />
            </label>
            <button
              type="button"
              tabIndex={-1}
              className="mp-name"
              title={p.name}
              aria-label={`Select ${p.name}`}
              onClick={() => onSelectOnly(p.id)}
            >
              {p.name}
            </button>
          </div>
        );
      })}
      <div style={{ height: w.padBottom }} aria-hidden="true" />
    </div>
  );
}
