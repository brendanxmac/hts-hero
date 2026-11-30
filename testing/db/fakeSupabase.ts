import type { SupabaseClient } from "@supabase/supabase-js"
import type { Db } from "./pg"

// Enough of the Supabase client, over PGlite, to run the server code that talks to the database
// (libs/tariff-tracker/access.ts, teamActions.ts…) against the real migrations: from().select /
// insert / update / delete / upsert with eq, neq, is, in, gt(e), lt(e), order, limit, range, single
// and maybeSingle, and rpc. As the service role (no row level security), like the server's client.
// Rows come back as PostgREST sends them: timestamps as ISO strings, numerics as numbers.

type Filter = { sql: string; params: unknown[] }

const ident = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`Unsupported column: ${name}`)
  return `"${name}"`
}

const columns = (cols: string) =>
  cols.trim() === "*"
    ? "*"
    : cols
        .split(",")
        .map((c) => ident(c.trim()))
        .join(", ")

const toParam = (v: unknown) => (v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v)

const fromRow = (row: Record<string, unknown>) => {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Date ? v.toISOString() : v
  return out
}

class Query implements PromiseLike<{ data: any; error: any; count?: number | null }> {
  private op: "select" | "insert" | "update" | "delete" | "upsert" = "select"
  private cols = "*"
  private returning: string | null = null
  private values: Record<string, unknown>[] = []
  private patch: Record<string, unknown> = {}
  private filters: Filter[] = []
  private orders: string[] = []
  private limitN: number | null = null
  private offsetN: number | null = null
  private mode: "one" | "maybe" | null = null
  private onConflict: string | null = null
  private countOnly = false

  constructor(
    private db: Db,
    private table: string
  ) {}

  select(cols = "*", opts?: { count?: string; head?: boolean }) {
    if (this.op === "select") {
      this.cols = cols
      if (opts?.head) this.countOnly = true
    } else this.returning = cols
    return this
  }
  insert(values: Record<string, unknown> | Record<string, unknown>[]) {
    this.op = "insert"
    this.values = Array.isArray(values) ? values : [values]
    return this
  }
  upsert(values: Record<string, unknown> | Record<string, unknown>[], opts?: { onConflict?: string }) {
    this.op = "upsert"
    this.values = Array.isArray(values) ? values : [values]
    this.onConflict = opts?.onConflict ?? null
    return this
  }
  update(patch: Record<string, unknown>) {
    this.op = "update"
    this.patch = patch
    return this
  }
  delete() {
    this.op = "delete"
    return this
  }
  private where(sql: string, params: unknown[]) {
    this.filters.push({ sql, params })
    return this
  }
  eq(c: string, v: unknown) {
    return this.where(`${ident(c)} = ?`, [toParam(v)])
  }
  ilike(c: string, v: string) {
    return this.where(`${ident(c)} ILIKE ?`, [v])
  }
  neq(c: string, v: unknown) {
    return this.where(`${ident(c)} <> ?`, [toParam(v)])
  }
  is(c: string, v: null | boolean) {
    return this.where(`${ident(c)} IS ${v === null ? "NULL" : v ? "TRUE" : "FALSE"}`, [])
  }
  not(c: string, op: string, v: unknown) {
    if (op === "is" && v === null) return this.where(`${ident(c)} IS NOT NULL`, [])
    if (op === "eq") return this.where(`${ident(c)} <> ?`, [toParam(v)])
    throw new Error(`Unsupported not(${op})`)
  }
  in(c: string, vs: unknown[]) {
    if (!vs.length) return this.where("false", [])
    return this.where(`${ident(c)} IN (${vs.map(() => "?").join(", ")})`, vs.map(toParam))
  }
  gt(c: string, v: unknown) {
    return this.where(`${ident(c)} > ?`, [v])
  }
  gte(c: string, v: unknown) {
    return this.where(`${ident(c)} >= ?`, [v])
  }
  lt(c: string, v: unknown) {
    return this.where(`${ident(c)} < ?`, [v])
  }
  lte(c: string, v: unknown) {
    return this.where(`${ident(c)} <= ?`, [v])
  }
  order(c: string, opts?: { ascending?: boolean }) {
    this.orders.push(`${ident(c)} ${opts?.ascending === false ? "DESC" : "ASC"}`)
    return this
  }
  limit(n: number) {
    this.limitN = n
    return this
  }
  range(from: number, to: number) {
    this.offsetN = from
    this.limitN = to - from + 1
    return this
  }
  maybeSingle() {
    this.mode = "maybe"
    return this
  }
  single() {
    this.mode = "one"
    return this
  }

  private build(): { sql: string; params: unknown[] } {
    const params: unknown[] = []
    const bind = (sql: string, ps: unknown[]) => {
      let i = 0
      return sql.replace(/\?/g, () => {
        params.push(ps[i++])
        return `$${params.length}`
      })
    }
    const where = () => (this.filters.length ? ` WHERE ${this.filters.map((f) => bind(f.sql, f.params)).join(" AND ")}` : "")
    const t = ident(this.table)
    const ret = (cols: string | null) => (cols ? ` RETURNING ${columns(cols)}` : "")
    switch (this.op) {
      case "select": {
        let sql = `SELECT ${this.countOnly ? "count(*)::int AS count" : columns(this.cols)} FROM ${t}${where()}`
        if (this.orders.length && !this.countOnly) sql += ` ORDER BY ${this.orders.join(", ")}`
        if (this.limitN !== null) sql += ` LIMIT ${this.limitN}`
        if (this.offsetN !== null) sql += ` OFFSET ${this.offsetN}`
        return { sql, params }
      }
      case "insert":
      case "upsert": {
        const keys = Array.from(new Set(this.values.flatMap((v) => Object.keys(v))))
        const rows = this.values.map((v) => `(${keys.map((k) => (k in v ? bind("?", [toParam(v[k])]) : "DEFAULT")).join(", ")})`)
        let sql = `INSERT INTO ${t} (${keys.map(ident).join(", ")}) VALUES ${rows.join(", ")}`
        if (this.op === "upsert") {
          const conflict = this.onConflict ? this.onConflict.split(",").map((c) => ident(c.trim())) : null
          const target = conflict ? `(${conflict.join(", ")})` : `ON CONSTRAINT ${ident(`${this.table}_pkey`)}`
          const updates = keys.filter((k) => !conflict?.includes(ident(k))).map((k) => `${ident(k)} = EXCLUDED.${ident(k)}`)
          sql += ` ON CONFLICT ${target} ${updates.length ? `DO UPDATE SET ${updates.join(", ")}` : "DO NOTHING"}`
        }
        return { sql: sql + ret(this.returning), params }
      }
      case "update": {
        const sets = Object.entries(this.patch).map(([k, v]) => `${ident(k)} = ${bind("?", [toParam(v)])}`)
        return { sql: `UPDATE ${t} SET ${sets.join(", ")}${where()}${ret(this.returning)}`, params }
      }
      case "delete":
        return { sql: `DELETE FROM ${t}${where()}${ret(this.returning)}`, params }
    }
  }

  private async run(): Promise<{ data: any; error: any; count?: number | null }> {
    try {
      const { sql, params } = this.build()
      const res = await this.db.query<Record<string, unknown>>(sql, params)
      const rows = res.rows.map(fromRow)
      if (this.countOnly) return { data: null, error: null, count: Number(rows[0]?.count ?? 0) }
      const returned = this.op === "select" || this.returning ? rows : null
      if (this.mode) {
        const list = returned ?? []
        if (list.length > 1) return { data: null, error: { message: "More than one row", code: "PGRST116" } }
        if (!list.length) return this.mode === "maybe" ? { data: null, error: null } : { data: null, error: { message: "No rows", code: "PGRST116" } }
        return { data: list[0], error: null }
      }
      return { data: returned, error: null }
    } catch (e) {
      const err = e as { message?: string; code?: string }
      return { data: null, error: { message: err.message ?? String(e), code: err.code } }
    }
  }

  then<A = any, B = never>(onFulfilled?: ((v: any) => A | PromiseLike<A>) | null, onRejected?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return this.run().then(onFulfilled, onRejected)
  }
}

export const fakeSupabase = (db: Db): SupabaseClient => {
  const client = {
    from: (table: string) => new Query(db, table),
    rpc: async (fn: string, args: Record<string, unknown> = {}): Promise<{ data: any; error: any }> => {
      try {
        const keys = Object.keys(args)
        const res = await db.query<Record<string, unknown>>(
          `SELECT * FROM ${ident(fn)}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(", ")})`,
          keys.map((k) => toParam(args[k]))
        )
        return { data: res.rows.map(fromRow), error: null }
      } catch (e) {
        const err = e as { message?: string; code?: string }
        return { data: null, error: { message: err.message ?? String(e), code: err.code } }
      }
    },
  }
  return client as unknown as SupabaseClient
}
