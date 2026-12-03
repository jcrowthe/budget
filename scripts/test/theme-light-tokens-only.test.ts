import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// EXF-1133: theme-light.css holds token values only: one `:root.theme-light` block of custom properties.
// Surface, primary-button and sidebar colours live in the component sheets, through tokens.
const root = new URL("../..", import.meta.url).pathname;
const css = readFileSync(`${root}apps/web/src/shell/theme-light.css`, "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Top-level blocks as [selector, body]; nested braces are not expected (no @ rules). */
function blocks(text: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push([(m[1] ?? "").replace(/\s+/g, " ").trim(), m[2] ?? ""]);
  }
  return out;
}

describe("theme-light.css is token values only", () => {
  const found = blocks(css);
  it("has exactly one block, on the theme root", () => {
    expect(found.map(([sel]) => sel)).toEqual([":root.theme-light"]);
  });
  it("has no @ rule and no stray braces", () => {
    expect(css).not.toMatch(/@/);
    expect(css.replace(/[^{}]/g, "").length).toBe(2);
  });
  it("declares custom properties only", () => {
    const body = found[0]?.[1] ?? "";
    const decls = body
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean);
    expect(decls.length).toBeGreaterThan(0);
    const bad = decls.filter((d) => !/^--[A-Za-z0-9-]+\s*:/.test(d));
    expect(bad).toEqual([]);
  });
  it("is non-empty and carries the colour scheme", () => {
    expect(found[0]?.[1]).toMatch(/--colorScheme\s*:\s*light/);
  });
});
