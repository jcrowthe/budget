import type { Payee } from "@budget/schema/payees";

type Held = { id: string | null; name: string };

/**
 * Payees deleted in Manage Payees, with where their transactions went (`null`: no payee). The dialog records a delete
 * before it sends it, so an open draft that sees the payee leave the list knows the replacement (EXF-882).
 */
const replaced = new Map<string, string | null>();

export const rememberDeletedPayees = (ids: string[], replacementId: string | null) => {
  for (const id of ids) replaced.set(id, replacementId);
};

/** The payee a draft should hold now: the same one while it exists, else its replacement, else none. */
export function followPayee(value: Held, list: Payee[]): Held | null {
  if (!value.id || list.some((p) => p.id === value.id)) return null;
  const to = replaced.get(value.id);
  const next = to ? list.find((p) => p.id === to) : undefined;
  return next ? { id: next.id, name: next.name } : { id: null, name: "" };
}

/**
 * A draft after the payees list changed: its payee and its split lines' payees follow a deleted payee to its
 * replacement, or are cleared. The same object comes back when nothing changed.
 */
export function followDeletedPayees<D extends { payee: Held; lines: { payee: Held }[] | null }>(
  d: D,
  list: Payee[],
): D {
  const own = followPayee(d.payee, list);
  let moved = false;
  const lines =
    d.lines?.map((l) => {
      const next = followPayee(l.payee, list);
      if (!next) return l;
      moved = true;
      return { ...l, payee: next };
    }) ?? null;
  if (!own && !moved) return d;
  return { ...d, payee: own ?? d.payee, lines: moved ? lines : d.lines };
}
