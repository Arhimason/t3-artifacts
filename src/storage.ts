import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { z } from "zod";

export class Failure extends Error {
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}
export const settings = z.strictObject({
  directory: z.string().min(1),
  base: z.url().refine((s) => {
    const u = new URL(s);
    return (
      !u.search &&
      !u.hash &&
      !u.username &&
      !u.password &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" && u.hostname === "127.0.0.1")) &&
      /^\/(?:[\w-]+\/)*$/.test(u.pathname) &&
      u.href === s
    );
  }),
  quotaBytes: z.int().positive().default(1_000_000_000),
  uploadBytes: z.int().positive().max(2_000_000_000).default(50_000_000),
  versions: z.int().min(1).max(100).default(1),
  days: z.int().min(1).max(30).default(7),
  pinned: z.array(z.uuid()).default([]),
});
export type Settings = z.output<typeof settings>;
const day = 86400000;
export const permanent = Number.MAX_SAFE_INTEGER;
const asset = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(512)
    .refine(
      (s) =>
        !/[\\\x00-\x1f\x7f]/.test(s) &&
        s
          .split("/")
          .every(
            (p) =>
              p.length && !p.startsWith(".") && Buffer.byteLength(p) <= 255,
          ),
    ),
  size: z.int().nonnegative().max(2_000_000_000),
});
const manifest = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .regex(/^[^\x00-\x1f\x7f]+$/)
    .optional(),
  view: z.enum(["fullscreen", "viewer"]).optional(),
  days: z.int().min(1).max(30).optional(),
  files: z.array(asset).min(1).max(1000),
});
export type Entry = z.infer<typeof asset> & { offset: number };
type Row = {
  id: string;
  scope: string;
  tokenHash: string;
  title: string;
  view: string;
  days: number;
  updated: number;
  expires: number;
  rev: number;
  size: number;
  pack: string;
  entries: string;
  digest: string;
};
const latest =
  "SELECT a.*, r.* FROM artifacts a JOIN revisions r USING(id,rev)";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export function describe(row: Row) {
  const { id, title, view, updated, expires, rev, size } = row;
  return { id, title, view, updated, expires, revision: rev, size };
}
export class Storage {
  readonly db: DatabaseSync;
  readonly config: Settings;
  readonly pending = new Set<string>();
  constructor(config: Settings) {
    this.config = config;
    mkdirSync(config.directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(config.directory, "index.sqlite"));
    this.db.exec(`
      PRAGMA locking_mode=EXCLUSIVE;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS artifacts(
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, tokenHash TEXT NOT NULL UNIQUE,
        title TEXT, view TEXT, days INTEGER, updated INTEGER, expires INTEGER, rev INTEGER
      );
      CREATE INDEX IF NOT EXISTS byScope ON artifacts(scope,updated);
      CREATE TABLE IF NOT EXISTS revisions(
        id TEXT REFERENCES artifacts ON DELETE CASCADE, rev INTEGER, pack TEXT UNIQUE,
        size INTEGER, entries TEXT, digest TEXT, PRIMARY KEY(id,rev)
      );
    `);
    // Only the local operator can pin existing publications. Removing a pin
    // restores the normal lifetime from startup, without resurrecting dead links.
    const now = Date.now();
    const pins = new Set(config.pinned);
    for (const row of this.db
      .prepare("SELECT id,expires,days FROM artifacts WHERE expires>?")
      .all(now)) {
      const pin = pins.has(String(row.id));
      if (pin !== (row.expires === permanent))
        this.db
          .prepare("UPDATE artifacts SET expires=? WHERE id=?")
          .run(pin ? permanent : now + Number(row.days) * day, String(row.id));
    }
    this.sweep();
  }
  path(pack: string) {
    return join(this.config.directory, pack);
  }
  sweep() {
    this.db.prepare("DELETE FROM artifacts WHERE expires<=?").run(Date.now());
    this.db
      .prepare(
        "DELETE FROM revisions WHERE rev <= (SELECT rev FROM artifacts a WHERE a.id=revisions.id) - ?",
      )
      .run(this.config.versions);
    const keep = new Set(
      this.db
        .prepare("SELECT pack FROM revisions")
        .all()
        .map((r) => r.pack),
    );
    for (const name of readdirSync(this.config.directory)) {
      if (
        /^[a-f0-9-]{36}\.pack$/.test(name) &&
        !keep.has(name) &&
        !this.pending.has(name)
      )
        this.discard(name);
    }
  }
  discard(pack: string) {
    try {
      unlinkSync(this.path(pack));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT")
        console.warn("Unused revision pending cleanup");
    }
  }
  find(scope: string, id: string) {
    const row = this.db
      .prepare(latest + " WHERE scope=? AND id=? AND expires>?")
      .get(scope, id, Date.now());
    if (!row) throw new Failure(404, "publication_not_found");
    return row as Row;
  }
  resolve(token: string) {
    const row = this.db
      .prepare(latest + " WHERE tokenHash=? AND expires>?")
      .get(digest(token), Date.now());
    if (!row) throw new Failure(404, "publication_not_found");
    return row as Row;
  }
  list(scope: string, offset: number) {
    const rows = this.db
      .prepare(
        `SELECT id,title,view,updated,expires,rev,size FROM
      (${latest}) WHERE scope=? AND expires>? ORDER BY updated DESC,id LIMIT 51 OFFSET ?`,
      )
      .all(scope, Date.now(), offset);
    return {
      items: rows.slice(0, 50).map((r) => describe(r as Row)),
      next: rows.length > 50 ? offset + 50 : null,
    };
  }
  remove(scope: string, id: string) {
    const packs = this.db
      .prepare(
        "SELECT pack FROM revisions JOIN artifacts USING(id) WHERE scope=? AND id=?",
      )
      .all(scope, id);
    this.db
      .prepare("DELETE FROM artifacts WHERE scope=? AND id=?")
      .run(scope, id);
    for (const row of packs) this.discard(String(row.pack));
    return { removed: true };
  }
  extend(scope: string, id: string, days: number) {
    const row = this.find(scope, id);
    const expires = Math.max(row.expires, Date.now() + days * day);
    this.db
      .prepare("UPDATE artifacts SET expires=? WHERE id=?")
      .run(expires, id);
    return describe(this.find(scope, id));
  }

  // Wire format: one bounded JSON line then the exact bytes of each file in order.
  // Only server-generated UUIDs ever reach the filesystem.
  async upload(
    scope: string,
    id: string,
    token: string | undefined,
    expected: number,
    req: IncomingMessage,
  ) {
    if (this.pending.size >= 2) throw new Failure(429, "publisher_busy");
    const pack = randomUUID() + ".pack";
    this.pending.add(pack);
    let committed = false;
    try {
      const iter = req.iterator({ destroyOnReturn: false });
      let line = Buffer.alloc(0),
        first: Buffer;
      while (true) {
        const chunk = await iter.next();
        if (chunk.done) throw new Failure(400, "missing_manifest");
        const buf: Buffer = chunk.value;
        const end = buf.indexOf(10);
        line = Buffer.concat([line, end < 0 ? buf : buf.subarray(0, end)]);
        if (line.length > 262144) throw new Failure(413, "manifest_too_large");
        if (end >= 0) {
          first = buf.subarray(end + 1);
          break;
        }
      }
      let input;
      try {
        input = manifest.parse(JSON.parse(line.toString("utf8")));
      } catch {
        throw new Failure(422, "invalid_manifest");
      }
      const names = new Set(input.files.map((f) => f.name));
      if (
        names.size !== input.files.length ||
        (names.size > 1 && !names.has("index.html"))
      )
        throw new Failure(422, "invalid_site");
      let size = 0;
      const entries = input.files.map((f) => {
        const offset = size;
        size += f.size;
        return { ...f, offset };
      });
      if (size > this.config.uploadBytes)
        throw new Failure(413, "publication_too_large");
      const hash = createHash("sha256").update(line);
      async function* body() {
        let count = 0;
        for (let buf = first; ; ) {
          count += buf.length;
          if (count > size) throw new Failure(400, "incorrect_size");
          if (buf.length) {
            hash.update(buf);
            yield buf;
          }
          const part = await iter.next();
          if (part.done) break;
          buf = part.value;
        }
        if (count !== size) throw new Failure(400, "incorrect_size");
      }
      await writeFile(this.path(pack), body(), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      const checksum = hash.digest("hex");
      const now = Date.now();
      const db = this.db;
      if (
        db.prepare("SELECT 1 FROM artifacts WHERE expires<=? LIMIT 1").get(now)
      )
        this.sweep();
      const prev = db.prepare(latest + " WHERE id=?").get(id) as
        | Row
        | undefined;
      if (
        prev &&
        (prev.scope !== scope || (token && prev.tokenHash !== digest(token)))
      )
        throw new Failure(404, "publication_not_found");
      if (!prev && !token) throw new Failure(404, "publication_not_found");
      if (prev && prev.rev !== expected) {
        if (prev.rev === expected + 1 && prev.digest === checksum)
          return describe(prev);
        throw new Failure(409, "revision_conflict");
      }
      const revision = expected + 1;
      const days = input.days ?? prev?.days ?? this.config.days;
      const expired = db
        .prepare(
          "SELECT pack,size,length(CAST(entries AS BLOB)) metadata FROM revisions WHERE id=? AND rev<=?",
        )
        .all(id, revision - this.config.versions);
      const usage = db
        .prepare(
          "SELECT sum(size) n, count(*) files, sum(length(CAST(entries AS BLOB))) descriptors FROM revisions",
        )
        .get()!;
      const used = Number(usage.n);
      const index = JSON.stringify(entries);
      // Empty and tiny files can still consume inodes and large manifests.
      if (
        Number(usage.files) - expired.length >= 10000 ||
        Number(usage.descriptors) +
          Buffer.byteLength(index) -
          expired.reduce((n, r) => n + Number(r.metadata), 0) >
          64_000_000
      )
        throw new Failure(507, "publication_quota");
      if (
        used + size - expired.reduce((n, r) => n + Number(r.size), 0) >
        this.config.quotaBytes
      )
        throw new Failure(507, "publication_quota");
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare(
          `INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title, view=excluded.view, days=excluded.days,
          updated=excluded.updated, expires=excluded.expires, rev=excluded.rev`,
        ).run(
          id,
          scope,
          prev?.tokenHash ?? digest(token!),
          input.title ?? prev?.title ?? "Артефакт",
          input.view ?? prev?.view ?? "fullscreen",
          days,
          now,
          prev?.expires === permanent ? permanent : now + days * day,
          revision,
        );
        db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?,?)").run(
          id,
          revision,
          pack,
          size,
          index,
          checksum,
        );
        db.prepare("DELETE FROM revisions WHERE id=? AND rev<=?").run(
          id,
          revision - this.config.versions,
        );
        db.exec("COMMIT");
        committed = true;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      for (const r of expired) this.discard(String(r.pack));
      return describe(this.find(scope, id));
    } finally {
      this.pending.delete(pack);
      if (!committed) this.discard(pack);
    }
  }
}
