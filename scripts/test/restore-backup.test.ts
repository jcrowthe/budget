import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import { backupRun } from "../../apps/worker/src/services/backup";
import {
  BACKUP_CRON,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BACKUP_PREFIX,
} from "../../packages/schema/src/backup";
import { buildFixture } from "./support/restore-fixture";

const root = new URL("../..", import.meta.url).pathname;
const configPath = `${root}apps/worker/wrangler.jsonc`;
const temps: string[] = [];
// The local binding's name; restore never defaults it, so the local run names it (the state dir is what isolates it).
const DB = ["--database", "budget-db"];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), `${p}-`));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const sh = (args: string[], env: Record<string, string> = {}) =>
  spawnSync("bash", ["scripts/restore-backup.sh", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
  });

describe("restore-backup.sh refuses before it calls wrangler (EXF-976)", () => {
  const bin = tmp("restore-bin");
  const log = join(bin, "calls.log");
  for (const name of ["pnpm", "wrangler"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const run = (args: string[]) => sh(args, { PATH: `${bin}:${process.env.PATH}` });

  const cases: [string, string[]][] = [
    [
      "restore --remote without the flag",
      ["restore", "--from", "x", "--remote", "--database", "d"],
    ],
    ["fetch --remote without the flag", ["fetch", "2031-01-01", "--out", "x", "--remote"]],
    ["no target", ["restore", "--from", "x"]],
    ["--local without --persist-to", ["restore", "--from", "x", "--local"]],
    [
      "--local with a relative --persist-to",
      ["restore", "--from", "x", "--local", "--persist-to", "rel"],
    ],
    ["both targets", ["restore", "--from", "x", "--local", "--remote", "--persist-to", "/a"]],
    ["an unknown flag", ["restore", "--from", "x", "--local", "--persist-to", "/a", "--force"]],
    ["an unknown command", ["wipe", "--local"]],
    [
      "restore --local without --database",
      ["restore", "--from", "x", "--local", "--persist-to", "/a"],
    ],
    [
      "restore --remote without --database",
      ["restore", "--from", "x", "--remote", "--confirm-remote-production"],
    ],
    [
      "restore --remote with an empty --database",
      ["restore", "--from", "x", "--remote", "--database", "", "--confirm-remote-production"],
    ],
  ];
  for (const [name, args] of cases) {
    it(`refuses ${name}`, () => {
      const r = run(args);
      expect(r.status).toBe(2);
      expect(existsSync(log)).toBe(false);
    });
  }
  it("names the flag and the owner's approval", () => {
    const r = run(["restore", "--from", "x", "--remote", "--database", "d"]);
    expect(r.stderr).toContain("--confirm-remote-production");
    expect(r.stderr).toContain("owner's");
  });
  it("lets a confirmed remote target through to wrangler's step (it is the fake here)", () => {
    // Not a real remote: pnpm is the fake above. Proves the guard is the flag, and nothing else.
    const r = run([
      "fetch",
      "2031-01-01",
      "--out",
      tmp("restore-out"),
      "--remote",
      "--confirm-remote-production",
    ]);
    expect(r.stderr).not.toContain("needs --confirm-remote-production");
  });
});

describe("wrangler.jsonc crons", () => {
  it("are the six-hourly one and the backup's", () => {
    const text = readFileSync(configPath, "utf8").replace(/^\s*\/\/.*$/gm, "");
    const crons = JSON.parse(text).triggers.crons;
    expect(crons).toEqual(["0 3,9,15,21 * * *", BACKUP_CRON]);
  });
});

describe("backup then restore into an empty local D1 (EXF-976 A2)", () => {
  it("reproduces every table row for row", { timeout: 180_000 }, async () => {
    const A = tmp("restore-A");
    const B = tmp("restore-B");
    const D = tmp("restore-D");
    const migrate = spawnSync("bash", ["scripts/db-migrate-local.sh", A], {
      cwd: root,
      encoding: "utf8",
    });
    expect(migrate.status, migrate.stderr).toBe(0);

    const proxy = await getPlatformProxy<{ DB: D1Database; FILES: R2Bucket; DEPLOY_SHA: string }>({
      configPath,
      persist: { path: `${A}/v3` },
    });
    let id = "";
    try {
      const db = proxy.env.DB;
      const now = "2031-05-01T00:00:00.000Z";
      await db.batch([
        db
          .prepare(
            "insert into budgets (id, name, created_at, updated_at) values ('zz-b', 'ZZ-TEST plan', ?, ?)",
          )
          .bind(now, now),
      ]);
      await db.batch([
        db
          .prepare(
            "insert into accounts (id, budget_id, name, type, on_budget, sort_order, created_at) values ('zz-a', 'zz-b', 'ZZ ''Quoted'' Account', 'checking', 1, 0, ?)",
          )
          .bind(now),
        db
          .prepare(
            "insert into payees (id, budget_id, name, hidden, created_at, updated_at) values ('zz-p', 'zz-b', 'ZZ Ünï «payee» 日本', 0, ?, ?)",
          )
          .bind(now, now),
        ...[
          [-1234, 'it\'s "ZZ"', "zz-p"],
          [5000.5, null, null],
          [-1, "line\nbreak; drop table x;--", "zz-p"],
        ].map(([amount, memo, payee], i) =>
          db
            .prepare(
              "insert into transactions (id, budget_id, account_id, date, amount, cleared, approved, created_at, updated_at, payee_id, payee_name, memo) values (?, 'zz-b', 'zz-a', '2031-05-01', ?, 'cleared', 1, ?, ?, ?, 'ZZ payee', ?)",
            )
            .bind(`zz-t${i}`, amount, now, now, payee, memo),
        ),
        db
          .prepare(
            "insert into secrets (name, ciphertext, iv, key_version, created_at, updated_at) values ('zz-restore', ?, ?, 1, ?, ?)",
          )
          .bind(new Uint8Array([0, 255, 39, 10]), new Uint8Array([1, 2, 3]), now, now),
      ]);
      const env = { ...proxy.env, DEPLOY_SHA: "test" } as never;
      const when = new Date("2031-05-02T04:00:00Z");
      for (let i = 0; i < 30 && !id; i++) {
        await backupRun(env, when);
        if (await proxy.env.FILES.head(`${BACKUP_PREFIX}2031-05-02.manifest.json`))
          id = "2031-05-02";
      }
      expect(id).toBe("2031-05-02");
    } finally {
      await proxy.dispose();
    }

    const fetched = sh(["fetch", id, "--out", D, "--local", "--persist-to", A]);
    expect(fetched.status, fetched.stderr).toBe(0);
    const restored = sh(["restore", "--from", D, "--local", "--persist-to", B, ...DB]);
    expect(restored.status, restored.stderr).toBe(0);
    expect(restored.stdout).toContain("restored 2031-05-02");
    expect(restored.stdout).not.toContain("ZZ");

    const again = sh(["restore", "--from", D, "--local", "--persist-to", B, ...DB]);
    expect(again.status).not.toBe(0);
    expect(again.stderr).toContain("not empty");

    const pa = await getPlatformProxy<{ DB: D1Database }>({
      configPath,
      persist: { path: `${A}/v3` },
    });
    const pb = await getPlatformProxy<{ DB: D1Database }>({
      configPath,
      persist: { path: `${B}/v3` },
    });
    try {
      const tables = (
        await pa.env.DB.prepare(
          "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_cf_%' order by name",
        ).all<{ name: string }>()
      ).results.map((r) => r.name);
      expect(tables).toHaveLength(30);
      const rows = async (d: D1Database, t: string) =>
        JSON.stringify(
          (await d.prepare(`select rowid as __r, * from "${t}" order by rowid`).all()).results,
        );
      for (const t of tables) expect(await rows(pb.env.DB, t), t).toBe(await rows(pa.env.DB, t));
      const idx = async (d: D1Database) =>
        JSON.stringify(
          (
            await d
              .prepare(
                "select name, tbl_name from sqlite_master where type = 'index' and sql is not null order by name",
              )
              .all()
          ).results,
        );
      expect(await idx(pb.env.DB)).toBe(await idx(pa.env.DB));
      const probe = await pb.env.DB.prepare(
        "select count(*) n from transactions where id like 'zz-t%'",
      ).first<{ n: number }>();
      expect(probe?.n).toBe(3);
    } finally {
      await pa.dispose();
      await pb.dispose();
    }
  });
});

describe("restore SQL on a remote-like D1: foreign keys enforced, no deferral (EXF-995)", () => {
  // A fake pnpm stands in for wrangler: it answers the empty-target probe, captures the SQL file it is
  // given, and (FAKE_FAIL=1) fails the way the D1 import API did.
  const bin = tmp("restore-fake-bin");
  const fake = join(bin, "pnpm");
  writeFileSync(
    fake,
    `#!/bin/sh
all="$*"
case "$all" in
  *sqlite_master*) echo '[{"results":[{"n":0}]}]'; exit 0 ;;
esac
while [ $# -gt 0 ]; do
  if [ "$1" = "--file" ]; then cp "$2" "$CAPTURE/restore.sql"; fi
  shift
done
if [ -n "$FAKE_FAIL" ]; then
  printf '%s\\n' "$FAKE_FAIL" >&2
  exit 1
fi
echo '[]'
`,
  );
  chmodSync(fake, 0o755);

  const backup = tmp("restore-fixture");
  const fixture = buildFixture(backup);
  const run = (extra: Record<string, string> = {}) => {
    const capture = tmp("restore-capture");
    const tdir = tmp("restore-tmpdir");
    const r = sh(
      [
        "restore",
        "--from",
        backup,
        "--remote",
        "--database",
        "drill-db",
        "--confirm-remote-production",
      ],
      { PATH: `${bin}:${process.env.PATH}`, CAPTURE: capture, TMPDIR: tdir, ...extra },
    );
    return { r, capture, tdir };
  };

  it("the fixture covers every foreign key of the migrated schema", () => {
    expect(fixture.tables.length).toBeGreaterThanOrEqual(29);
    expect(fixture.edges.length).toBeGreaterThanOrEqual(27);
  });

  it("applies cleanly with foreign_keys on and the defer pragma stripped", () => {
    const { capture } = run();
    const sql = readFileSync(join(capture, "restore.sql"), "utf8");
    expect(sql.startsWith("PRAGMA defer_foreign_keys = on;")).toBe(true);
    const db = new DatabaseSync(":memory:");
    db.exec("pragma foreign_keys = on");
    expect(db.prepare("pragma foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.exec(sql.replace("PRAGMA defer_foreign_keys = on;", ""));
    expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
    for (const e of fixture.edges) {
      const n = db
        .prepare(`select count(*) n from "${e.child}" where "${e.column}" is not null`)
        .get() as { n: number };
      expect(n.n, `${e.child}.${e.column}`).toBeGreaterThan(0);
    }
  });

  it("a failed wrangler leaves no restore.sql or temp dir, and shows wrangler's error without row values", () => {
    const log = "/home/u/.config/.wrangler/logs/wrangler-2031-06-01.log";
    const { r, tdir } = run({
      FAKE_FAIL: `X [ERROR] FOREIGN KEY constraint failed: SQLITE_CONSTRAINT_FOREIGNKEY
INSERT INTO "payees" ("id") VALUES ('${fixture.marker}-payee');
X [ERROR] near '${fixture.marker}-x': syntax error
Logs were written to "${log}"`,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("FOREIGN KEY constraint failed");
    expect(r.stderr).toContain(log);
    expect(r.stderr).not.toContain(fixture.marker);
    expect(r.stdout).not.toContain(fixture.marker);
    expect(readdirSync(tdir)).toEqual([]);
  });

  it("any other failure also leaves no temp dir", () => {
    // The probe says the target is not empty only after the temp dir exists in no path; use a failing file step.
    const { r, tdir } = run({ FAKE_FAIL: "boom" });
    expect(r.status).toBe(1);
    expect(readdirSync(tdir)).toEqual([]);
  });
});

describe("self-referencing and cyclic foreign keys (EXF-995)", () => {
  it("are inserted as NULL and set after every insert", () => {
    const bin = tmp("restore-cyc-bin");
    const capture = tmp("restore-cyc-cap");
    writeFileSync(
      join(bin, "pnpm"),
      `#!/bin/sh
case "$*" in *sqlite_master*) echo '[{"results":[{"n":0}]}]'; exit 0 ;; esac
while [ $# -gt 0 ]; do [ "$1" = "--file" ] && cp "$2" "${capture}/restore.sql"; shift; done
echo '[]'
`,
    );
    chmodSync(join(bin, "pnpm"), 0o755);
    const dir = tmp("restore-cyc");
    mkdirSync(join(dir, "parts"));
    const col = (name: string, pk = 0) => ({ name, type: "TEXT", pk });
    const tables = [
      ["a", "CREATE TABLE a (id TEXT PRIMARY KEY, parent TEXT REFERENCES a(id))", ["id", "parent"]],
      ["x", "CREATE TABLE x (id TEXT PRIMARY KEY, y TEXT REFERENCES y(id))", ["id", "y"]],
      ["y", "CREATE TABLE y (id TEXT PRIMARY KEY, x TEXT REFERENCES x(id))", ["id", "x"]],
    ] as const;
    const rows = [
      [0, 1, "child", "root"],
      [0, 2, "root", null],
      [1, 3, "x1", "y1"],
      [2, 4, "y1", "x1"],
    ];
    // Rows carry the rowid first (the text id is not an alias): [table, rowid, id, fk].
    const part = gzipSync(`${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
    writeFileSync(join(dir, "parts", "p.gz"), part);
    const counts = [2, 1, 1];
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        format: BACKUP_FORMAT,
        format_version: BACKUP_FORMAT_VERSION,
        id: "2031-06-02",
        tables: tables.map(([name, sql, cols], i) => ({
          name,
          sql,
          columns: cols.map((c) => col(c, c === "id" ? 1 : 0)),
          rowid_alias: null,
          rows: counts[i],
        })),
        indexes: [],
        parts: [
          {
            key: "backups/d1/x/p.gz",
            rows: rows.length,
            bytes: part.length,
            sha256: createHash("sha256").update(part).digest("hex"),
          },
        ],
        rows_total: rows.length,
      }),
    );
    const r = sh(
      ["restore", "--from", dir, "--remote", "--database", "d", "--confirm-remote-production"],
      { PATH: `${bin}:${process.env.PATH}` },
    );
    expect(r.stdout).toContain("foreign keys set after the inserts: a(parent) x(y) y(x)");
    const db = new DatabaseSync(":memory:");
    db.exec("pragma foreign_keys = on");
    db.exec(
      readFileSync(join(capture, "restore.sql"), "utf8").replace(
        "PRAGMA defer_foreign_keys = on;",
        "",
      ),
    );
    expect(db.prepare("pragma foreign_key_check").all()).toEqual([]);
    expect(db.prepare("select parent from a where id = 'child'").get()).toEqual({ parent: "root" });
    expect(db.prepare("select y from x").get()).toEqual({ y: "y1" });
  });
});

describe("no path defaults to production (EXF-995)", () => {
  it("neither script falls back to budget-db", () => {
    for (const f of ["scripts/restore-backup.ts", "scripts/restore-backup.sh"])
      expect(readFileSync(join(root, f), "utf8"), f).not.toMatch(/budget-db/);
  });
});
