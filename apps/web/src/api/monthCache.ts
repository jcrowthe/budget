import type { QueryClient } from "@tanstack/react-query";

// One rule for every writer of the cached months of a plan (Assigned, collapse, category writes, the note):
// 1. before an optimistic write, in-flight month fetches of the plan are cancelled (they would return the old
//    value and overwrite it);
// 2. writes are counted per plan across all writers, and the plan's months are refetched only when the count
//    returns to zero, never while another write is pending (the refetch replaces any fetch still in flight);
// 3. a month read that starts while a write is pending waits for it (`whenWritesSettled`), so it cannot land
//    pre-write data over the optimistic value; it then reads the saved value;
// 4. a failed write puts back only its own value (the writer does that).
const pending = new Map<string, number>();
const waiters = new Map<string, Array<() => void>>();

/** Resolves at once when no write of the plan is pending, else when the last one has settled. */
export function whenWritesSettled(budgetId: string): Promise<void> {
  if (!pending.get(budgetId)) return Promise.resolve();
  return new Promise((resolve) => {
    waiters.set(budgetId, [...(waiters.get(budgetId) ?? []), resolve]);
  });
}

/** Call before the optimistic write; pair every call with `endWrite`. */
export async function beginWrite(qc: QueryClient, budgetId: string): Promise<void> {
  pending.set(budgetId, (pending.get(budgetId) ?? 0) + 1);
  await qc.cancelQueries({ queryKey: ["month", budgetId] });
}

/** Call when the write has settled (success or failure). Refetches the plan's months when none is pending. */
export function endWrite(qc: QueryClient, budgetId: string): void {
  const n = (pending.get(budgetId) ?? 1) - 1;
  if (n > 0) {
    pending.set(budgetId, n);
    return;
  }
  pending.delete(budgetId);
  for (const resolve of waiters.get(budgetId) ?? []) resolve();
  waiters.delete(budgetId);
  void qc.invalidateQueries({ queryKey: ["month", budgetId] });
  void qc.invalidateQueries({ queryKey: ["month-list", budgetId] });
  void qc.invalidateQueries({ queryKey: ["auto-assign", budgetId] });
}

const queues = new Map<string, Promise<unknown>>();

/**
 * Runs the writes of one plan one after another, in call order (an absolute Assigned PATCH must not be
 * overtaken by a later move of the same cell). Resolves or rejects with `fn`'s own outcome; a failure does
 * not stop the queue.
 */
export function inOrder<T>(budgetId: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(budgetId) ?? Promise.resolve()).then(fn);
  queues.set(
    budgetId,
    run.catch(() => undefined),
  );
  return run;
}
