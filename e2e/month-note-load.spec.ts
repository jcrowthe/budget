import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { authHeaders, testName } from "./support/auth";
import { delayRoute } from "./support/delay-route";

const pad = (n: number) => String(n).padStart(2, "0");
const at = (delta: number) => {
  const d = new Date(new Date().getFullYear(), new Date().getMonth() + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-01`;
};
const M = at(0);
const M1 = at(1);
const NOTE = "ZZ-TEST saved note";

const created: string[] = [];
async function newPlan(request: APIRequestContext) {
  const res = await request.post("/api/v1/budgets", {
    headers: await authHeaders(),
    data: { name: testName("note-load") },
  });
  const id = (await res.json()).data.budget.id as string;
  created.push(id);
  return id;
}
test.afterEach(async ({ request }) => {
  for (const id of created.splice(0)) {
    await request.delete(`/api/v1/budgets/${id}`, { headers: await authHeaders() });
  }
});

const apiNote = async (request: APIRequestContext, id: string, iso: string) =>
  (
    await (
      await request.get(`/api/v1/budgets/${id}/months/${iso}`, { headers: await authHeaders() })
    ).json()
  ).data.note as string | null;

const noteButton = (page: Page) => page.locator(".month-note");
const field = (page: Page) => page.getByRole("textbox", { name: "Month note", exact: true });

/** Presses the note button the moment it can be pressed, then OKs whatever the popover shows. */
async function pressAndOk(page: Page) {
  await noteButton(page).waitFor();
  await noteButton(page)
    .click({ timeout: 5_000 })
    .catch(() => {});
  return field(page);
}

test("1 a note pressed while the month loads is never overwritten", async ({ page, request }) => {
  const id = await newPlan(request);
  const set = await request.patch(`/api/v1/budgets/${id}/months/${M}`, {
    headers: await authHeaders(),
    data: { note: NOTE },
  });
  expect(set.ok()).toBe(true);
  await delayRoute(page, (url) => url.pathname.endsWith(`/months/${M}`), 2_000);
  await page.goto(`/${id}/budget`);
  const box = await pressAndOk(page);
  await expect(box).toHaveValue(NOTE);
  await page.locator(".month-note-ok").click();
  await expect(box).toHaveCount(0);
  await expect(noteButton(page)).toHaveText(NOTE);
  expect(await apiNote(request, id, M)).toBe(NOTE);
});

test("2 after Next month the popover never shows or writes last month's note", async ({
  page,
  request,
}) => {
  const id = await newPlan(request);
  await request.patch(`/api/v1/budgets/${id}/months/${M}`, {
    headers: await authHeaders(),
    data: { note: NOTE },
  });
  await page.goto(`/${id}/budget`);
  await expect(noteButton(page)).toHaveText(NOTE);
  await delayRoute(page, (url) => url.pathname.endsWith(`/months/${M1}`), 2_000);
  await page.getByRole("button", { name: "Next month" }).click();
  const box = await pressAndOk(page);
  if (await box.count()) {
    await expect(box).not.toHaveValue(NOTE);
    await page.locator(".month-note-ok").click();
  }
  await expect(noteButton(page)).toHaveText("Enter a note...");
  expect(await apiNote(request, id, M1)).toBeNull();
  expect(await apiNote(request, id, M)).toBe(NOTE);
});

test("3 reopening a note puts the caret at the end, so typing appends", async ({
  page,
  request,
}) => {
  const id = await newPlan(request);
  await request.patch(`/api/v1/budgets/${id}/months/${M}`, {
    headers: await authHeaders(),
    data: { note: NOTE },
  });
  await page.goto(`/${id}/budget`);
  await expect(noteButton(page)).toHaveText(NOTE);
  await noteButton(page).click();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue(NOTE);
  await page.keyboard.type(" more");
  await expect(field(page)).toHaveValue(`${NOTE} more`);
  await page.keyboard.press("Enter");
  await expect(noteButton(page)).toHaveText(`${NOTE} more`);
  await expect.poll(() => apiNote(request, id, M)).toBe(`${NOTE} more`);
});

test("4 a month read started while the note PATCH is pending never shows the old note", async ({
  page,
  request,
}) => {
  const id = await newPlan(request);
  const OLD = "ZZ-TEST old note";
  const NEW = "ZZ-TEST new note";
  await request.patch(`/api/v1/budgets/${id}/months/${M}`, {
    headers: await authHeaders(),
    data: { note: OLD },
  });
  // Records every text the header shows from here on.
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = seen;
    new MutationObserver(() => {
      const t = document.querySelector(".month-note")?.textContent ?? "";
      if (seen[seen.length - 1] !== t) seen.push(t);
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.goto(`/${id}/budget`);
  await expect(noteButton(page)).toHaveText(OLD);
  // The PATCH is held; the reads of M answer at once with the old value, but land late.
  await page.route(
    (url) => url.pathname.endsWith(`/months/${M}`),
    async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      await new Promise((r) => setTimeout(r, 1_500));
      await route.fallback();
    },
  );
  await delayRoute(page, (url) => url.pathname.endsWith(`/months/${M}`), 500);
  await page.evaluate(() => {
    const seen = (window as unknown as { __seen: string[] }).__seen;
    seen.length = 0;
    seen.push(document.querySelector(".month-note")?.textContent ?? "");
  });
  await noteButton(page).click();
  await field(page).fill(NEW);
  await field(page).press("Enter");
  await page.getByRole("button", { name: "Next month" }).click();
  await page.getByRole("button", { name: "Previous month" }).click();
  await expect(noteButton(page)).toHaveText(NEW);
  await expect.poll(() => apiNote(request, id, M)).toBe(NEW);
  await page.waitForTimeout(1_000);
  await expect(noteButton(page)).toHaveText(NEW);
  const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  expect(seen.slice(1)).not.toContain(OLD);
});
