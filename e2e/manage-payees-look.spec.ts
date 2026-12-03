import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openManagePayees } from "./support/manage-payees-seed";
import { seedCategorization } from "./support/payee-categorization-seed";
import { realClick } from "./support/real-click";
import { addRuleVia } from "./support/rename-rules-seed";

// EXF-882 item 4: the dialog's look. Computed styles and DOM order, in dark and in light.
type Dialog = ReturnType<Page["locator"]>;
const btn = (d: Dialog, name: string) => d.getByRole("button", { name, exact: true });
const css = (l: Dialog, prop: string) =>
  l.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

async function theme(page: Page, which: "dark" | "light") {
  await page.evaluate((w) => {
    const root = document.documentElement;
    root.classList.remove("theme-dark", "theme-light");
    root.classList.add(`theme-${w}`);
    document.body.classList.toggle("theme-dark", w === "dark");
  }, which);
}

async function seed(page: Page, request: Parameters<typeof seedCategorization>[0]) {
  const s = await seedCategorization(request);
  await s.tx("ZZ-TEST A", { category_id: s.groceries });
  await s.tx("ZZ-TEST B", { category_id: s.fun });
  await addRuleVia(request, s.plan, await s.payeeId("ZZ-TEST A"), "is", "ZZA");
  await page.goto(`/${s.plan}/accounts/${s.checking}`);
  const d = await openManagePayees(page, s.name);
  await expect(d.locator(".mp-name").first()).toBeVisible();
  return d;
}

test("look: list, search and footer", async ({ page, request }, testInfo) => {
  const d = await seed(page, request);
  // 3: a mouse click ticks the box and shows no ring; the keyboard's ring is kept.
  await realClick(page, btn(d, "Select ZZ-TEST A"));
  await expect(d.locator(".mp-row.is-active")).toHaveCount(1);
  expect(await css(d.locator(".mp-row.is-active"), "outline-style")).toBe("none");
  await expect(d.getByRole("checkbox", { name: "Check ZZ-TEST A" })).toBeChecked();
  await d.getByRole("listbox", { name: "Payees" }).focus();
  await page.keyboard.press("ArrowDown");
  expect(await css(d.locator(".mp-row.is-active"), "outline-width")).toBe("2px");
  expect(await css(d.locator(".mp-row.is-active"), "outline-style")).not.toBe("none");
  // 4: a themed scrollbar. 5: see manage-payees.spec case 12.
  expect(await css(d.locator(".mp-list"), "scrollbar-color")).not.toBe("auto");
  // minor: the list starts right under the search box; icon and chevrons are smaller.
  const search = await d.locator(".mp-search").boundingBox();
  const list = await d.locator(".mp-list").boundingBox();
  expect(Math.round((list?.y ?? 0) - ((search?.y ?? 0) + (search?.height ?? 0)))).toBe(0);
  expect(await css(d.locator(".mp-search-icon"), "width")).toBe("14px");
  expect(await css(d.locator(".mp-chevron svg").first(), "width")).toBe("10px");
  // 1: Undo and Redo, ghost buttons with an icon; disabled has its own colour.
  for (const name of ["Undo", "Redo"]) {
    const b = btn(d, name);
    await expect(b.locator("svg")).toHaveCount(1);
    await expect(b).toBeDisabled();
    expect(await css(b, "background-color")).toBe("rgba(0, 0, 0, 0)");
  }
  const off = await css(btn(d, "Undo"), "color");
  await realClick(page, btn(d, "Hide"));
  await expect(btn(d, "Undo")).toBeEnabled();
  expect(await css(btn(d, "Undo"), "color")).not.toBe(off);
  // minor: Hide and Delete are 16px.
  expect(await css(btn(d, "Unhide"), "font-size")).toBe("16px");
  expect(await css(btn(d, "Delete"), "font-size")).toBe("16px");
  for (const which of ["dark", "light"] as const) {
    await theme(page, which);
    await page.screenshot({ path: testInfo.outputPath(`list-footer-${which}.png`) });
  }
});

for (const which of ["dark", "light"] as const) {
  test(`look: payee cards, ${which}`, async ({ page, request }, testInfo) => {
    const d = await seed(page, request);
    await theme(page, which);
    await realClick(page, btn(d, "Select ZZ-TEST A"));
    // 2: Show N Transactions is a link-style button.
    const show = btn(d, "Show 1 Transaction");
    await expect(show).toHaveClass(/mp-link/);
    expect(await css(show, "background-color")).toBe("rgba(0, 0, 0, 0)");
    // 7: the gear follows the title, small and grey; `+` is outlined; the rule-type select is narrow.
    const heading = d.locator(".mp-rules-heading");
    await expect(heading).toHaveText("Renaming");
    expect(await heading.evaluate((h) => h.lastElementChild?.tagName.toLowerCase())).toBe("svg");
    expect(await css(heading.locator("svg"), "width")).toBe("12px");
    expect(await css(heading.locator("svg"), "color")).toBe(
      await css(d.locator(".mp-rules-intro"), "color"),
    );
    const plus = d.locator(".mp-rule-button").last();
    expect(await css(plus, "border-top-width")).toBe("1px");
    expect(await css(plus, "background-color")).toBe("rgba(0, 0, 0, 0)");
    expect(Number.parseFloat(await css(d.locator(".mp-rule-kind").first(), "width"))).toBeLessThan(
      100,
    );
    await d.locator(".mp-categorization").scrollIntoViewIfNeeded();
    // 6: larger custom radios; the default category on its own line, in bold.
    const radio = d.locator(".mp-cat-option input").first();
    expect(await css(radio, "width")).toBe("20px");
    expect(await css(radio, "appearance")).toBe("none");
    const strong = d.locator(".mp-cat-detail strong");
    expect(await css(strong, "display")).toBe("block");
    expect(await css(strong, "font-weight")).toBe("700");
    await page.screenshot({ path: testInfo.outputPath(`payee-bottom-${which}.png`) });
    await d.locator(".mp-main").evaluate((el) => el.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath(`payee-top-${which}.png`) });
  });
}
