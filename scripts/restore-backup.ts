// Work of scripts/restore-backup.sh (which parses and guards). Run with node --experimental-strip-types.
// Prints table names and counts, never row values.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import type { BackupManifest, BackupTable } from "../packages/schema/src/backup.ts";
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BACKUP_PREFIX,
} from "../packages/schema/src/backup.ts";

const BUCKET = "budget-files";
const STATEMENT_MAX = 90_000; // D1 allows 100 KB a statement
const ROWS_MAX = 100;

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (name: string): string => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? "" : (argv[i + 1] ?? "");
};
const remote = opt("target") === "remote";
const root = opt("root");
const persist = opt("persist-to");
// No default: a restore always names its database (EXF-995). restore-backup.sh refuses it missing.
const database = opt("database");

/** Thrown, not exited: a `finally` (the restore.sql cleanup) must run on every failure. */
class RestoreError extends Error {}
function fail(msg: string): never {
  throw new RestoreError(msg);
}

/**
 * Wrangler's own error lines, safe to print: SQL statements are dropped, quoted values are masked, and the
 * log file path it names is kept. Never row data.
 */
function wranglerErrors(stderr: string): string {
  const out: string[] = [];
  for (const raw of stderr.split("\n")) {
    const line = raw.trim();
    if (!line || /\b(INSERT|UPDATE|VALUES|SELECT|CREATE|PRAGMA)\b/.test(line)) continue;
    if (!/error|fail|constraint|logs were written|\.log/i.test(line)) continue;
    out.push(
      line
        .replace(/X'[0-9a-fA-F]*'/g, "'<redacted>'")
        .replace(/'[^']*'/g, "'<redacted>'")
        .replace(/"(?![^"]*\.log)[^"]*"/g, '"<redacted>"')
        .slice(0, 300),
    );
    if (out.length >= 8) break;
  }
  return out.length ? `\n  ${out.join("\n  ")}` : "";
}

function wrangler(args: string[]): string {
  const target = remote ? ["--remote"] : ["--local", "--persist-to", persist];
  const full = [
    "--filter",
    "@budget/worker",
    "exec",
    "wrangler",
    ...args,
    ...target,
    "-c",
    `${root}/apps/worker/wrangler.jsonc`,
  ];
  try {
    return execFileSync("pnpm", full, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 1 << 28,
    });
  } catch (e) {
    // The wrangler output can hold SQL text; print only its sanitised error lines (never stdout).
    const x = e as { status?: number; stderr?: string };
    fail(
      `wrangler ${args.slice(0, 3).join(" ")} failed (exit ${x.status ?? "?"})${wranglerErrors(String(x.stderr ?? ""))}`,
    );
  }
}

function d1(extra: string[]): string {
  return wrangler(["d1", "execute", database, ...extra]);
}

function fetchBackup(id: string, out: string) {
  mkdirSync(join(out, "parts"), { recursive: true });
  const get = (key: string, file: string) =>
    wrangler(["r2", "object", "get", `${BUCKET}/${key}`, "--file", file]);
  const mfile = join(out, "manifest.json");
  get(`${BACKUP_PREFIX}${id}.manifest.json`, mfile);
  const m = JSON.parse(readFileSync(mfile, "utf8")) as BackupManifest;
  for (const p of m.parts) get(p.key, join(out, "parts", p.key.split("/").pop() as string));
  console.log(`fetched ${id}: ${m.parts.length} parts, ${m.tables.length} tables`);
}

const hex = (s: string) => Buffer.from(s, "base64").toString("hex");
function literal(v: unknown): string {
  if (v === null) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) fail("a non-finite number in a part");
    return String(v);
  }
  if (typeof v === "string") return `'${v.replaceAll("'", "''")}'`;
  if (typeof v === "object" && v !== null && "b64" in v)
    return `X'${hex((v as { b64: string }).b64)}'`;
  return fail("an unknown value shape in a part");
}
const qi = (n: string) => `"${n.replaceAll('"', '""')}"`;

function readManifest(from: string): BackupManifest {
  const m = JSON.parse(readFileSync(join(from, "manifest.json"), "utf8")) as BackupManifest;
  if (m.format !== BACKUP_FORMAT) fail("not a budget-d1-backup manifest");
  if (m.format_version !== BACKUP_FORMAT_VERSION)
    fail(`unsupported format_version ${m.format_version}`);
  return m;
}

/** The part files' lines per table index, after checking each part's sha256 and row count. */
function readParts(from: string, m: BackupManifest): string[][][] {
  const byTable: string[][][] = m.tables.map(() => []);
  for (const p of m.parts) {
    const buf = readFileSync(join(from, "parts", p.key.split("/").pop() as string));
    if (createHash("sha256").update(buf).digest("hex") !== p.sha256)
      fail(`part ${p.key} fails its sha256`);
    const lines = gunzipSync(buf).toString("utf8").split("\n").filter(Boolean);
    if (lines.length !== p.rows)
      fail(`part ${p.key} has ${lines.length} rows, the manifest says ${p.rows}`);
    for (const line of lines) {
      const row = JSON.parse(line) as unknown[];
      const t = byTable[row[0] as number];
      if (!t) fail("a row names a table the manifest lacks");
      t.push(row.slice(1).map(literal));
    }
  }
  m.tables.forEach((t, i) => {
    if ((byTable[i] as string[][]).length !== t.rows)
      fail(
        `table ${t.name}: parts hold ${(byTable[i] as string[][]).length} rows, the manifest says ${t.rows}`,
      );
  });
  return byTable;
}

function inserts(t: BackupTable, rows: string[][]): string[] {
  const cols = (
    t.rowid_alias
      ? t.columns.map((c) => qi(c.name))
      : [qi("rowid"), ...t.columns.map((c) => qi(c.name))]
  ).join(", ");
  const head = `INSERT INTO ${qi(t.name)} (${cols}) VALUES `;
  const out: string[] = [];
  let cur: string[] = [];
  let size = head.length;
  const flush = () => {
    if (cur.length) out.push(`${head}${cur.join(",")};`);
    cur = [];
    size = head.length;
  };
  for (const r of rows) {
    const tuple = `(${r.join(",")})`;
    if (cur.length && (size + tuple.length + 1 > STATEMENT_MAX || cur.length >= ROWS_MAX)) flush();
    cur.push(tuple);
    size += tuple.length + 1;
  }
  flush();
  return out;
}

interface Plan {
  /** Table indexes, parents first. */
  order: number[];
  /** Per table index: FK columns inserted as NULL and set by UPDATE after every insert (self-references, cycles). */
  deferred: Map<number, string[]>;
}

/** Foreign keys read from the backup's own CREATE TABLE statements (PRAGMA foreign_key_list), then a topological order. */
function plan(m: BackupManifest): Plan {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = OFF");
  const idx = new Map(m.tables.map((t, i) => [t.name, i]));
  const edges: { child: number; parent: number; column: string }[] = [];
  const notNull = new Set<string>(); // "table.column"
  try {
    for (const t of m.tables) db.exec(t.sql);
    for (const [child, t] of m.tables.entries()) {
      const rows = db.prepare(`PRAGMA foreign_key_list(${qi(t.name)})`).all() as {
        table: string;
        from: string;
      }[];
      for (const c of db.prepare(`PRAGMA table_info(${qi(t.name)})`).all() as {
        name: string;
        notnull: number;
      }[])
        if (c.notnull) notNull.add(`${t.name}.${c.name}`);
      for (const r of rows) {
        const parent = idx.get(r.table);
        if (parent !== undefined) edges.push({ child, parent, column: r.from });
      }
    }
  } catch (e) {
    fail(`cannot read the schema's foreign keys: ${(e as Error).message}`);
  } finally {
    db.close();
  }
  const deferredEdges = new Set<(typeof edges)[number]>(edges.filter((e) => e.child === e.parent));
  const order: number[] = [];
  const left = new Set(m.tables.map((_, i) => i));
  while (left.size) {
    const live = edges.filter(
      (e) => !deferredEdges.has(e) && left.has(e.child) && left.has(e.parent),
    );
    const ready = [...left].filter((i) => !live.some((e) => e.child === i));
    if (ready.length) {
      for (const i of ready) {
        order.push(i);
        left.delete(i);
      }
      continue;
    }
    // Only cycles remain: every FK between the remaining tables is set by UPDATE afterwards.
    for (const e of live) deferredEdges.add(e);
  }
  const deferred = new Map<number, string[]>();
  for (const e of deferredEdges) {
    const t = m.tables[e.child] as BackupTable;
    if (notNull.has(`${t.name}.${e.column}`))
      fail(`table ${t.name}: ${e.column} is a NOT NULL foreign key in a cycle; cannot order it`);
    deferred.set(e.child, [...new Set([...(deferred.get(e.child) ?? []), e.column])]);
  }
  return { order, deferred };
}

function restore(from: string) {
  const m = readManifest(from);
  const byTable = readParts(from, m);
  const probe = d1([
    "--json",
    "--command",
    "select count(*) as n from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_cf_%'",
  ]);
  const n = (JSON.parse(probe) as { results: { n: number }[] }[])[0]?.results[0]?.n;
  if (n !== 0)
    fail(
      `the target database is not empty (${n ?? "unknown"} tables); restore into a new, empty database`,
    );
  const { order, deferred } = plan(m);
  if (deferred.size)
    console.log(
      `foreign keys set after the inserts: ${[...deferred].map(([i, c]) => `${m.tables[i]?.name}(${c.join(",")})`).join(" ")}`,
    );
  const sql = ["PRAGMA defer_foreign_keys = on;"];
  for (const t of m.tables) sql.push(`${t.sql};`);
  const fixups: string[] = [];
  for (const i of order) {
    const t = m.tables[i] as BackupTable;
    let rows = byTable[i] as string[][];
    const cols = deferred.get(i);
    if (cols?.length) {
      // Row layout: the rowid first unless it is an alias column, then t.columns in order.
      const off = t.rowid_alias ? 0 : 1;
      const at = cols.map((c) => off + t.columns.findIndex((x) => x.name === c));
      const rowidAt = t.rowid_alias
        ? off + t.columns.findIndex((x) => x.name === t.rowid_alias)
        : 0;
      rows = rows.map((r) => {
        const copy = [...r];
        const sets = cols
          .map((c, k) => (r[at[k] as number] === "NULL" ? "" : `${qi(c)} = ${r[at[k] as number]}`))
          .filter(Boolean);
        if (sets.length)
          fixups.push(`UPDATE ${qi(t.name)} SET ${sets.join(", ")} WHERE rowid = ${r[rowidAt]};`);
        for (const a of at) copy[a] = "NULL";
        return copy;
      });
    }
    for (const stmt of inserts(t, rows)) sql.push(stmt);
  }
  sql.push(...fixups);
  for (const ix of m.indexes) sql.push(`${ix.sql};`);
  const dir = mkdtempSync(join(tmpdir(), "restore-backup-"));
  try {
    const file = join(dir, "restore.sql");
    writeFileSync(file, `${sql.join("\n")}\n`);
    d1(["--file", file]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // One statement per table (D1 allows only a few terms in a compound SELECT); one JSON result each.
  const counts = d1([
    "--json",
    "--command",
    m.tables.map((t) => `select count(*) as n from ${qi(t.name)};`).join(" "),
  ]);
  const results = JSON.parse(counts) as { results: { n: number }[] }[];
  const got = new Map(m.tables.map((t, i) => [t.name, results[i]?.results[0]?.n]));
  let bad = 0;
  for (const t of m.tables) {
    const ok = got.get(t.name) === t.rows;
    if (!ok) bad++;
    console.log(`${t.name} ${t.rows} ${ok ? "ok" : `MISMATCH (found ${got.get(t.name)})`}`);
  }
  if (bad) fail(`${bad} table(s) do not match the manifest`);
  console.log(`restored ${m.id}: ${m.tables.length} tables, ${m.rows_total} rows`);
}

try {
  if (cmd === "fetch") fetchBackup(opt("id"), opt("out"));
  else if (cmd === "restore") {
    if (!database) fail("restore needs --database <name>; there is no default");
    restore(opt("from"));
  } else fail(`unknown command ${cmd}`);
} catch (e) {
  if (!(e instanceof RestoreError)) throw e;
  console.error(`restore-backup: ${e.message}`);
  process.exit(1);
}
