import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { payees, seedPayees } from "./support/manage-payees-seed";
import { realClick } from "./support/real-click";
import { call } from "./support/register-seed";

// EXF-882 item 2: a payee deleted in Manage Payees while a draft row holds it never stays in the draft.
const btn = (d: ReturnType<Page["locator"]>, name: string) =>
  d.getByRole("button", { name, exact: true });

/** Add Transaction, pick `ZZ Cafe A`, open Manage Payees from the list's footer, delete it, Done. */
async function deleteWhileDrafting(
  page: Page,
  request: Parameters<typeof seedPayees>[0],
  replacement: string | null,
) {
  const s = await seedPayees(request);
  await page.goto(`/${s.plan}/accounts/${s.checking}`);
  const field = page.getByRole("combobox", { name: "Payee", exact: true });
  await realClick(page, page.getByRole("button", { name: "Add Transaction", exact: true }));
  await field.fill("ZZ Cafe");
  await realClick(page, page.getByRole("option", { name: "ZZ Cafe A", exact: true }));
  await expect(field).toHaveValue("ZZ Cafe A");
  await page.getByRole("textbox", { name: "Outflow", exact: true }).fill("5");
  await field.focus();
  await field.press("ArrowDown");
  await realClick(page, page.getByRole("button", { name: "Manage Payees", exact: true }));
  const d = page.getByRole("dialog", { name: "Manage Payees", exact: true });
  await expect(d).toBeVisible();
  await realClick(page, btn(d, "Select ZZ Cafe A"));
  await realClick(page, btn(d, "Delete"));
  if (replacement)
    await d
      .getByRole("combobox", { name: "New payee", exact: true })
      .selectOption({ label: replacement });
  await realClick(page, btn(d, "Delete"));
  await expect(btn(d, "Select ZZ Cafe A")).toHaveCount(0);
  await realClick(page, btn(d, "Done"));
  await expect(d).toHaveCount(0);
  return { s, field };
}

test("delete the draft's payee with a replacement: the row shows it and saves", async ({
  page,
  request,
}) => {
  const { s, field } = await deleteWhileDrafting(page, request, "ZZ Cafe B");
  await expect(field).toHaveValue("ZZ Cafe B");
  await realClick(page, page.getByRole("button", { name: "Save", exact: true }));
  await expect(page.getByRole("alert").filter({ hasText: "Payee not found" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  const rows = (
    await call(request, "GET", `/api/v1/budgets/${s.plan}/accounts/${s.checking}/transactions`)
  ).transactions as { amount: number; payee_name: string | null }[];
  expect(rows.some((t) => t.amount === -5000 && t.payee_name === "ZZ Cafe B")).toBe(true);
  expect((await payees(request, s.plan)).some((p) => p.name === "ZZ Cafe A")).toBe(false);
});

test("delete the draft's payee with [No Payee]: the payee is cleared and the row saves", async ({
  page,
  request,
}) => {
  const { field } = await deleteWhileDrafting(page, request, null);
  await expect(field).toHaveValue("");
  await realClick(page, page.getByRole("button", { name: "Save", exact: true }));
  await expect(page.getByRole("alert").filter({ hasText: "Payee not found" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
});

test("a save still refused for a missing payee says so at the payee field", async ({
  page,
  request,
}) => {
  const s = await seedPayees(request);
  await page.route(
    (url) => url.pathname === `/api/v1/budgets/${s.plan}/transactions`,
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 422,
            contentType: "application/json",
            body: JSON.stringify({
              error: {
                id: "e1",
                name: "unprocessable_entity",
                detail: "Payee not found in this plan",
              },
            }),
          })
        : route.fallback(),
  );
  await page.goto(`/${s.plan}/accounts/${s.checking}`);
  const field = page.getByRole("combobox", { name: "Payee", exact: true });
  await realClick(page, page.getByRole("button", { name: "Add Transaction", exact: true }));
  await field.fill("ZZ Cafe");
  await realClick(page, page.getByRole("option", { name: "ZZ Cafe A", exact: true }));
  await page.getByRole("textbox", { name: "Outflow", exact: true }).fill("5");
  await realClick(page, page.getByRole("button", { name: "Save", exact: true }));
  const cell = page.locator('td[data-field="payee"]');
  await expect(cell.getByRole("alert")).toHaveText(/This payee no longer exists/);
  await field.fill("ZZ Cafe B");
  await expect(cell.getByRole("alert")).toHaveCount(0);
});

test("combining payees while a draft holds one: the draft follows the survivor and saves", async ({
  page,
  request,
}) => {
  const s = await seedPayees(request);
  await page.goto(`/${s.plan}/accounts/${s.checking}`);
  const field = page.getByRole("combobox", { name: "Payee", exact: true });
  await realClick(page, page.getByRole("button", { name: "Add Transaction", exact: true }));
  await field.fill("ZZ Cafe");
  await realClick(page, page.getByRole("option", { name: "ZZ Cafe A", exact: true }));
  await page.getByRole("textbox", { name: "Outflow", exact: true }).fill("5");
  await field.focus();
  await field.press("ArrowDown");
  await realClick(page, page.getByRole("button", { name: "Manage Payees", exact: true }));
  const d = page.getByRole("dialog", { name: "Manage Payees", exact: true });
  await expect(d).toBeVisible();
  await realClick(page, btn(d, "Select ZZ Cafe A"));
  await realClick(page, d.getByRole("checkbox", { name: "Check ZZ Cafe B", exact: true }));
  const name = d.getByRole("textbox", { name: "New Payee Name", exact: true });
  await name.fill("ZZ Cafe B");
  await realClick(page, btn(d, "Combine"));
  await expect(btn(d, "Select ZZ Cafe A")).toHaveCount(0);
  await realClick(page, btn(d, "Done"));
  await expect(d).toHaveCount(0);
  await expect(field).toHaveValue("ZZ Cafe B");
  await realClick(page, page.getByRole("button", { name: "Save", exact: true }));
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  const rows = (
    await call(request, "GET", `/api/v1/budgets/${s.plan}/accounts/${s.checking}/transactions`)
  ).transactions as { amount: number; payee_name: string | null }[];
  expect(rows.some((t) => t.amount === -5000 && t.payee_name === "ZZ Cafe B")).toBe(true);
});
