import { readFileSync } from "fs"
import { join } from "path"
import { describe, it, expect } from "./test-runner"
import { addTeam, addUser, asService, asUser, Db, failsAsUser, makeDb } from "./db/pg"

// The teams migration (supabase/migrations/duty_guard_teams.sql) against a real Postgres: personal
// data reads exactly as before, team data is shared with the team and nobody else, view-only people
// can't write, membership can't be changed from the browser, and two people saving the catalog
// never overwrite each other.

let dbPromise: Promise<Db> | null = null
const db = () => (dbPromise ??= makeDb())

const CATALOG = (real: boolean) => JSON.stringify({ version: 1, items: [{ code: "6110202010", country: "CN", ...(real ? {} : { example: true }) }] })

const entry = (userId: string, teamId: string | null) =>
  [
    "INSERT INTO tracker_entries (user_id, team_id, hts_code, country, entry_date, customs_value, duty_paid) VALUES ($1, $2, '6110202010', 'CN', '2026-10-01', 1000, 100) RETURNING id",
    [userId, teamId],
  ] as const

const opportunity = (userId: string, teamId: string | null, ref = "AU") =>
  [
    "INSERT INTO tracker_opportunities (user_id, team_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment) VALUES ($1, $2, '6110202010-CN', 'origin', $3, 'Move to Australia', 25, 10, 150) RETURNING id",
    [userId, teamId, ref],
  ] as const

// A team with its workspace set up: an editor, a view-only member, and someone not on it
const setupTeam = async () => {
  const d = await db()
  const teamId = await addTeam(d)
  const editor = await addUser(d, { teamId, role: "admin" })
  const viewer = await addUser(d, { teamId })
  await asService(d, "UPDATE users SET team_access = 'view' WHERE id = $1", [viewer])
  await asService(d, "UPDATE teams SET owner_id = $1 WHERE id = $2", [editor, teamId])
  const outsider = await addUser(d)
  return { d, teamId, editor, viewer, outsider }
}

describe("Duty Guard teams: the migration", () => {
  it("applies on top of the existing Duty Guard tables", async () => {
    const d = await db()
    const tables = await asService<{ table_name: string }>(d, "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('tracker_team_catalogs', 'team_invites', 'team_events')")
    expect(tables.length).toBe(3)
  })

  it("can run again without errors (paste-safe)", async () => {
    const d = await db()
    await d.exec(readFileSync(join(__dirname, "../supabase/migrations/duty_guard_teams.sql"), "utf8"))
    await d.exec(readFileSync(join(__dirname, "../supabase/migrations/duty_guard_teams_cleanup.sql"), "utf8"))
  })

  it("gives a team from Classify an owner (its earliest admin) without setting up its workspace", async () => {
    const d = await db()
    const teamId = (await asService<{ id: string }>(d, "INSERT INTO teams (name) VALUES ('Classify Co') RETURNING id"))[0].id
    await addUser(d, { teamId, createdAt: "2025-01-01T00:00:00Z" })
    const admin = await addUser(d, { teamId, role: "admin", createdAt: "2025-03-01T00:00:00Z" })
    await d.exec(readFileSync(join(__dirname, "../supabase/migrations/duty_guard_teams.sql"), "utf8"))
    const [team] = await asService<{ owner_id: string; duty_guard_at: string | null }>(d, "SELECT owner_id, duty_guard_at FROM teams WHERE id = $1", [teamId])
    expect(team.owner_id).toBe(admin)
    expect(team.duty_guard_at).toBe(null)
  })

  it("leaves existing rows personal", async () => {
    const d = await db()
    const u = await addUser(d)
    await asService(d, ...entry(u, null))
    const rows = await asService<{ team_id: string | null }>(d, "SELECT team_id FROM tracker_entries WHERE user_id = $1", [u])
    expect(rows[0].team_id).toBe(null)
  })
})

describe("Duty Guard teams: personal data is unchanged", () => {
  it("a person reads and writes their own catalog, as before", async () => {
    const d = await db()
    const u = await addUser(d)
    await asUser(d, u, "INSERT INTO tracker_catalogs (user_id, items) VALUES ($1, $2::jsonb)", [u, CATALOG(true)])
    await asUser(d, u, "UPDATE tracker_catalogs SET items = $2::jsonb WHERE user_id = $1", [u, CATALOG(false)])
    const rows = await asUser(d, u, "SELECT user_id FROM tracker_catalogs")
    expect(rows.length).toBe(1)
  })

  it("nobody else reads a person's catalog, entries or savings", async () => {
    const d = await db()
    const u = await addUser(d)
    const other = await addUser(d)
    await asUser(d, u, "INSERT INTO tracker_catalogs (user_id, items) VALUES ($1, $2::jsonb)", [u, CATALOG(true)])
    await asUser(d, u, ...entry(u, null))
    await asUser(d, u, ...opportunity(u, null))
    expect((await asUser(d, other, "SELECT 1 FROM tracker_catalogs WHERE user_id = $1", [u])).length).toBe(0)
    expect((await asUser(d, other, "SELECT 1 FROM tracker_entries WHERE user_id = $1", [u])).length).toBe(0)
    expect((await asUser(d, other, "SELECT 1 FROM tracker_opportunities WHERE user_id = $1", [u])).length).toBe(0)
  })

  it("a person logs, edits and deletes their own entries", async () => {
    const d = await db()
    const u = await addUser(d)
    const [{ id }] = await asUser<{ id: string }>(d, u, ...entry(u, null))
    const updated = await asUser(d, u, "UPDATE tracker_entries SET duty_paid = 5 WHERE id = $1 RETURNING id", [id])
    expect(updated.length).toBe(1)
    const deleted = await asUser(d, u, "DELETE FROM tracker_entries WHERE id = $1 RETURNING id", [id])
    expect(deleted.length).toBe(1)
  })

  it("a person can't write a row as someone else", async () => {
    const d = await db()
    const u = await addUser(d)
    const other = await addUser(d)
    expect(await failsAsUser(d, u, ...entry(other, null))).toBe(true)
    expect(await failsAsUser(d, u, ...opportunity(other, null))).toBe(true)
  })

  it("tracks a saving with the scope-key upsert, once per option", async () => {
    const d = await db()
    const u = await addUser(d)
    const upsert =
      "INSERT INTO tracker_opportunities (user_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment, status) VALUES ($1, '6110202010-CN', 'program', 'A', 'GSP', 10, 0, 50, $2) ON CONFLICT (scope_key, product_key, kind, option_ref) DO UPDATE SET status = EXCLUDED.status RETURNING status"
    await asUser(d, u, upsert, [u, "found"])
    const [row] = await asUser<{ status: string }>(d, u, upsert, [u, "researching"])
    expect(row.status).toBe("researching")
    expect((await asUser(d, u, "SELECT 1 FROM tracker_opportunities WHERE user_id = $1 AND option_ref = 'A'", [u])).length).toBe(1)
  })

  it("the personal trial still starts with the first real imports", async () => {
    const d = await db()
    const u = await addUser(d)
    await asUser(d, u, "INSERT INTO tracker_catalogs (user_id, items) VALUES ($1, $2::jsonb)", [u, CATALOG(false)])
    expect((await asService(d, "SELECT 1 FROM tracker_onboarding WHERE user_id = $1 AND trial_started_at IS NOT NULL", [u])).length).toBe(0)
    await asUser(d, u, "UPDATE tracker_catalogs SET items = $2::jsonb WHERE user_id = $1", [u, CATALOG(true)])
    expect((await asService(d, "SELECT 1 FROM tracker_onboarding WHERE user_id = $1 AND trial_started_at IS NOT NULL", [u])).length).toBe(1)
  })

  it("a person reads their own checks, not anyone else's", async () => {
    const d = await db()
    const u = await addUser(d)
    const other = await addUser(d)
    await asService(d, "INSERT INTO tracker_checks (user_id, kind, ref) VALUES ($1, 'audit', 'e1')", [u])
    expect((await asUser(d, u, "SELECT 1 FROM tracker_checks")).length).toBe(1)
    expect((await asUser(d, other, "SELECT 1 FROM tracker_checks WHERE user_id = $1", [u])).length).toBe(0)
  })
})

describe("Duty Guard teams: shared workspace", () => {
  it("everyone on the team reads the team's entries and savings; others don't", async () => {
    const { d, teamId, editor, viewer, outsider } = await setupTeam()
    await asUser(d, editor, ...entry(editor, teamId))
    await asUser(d, editor, ...opportunity(editor, teamId))
    expect((await asUser(d, viewer, "SELECT 1 FROM tracker_entries WHERE team_id = $1", [teamId])).length).toBe(1)
    expect((await asUser(d, viewer, "SELECT 1 FROM tracker_opportunities WHERE team_id = $1", [teamId])).length).toBe(1)
    expect((await asUser(d, outsider, "SELECT 1 FROM tracker_entries WHERE team_id = $1", [teamId])).length).toBe(0)
    expect((await asUser(d, outsider, "SELECT 1 FROM tracker_opportunities WHERE team_id = $1", [teamId])).length).toBe(0)
  })

  it("an editor edits and deletes a teammate's entry", async () => {
    const { d, teamId, editor } = await setupTeam()
    const second = await addUser(d, { teamId })
    const [{ id }] = await asUser<{ id: string }>(d, editor, ...entry(editor, teamId))
    expect((await asUser(d, second, "UPDATE tracker_entries SET duty_paid = 1 WHERE id = $1 RETURNING id", [id])).length).toBe(1)
    expect((await asUser(d, second, "DELETE FROM tracker_entries WHERE id = $1 RETURNING id", [id])).length).toBe(1)
  })

  it("view-only members can't write anything", async () => {
    const { d, teamId, editor, viewer } = await setupTeam()
    const [{ id }] = await asUser<{ id: string }>(d, editor, ...entry(editor, teamId))
    const [{ id: oppId }] = await asUser<{ id: string }>(d, editor, ...opportunity(editor, teamId))
    expect(await failsAsUser(d, viewer, ...entry(viewer, teamId))).toBe(true)
    expect(await failsAsUser(d, viewer, ...opportunity(viewer, teamId, "VN"))).toBe(true)
    expect((await asUser(d, viewer, "UPDATE tracker_entries SET duty_paid = 1 WHERE id = $1 RETURNING id", [id])).length).toBe(0)
    expect((await asUser(d, viewer, "DELETE FROM tracker_entries WHERE id = $1 RETURNING id", [id])).length).toBe(0)
    expect((await asUser(d, viewer, "UPDATE tracker_opportunities SET status = 'secured' WHERE id = $1 RETURNING id", [oppId])).length).toBe(0)
    expect(
      await failsAsUser(d, viewer, "INSERT INTO tracker_opportunity_events (opportunity_id, user_id, team_id, to_status) VALUES ($1, $2, $3, 'secured')", [oppId, viewer, teamId])
    ).toBe(true)
    expect(await failsAsUser(d, viewer, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 0)", [teamId, CATALOG(true)])).toBe(true)
  })

  it("an editor writes team rows only as themselves, and only for their own team", async () => {
    const { d, teamId, editor, viewer } = await setupTeam()
    const otherTeam = await addTeam(d)
    expect(await failsAsUser(d, editor, ...entry(viewer, teamId))).toBe(true)
    expect(await failsAsUser(d, editor, ...entry(editor, otherTeam))).toBe(true)
  })

  it("someone who leaves loses the team's data, even rows they made", async () => {
    const { d, teamId, editor } = await setupTeam()
    const leaver = await addUser(d, { teamId })
    await asUser(d, leaver, ...entry(leaver, teamId))
    await asService(d, "UPDATE users SET team_id = NULL WHERE id = $1", [leaver])
    expect((await asUser(d, leaver, "SELECT 1 FROM tracker_entries")).length).toBe(0)
    // The team keeps it
    expect((await asUser(d, editor, "SELECT 1 FROM tracker_entries WHERE user_id = $1", [leaver])).length).toBe(1)
  })

  it("someone on a team keeps their personal rows, out of the team's sight", async () => {
    const { d, teamId, editor } = await setupTeam()
    const joiner = await addUser(d)
    await asUser(d, joiner, ...entry(joiner, null))
    await asService(d, "UPDATE users SET team_id = $1 WHERE id = $2", [teamId, joiner])
    expect((await asUser(d, editor, "SELECT 1 FROM tracker_entries WHERE user_id = $1", [joiner])).length).toBe(0)
    // Still theirs (the app shows the team's while they're on it)
    expect((await asUser(d, joiner, "SELECT 1 FROM tracker_entries WHERE user_id = $1 AND team_id IS NULL", [joiner])).length).toBe(1)
  })

  it("a team from Classify without its workspace set up shares nothing", async () => {
    const d = await db()
    const teamId = await addTeam(d, { dutyGuard: false })
    const a = await addUser(d, { teamId })
    const b = await addUser(d, { teamId })
    expect(await failsAsUser(d, a, ...entry(a, teamId))).toBe(true)
    expect((await asUser(d, b, "SELECT 1 FROM tracker_team_catalogs WHERE team_id = $1", [teamId])).length).toBe(0)
  })

  it("the same saving can be in a team and in someone's own data, but not twice in one", async () => {
    const { d, teamId, editor } = await setupTeam()
    await asUser(d, editor, ...opportunity(editor, null, "MX"))
    await asUser(d, editor, ...opportunity(editor, teamId, "MX"))
    const second = await addUser(d, { teamId })
    expect(await failsAsUser(d, second, ...opportunity(second, teamId, "MX"))).toBe(true)
  })

  it("checks are once per team, whoever spends them", async () => {
    const { d, teamId, editor } = await setupTeam()
    const second = await addUser(d, { teamId })
    await asService(d, "INSERT INTO tracker_checks (user_id, team_id, kind, ref) VALUES ($1, $2, 'savings', '6110202010-CN')", [editor, teamId])
    let duplicate = ""
    try {
      await asService(d, "INSERT INTO tracker_checks (user_id, team_id, kind, ref) VALUES ($1, $2, 'savings', '6110202010-CN')", [second, teamId])
    } catch (e) {
      duplicate = (e as { code?: string }).code ?? "error"
    }
    expect(duplicate).toBe("23505")
    // A personal check on the same import doesn't collide
    await asService(d, "INSERT INTO tracker_checks (user_id, kind, ref) VALUES ($1, 'savings', '6110202010-CN')", [second])
    expect((await asUser(d, second, "SELECT 1 FROM tracker_checks WHERE team_id = $1", [teamId])).length).toBe(1)
  })
})

describe("Duty Guard teams: the team catalog", () => {
  it("saves from version 0, then each save moves the version on", async () => {
    const { d, teamId, editor } = await setupTeam()
    const [first] = await asUser<{ saved: boolean; version: number }>(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 0)", [teamId, CATALOG(false)])
    expect(first).toEqual({ saved: true, version: 1 })
    const [second] = await asUser<{ saved: boolean; version: number }>(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 1)", [teamId, CATALOG(true)])
    expect(second).toEqual({ saved: true, version: 2 })
  })

  it("refuses a save that started from an older version", async () => {
    const { d, teamId, editor } = await setupTeam()
    const other = await addUser(d, { teamId })
    await asUser(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 0)", [teamId, CATALOG(false)])
    await asUser(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 1)", [teamId, CATALOG(true)])
    const [stale] = await asUser<{ saved: boolean; version: number }>(d, other, "SELECT * FROM save_team_catalog($1, '{\"version\":1,\"items\":[]}'::jsonb, '{}'::jsonb, 1)", [teamId])
    expect(stale).toEqual({ saved: false, version: 2 })
    const [row] = await asService<{ items: { items: unknown[] } }>(d, "SELECT items FROM tracker_team_catalogs WHERE team_id = $1", [teamId])
    expect(row.items.items.length).toBe(1)
  })

  it("refuses a first save when someone already saved one", async () => {
    const { d, teamId, editor } = await setupTeam()
    await asUser(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 0)", [teamId, CATALOG(true)])
    const [again] = await asUser<{ saved: boolean; version: number }>(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 0)", [teamId, CATALOG(true)])
    expect(again).toEqual({ saved: false, version: 1 })
  })

  it("can't be written directly, read by outsiders, or saved by someone off the team", async () => {
    const { d, teamId, editor, viewer, outsider } = await setupTeam()
    await asUser(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 0)", [teamId, CATALOG(true)])
    expect(await failsAsUser(d, editor, "UPDATE tracker_team_catalogs SET version = 99 WHERE team_id = $1 RETURNING 1", [teamId]).then(async (failed) => failed || (await asService<{ version: number }>(d, "SELECT version FROM tracker_team_catalogs WHERE team_id = $1", [teamId]))[0].version !== 99)).toBe(true)
    expect((await asUser(d, viewer, "SELECT 1 FROM tracker_team_catalogs WHERE team_id = $1", [teamId])).length).toBe(1)
    expect((await asUser(d, outsider, "SELECT 1 FROM tracker_team_catalogs WHERE team_id = $1", [teamId])).length).toBe(0)
    expect(await failsAsUser(d, outsider, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 1)", [teamId, CATALOG(true)])).toBe(true)
  })

  it("starts the team's trial with its first real imports, not the example list", async () => {
    const { d, teamId, editor } = await setupTeam()
    await asUser(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 0)", [teamId, CATALOG(false)])
    expect((await asService<{ trial_started_at: string | null }>(d, "SELECT trial_started_at FROM teams WHERE id = $1", [teamId]))[0].trial_started_at).toBe(null)
    await asUser(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 1)", [teamId, CATALOG(true)])
    expect((await asService<{ trial_started_at: string | null }>(d, "SELECT trial_started_at FROM teams WHERE id = $1", [teamId]))[0].trial_started_at !== null).toBe(true)
  })

  it("keeps a trial the team brought along", async () => {
    const { d, teamId, editor } = await setupTeam()
    await asService(d, "UPDATE teams SET trial_started_at = '2026-11-01T00:00:00Z' WHERE id = $1", [teamId])
    await asUser(d, editor, "SELECT * FROM save_team_catalog($1, $2::jsonb, '{}'::jsonb, 0)", [teamId, CATALOG(true)])
    const [team] = await asService<{ trial_started_at: Date }>(d, "SELECT trial_started_at FROM teams WHERE id = $1", [teamId])
    expect(new Date(team.trial_started_at).toISOString()).toBe("2026-11-01T00:00:00.000Z")
  })
})

describe("Duty Guard teams: membership guards", () => {
  it("nobody moves themselves onto a team, or changes their role or access, from the browser", async () => {
    const { d, teamId, viewer, outsider } = await setupTeam()
    expect(await failsAsUser(d, outsider, "UPDATE users SET team_id = $1 WHERE id = $2", [teamId, outsider])).toBe(true)
    expect(await failsAsUser(d, viewer, "UPDATE users SET team_access = 'edit' WHERE id = $1", [viewer])).toBe(true)
    expect(await failsAsUser(d, viewer, "UPDATE users SET role = 'admin' WHERE id = $1", [viewer])).toBe(true)
    expect(await failsAsUser(d, viewer, "UPDATE users SET team_joined_at = now() WHERE id = $1", [viewer])).toBe(true)
  })

  it("people still edit the rest of their profile", async () => {
    const { d, viewer } = await setupTeam()
    const rows = await asUser(d, viewer, "UPDATE users SET name = 'Sam' WHERE id = $1 RETURNING id", [viewer])
    expect(rows.length).toBe(1)
  })

  it("the server changes membership", async () => {
    const { d, teamId, outsider } = await setupTeam()
    await asService(d, "UPDATE users SET team_id = $1, team_access = 'view', role = 'admin' WHERE id = $2", [teamId, outsider])
    const [u] = await asService<{ team_id: string }>(d, "SELECT team_id FROM users WHERE id = $1", [outsider])
    expect(u.team_id).toBe(teamId)
  })

  it("a team's owner, plan and trial can't be changed from the browser; its profile can", async () => {
    const { d, teamId, editor, viewer } = await setupTeam()
    expect(await failsAsUser(d, viewer, "UPDATE teams SET owner_id = $1 WHERE id = $2", [viewer, teamId])).toBe(true)
    expect(await failsAsUser(d, editor, "UPDATE teams SET trial_ends_override = now() + interval '1 year' WHERE id = $1", [teamId])).toBe(true)
    expect(await failsAsUser(d, editor, "UPDATE teams SET billing_user_id = $1 WHERE id = $2", [editor, teamId])).toBe(true)
    expect(await failsAsUser(d, editor, "UPDATE teams SET duty_guard_at = NULL WHERE id = $1", [teamId])).toBe(true)
    expect((await asUser(d, editor, "UPDATE teams SET name = 'Acme Co' WHERE id = $1 RETURNING id", [teamId])).length).toBe(1)
  })
})

describe("Duty Guard teams: invites", () => {
  it("one open invite per team and address; a revoked one makes room", async () => {
    const { d, teamId } = await setupTeam()
    const insert = "INSERT INTO team_invites (team_id, email, token_hash, expires_at) VALUES ($1, 'sam@example.com', $2, now() + interval '7 days')"
    await asService(d, insert, [teamId, "hash-1"])
    let failed = false
    try {
      await asService(d, insert, [teamId, "hash-2"])
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
    await asService(d, "UPDATE team_invites SET revoked_at = now() WHERE token_hash = 'hash-1'")
    await asService(d, insert, [teamId, "hash-3"])
  })

  it("keeps addresses lower case", async () => {
    const { d, teamId } = await setupTeam()
    let failed = false
    try {
      await asService(d, "INSERT INTO team_invites (team_id, email, token_hash, expires_at) VALUES ($1, 'Sam@Example.com', 'hash-x', now())", [teamId])
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
  })

  it("invites and team events are hidden from the browser", async () => {
    const { d, teamId, editor } = await setupTeam()
    await asService(d, "INSERT INTO team_invites (team_id, email, token_hash, expires_at) VALUES ($1, 'kim@example.com', 'hash-k', now() + interval '7 days')", [teamId])
    await asService(d, "INSERT INTO team_events (team_id, kind) VALUES ($1, 'created')", [teamId])
    expect((await asUser(d, editor, "SELECT 1 FROM team_invites")).length).toBe(0)
    expect((await asUser(d, editor, "SELECT 1 FROM team_events")).length).toBe(0)
  })
})
