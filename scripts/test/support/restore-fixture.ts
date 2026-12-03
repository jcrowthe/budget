// Builds a backup directory (manifest + parts, the format of packages/schema/src/backup.ts) from the real
// migrations, with one row in every table, every foreign key filled. A new table or FK is covered with no edit here.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import type { BackupManifest, BackupTable } from "../../../packages/schema/src/backup";
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION } from "../../../packages/schema/src/backup";

const migrationsDir = new URL("../../../apps/worker/migrations/", import.meta.url).pathname;

export interface FkEdge {
  child: string;
  column: string;
  parent: string;
}

type Row = Record<string, unknown>;

export function buildFixture(out: string): { edges: FkEdge[]; tables: string[]; marker: string } {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrationsDir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(join(migrationsDir, f), "utf8"));
  const defs = db
    .prepare(
      "select name, sql from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_cf_%' order by name",
    )
    .all() as { name: string; sql: string }[];
  const edges: FkEdge[] = [];
  const info = new Map<string, Row[]>();
  for (const { name } of defs) {
    info.set(name, db.prepare(`pragma table_info("${name}")`).all() as Row[]);
    for (const r of db.prepare(`pragma foreign_key_list("${name}")`).all() as Row[])
      edges.push({ child: name, column: r.from as string, parent: r.table as string });
  }
  const marker = "SECRETROWVALUE";
  const stored = new Map<string, Row>();
  const pending = new Set(defs.map((d) => d.name));
  db.exec("pragma foreign_keys = on");
  // Insert with enforcement on, retrying until every parent is in; independent of the restore's own order.
  while (pending.size) {
    let progressed = false;
    for (const name of [...pending]) {
      const cols = info.get(name) as Row[];
      const fks = edges.filter((e) => e.child === name);
      if (fks.some((e) => e.parent !== name && !stored.has(e.parent))) continue;
      const vals: Record<string, unknown> = {};
      for (const c of cols) {
        const cname = c.name as string;
        const fk = fks.find((e) => e.column === cname);
        const type = String(c.type).toUpperCase();
        if (fk) {
          const parent = stored.get(fk.parent) as Row;
          const to = (db.prepare(`pragma foreign_key_list("${name}")`).all() as Row[]).find(
            (r) => r.from === cname,
          )?.to as string | null;
          const pk = (info.get(fk.parent) as Row[]).find((p) => p.pk === 1)?.name as string;
          vals[cname] = parent[to ?? pk];
        } else if (c.pk && type === "INTEGER") continue;
        else if (c.notnull && c.dflt_value === null) {
          // A CHECK (col IN ('a','b')) takes its first listed value.
          const sql = defs.find((d) => d.name === name)?.sql ?? "";
          const allowed = new RegExp(`"?${cname}"?\\s+IN\\s*\\(\\s*'([^']*)'`, "i").exec(sql)?.[1];
          vals[cname] =
            allowed !== undefined
              ? allowed
              : type.includes("INT") || type === "BOOLEAN"
                ? 1
                : type === "REAL"
                  ? 1.5
                  : type === "BLOB"
                    ? new Uint8Array([0, 255])
                    : `${marker}-${name}-${cname}`;
        } else if (c.pk) vals[cname] = `${marker}-${name}-${cname}`;
      }
      const names = Object.keys(vals);
      if (names.length)
        db.prepare(
          `insert into "${name}" (${names.map((n) => `"${n}"`).join(",")}) values (${names.map(() => "?").join(",")})`,
        ).run(...(Object.values(vals) as never[]));
      else db.exec(`insert into "${name}" default values`);
      stored.set(name, db.prepare(`select rowid as __rowid, * from "${name}"`).get() as Row);
      pending.delete(name);
      progressed = true;
    }
    if (!progressed) throw new Error(`fixture: cannot satisfy foreign keys of ${[...pending]}`);
  }

  // Manifest in alphabetical order, as the backup writer emits it.
  const tables: BackupTable[] = defs.map((d) => {
    const cols = info.get(d.name) as Row[];
    const pks = cols.filter((c) => c.pk);
    const alias =
      pks.length === 1 && String(pks[0]?.type).toUpperCase() === "INTEGER"
        ? (pks[0]?.name as string)
        : null;
    return {
      name: d.name,
      sql: d.sql,
      columns: cols.map((c) => ({
        name: c.name as string,
        type: c.type as string,
        pk: c.pk as number,
      })),
      rowid_alias: alias,
      rows: 1,
    };
  });
  const lines = tables.map((t, i) => {
    const row = stored.get(t.name) as Row;
    const vals = t.columns.map((c) => row[c.name]);
    const enc = [...(t.rowid_alias ? [] : [row.__rowid]), ...vals].map((v) =>
      v instanceof Uint8Array ? { b64: Buffer.from(v).toString("base64") } : v,
    );
    return JSON.stringify([i, ...enc]);
  });
  const part = gzipSync(`${lines.join("\n")}\n`);
  mkdirSync(join(out, "parts"), { recursive: true });
  writeFileSync(join(out, "parts", "part-0.ndjson.gz"), part);
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    id: "2031-06-01",
    started_at: "2031-06-01T04:00:00Z",
    finished_at: "2031-06-01T04:01:00Z",
    schema_version: "test",
    deploy_sha: "test",
    tables,
    indexes: (
      db
        .prepare(
          "select name, tbl_name as \"table\", sql from sqlite_master where type = 'index' and sql is not null order by name",
        )
        .all() as { name: string; table: string; sql: string }[]
    ).map((i) => ({ name: i.name, table: i.table, sql: i.sql })),
    parts: [
      {
        key: "backups/d1/2031-06-01/part-0.ndjson.gz",
        rows: lines.length,
        bytes: part.length,
        sha256: createHash("sha256").update(part).digest("hex"),
      },
    ],
    rows_total: lines.length,
  };
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest));
  return { edges, tables: tables.map((t) => t.name), marker };
}
