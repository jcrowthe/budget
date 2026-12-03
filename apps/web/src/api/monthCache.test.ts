import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";
import { beginWrite, endWrite, whenWritesSettled } from "./monthCache";

test("a read waits for every pending write of its plan, and not for another plan's", async () => {
  const qc = new QueryClient();
  await beginWrite(qc, "p1");
  await beginWrite(qc, "p1");
  let settled = false;
  const wait = whenWritesSettled("p1").then(() => {
    settled = true;
  });
  await whenWritesSettled("p2");
  endWrite(qc, "p1");
  await Promise.resolve();
  expect(settled).toBe(false);
  endWrite(qc, "p1");
  await wait;
  expect(settled).toBe(true);
  await whenWritesSettled("p1");
});
