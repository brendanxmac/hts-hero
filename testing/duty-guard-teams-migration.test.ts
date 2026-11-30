import { describe, it, expect } from "./test-runner"
import { addUser, applyMigration, asService, asUser, Db, failsAsUser, makeDb } from "./db/pg"

// The teams migration against production as it is today: the schema before it, with data in it,
// and the queries the code live on master makes (the browser's, as a signed-in person, and the
// server's). They must work the same before the migration, after it (while that code is still
// live), and when it's run twice; then the cleanup file, after the new code is deployed.

const MIGRATION = "duty_guard_teams.sql"
const CLEANUP = "duty_guard_teams_cleanup.sql"

const code = (e: unknown) => (e as { code?: string })?.code

// Someone with a bit of everything, written the way the live code writes it
const seedPerson = async (db: Db) => {
  const id = await addUser(db)
  await asUser(db, id, `INSERT INTO tracker_catalogs (user_id, items) VALUES ($1, '{"version":1,"items":[{"code":"6110202010","country":"CN"}]}'::jsonb)`, [id])
  await asUser(db, id, "INSERT INTO tracker_entries (user_id, hts_code, country, entry_date, customs_value, duty_paid) VALUES ($1, '6110202010', 'CN', '2026-10-01', 1000, 100)", [id])
  await asUser(
    db,
    id,
    "INSERT INTO tracker_opportunities (user_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment) VALUES ($1, '6110202010-CN', 'origin', 'VN', 'Move to Vietnam', 25, 10, 100)",
    [id]
  )
  await asService(db, "INSERT INTO tracker_checks (user_id, kind, ref) VALUES ($1, 'savings', '6110202010-CN')", [id])
  await asService(db, "INSERT INTO tracker_onboarding (user_id, trial_started_at) VALUES ($1, now() - interval '2 days') ON CONFLICT (user_id) DO UPDATE SET trial_started_at = EXCLUDED.trial_started_at", [id])
  return id
}

// Everything of one person's, as JSON, without the columns the migration adds
const snapshot = async (db: Db, id: string) => {
  const strip = (rows: Record<string, unknown>[]) => rows.map(({ team_id, scope_key, ...rest }) => (void team_id, void scope_key, rest))
  return JSON.stringify({
    catalog: await asService(db, "SELECT user_id, items, adjustments FROM tracker_catalogs WHERE user_id = $1", [id]),
    entries: strip(await asService(db, "SELECT * FROM tracker_entries WHERE user_id = $1 ORDER BY id", [id])),
    savings: strip(await asService(db, "SELECT * FROM tracker_opportunities WHERE user_id = $1 ORDER BY id", [id])),
    checks: strip(await asService(db, "SELECT * FROM tracker_checks WHERE user_id = $1 ORDER BY kind, ref", [id])),
    onboarding: await asService(db, "SELECT user_id, trial_started_at FROM tracker_onboarding WHERE user_id = $1", [id]),
  })
}

// What the live code does, each the way PostgREST runs it. Returns what went wrong, if anything.
const liveCode = async (db: Db, id: string, other: string) => {
  const problems: string[] = []
  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      await run()
    } catch (e) {
      problems.push(`${name}: ${e instanceof Error ? e.message : e}`)
    }
  }
  // Browser (EntriesContext, OpportunitiesContext, catalogSync on master)
  await step("read own entries", async () => {
    const rows = await asUser(db, id, "SELECT * FROM tracker_entries")
    if (rows.length < 1) throw new Error("own entries missing")
  })
  await step("add + delete an entry", async () => {
    const [row] = await asUser<{ id: string }>(
      db,
      id,
      "INSERT INTO tracker_entries (user_id, hts_code, country, entry_date, customs_value, duty_paid) VALUES ($1, '9403608081', 'VN', '2026-10-02', 500, 0) RETURNING id",
      [id]
    )
    await asUser(db, id, "DELETE FROM tracker_entries WHERE id = $1", [row.id])
  })
  await step("upsert a saving on the old key", () =>
    asUser(
      db,
      id,
      `INSERT INTO tracker_opportunities (user_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment)
       VALUES ($1, '6110202010-CN', 'origin', 'VN', 'Move to Vietnam (edited)', 25, 10, 100)
       ON CONFLICT (user_id, product_key, kind, option_ref) DO UPDATE SET title = EXCLUDED.title`,
      [id]
    )
  )
  await step("one saving, not two", async () => {
    const rows = await asUser<{ title: string }>(db, id, "SELECT title FROM tracker_opportunities")
    if (rows.length !== 1) throw new Error(`${rows.length} savings`)
  })
  await step("log a saving event", async () => {
    const [opp] = await asUser<{ id: string }>(db, id, "SELECT id FROM tracker_opportunities LIMIT 1")
    await asUser(db, id, "INSERT INTO tracker_opportunity_events (user_id, opportunity_id, to_status) VALUES ($1, $2, 'reviewing')", [id, opp.id])
  })
  await step("save the catalog", () =>
    asUser(
      db,
      id,
      `INSERT INTO tracker_catalogs (user_id, items) VALUES ($1, '{"version":1,"items":[{"code":"6110202010","country":"CN"},{"code":"9403608081","country":"VN"}]}'::jsonb)
       ON CONFLICT (user_id) DO UPDATE SET items = EXCLUDED.items, updated_at = now()`,
      [id]
    )
  )
  await step("read own catalog + checks", async () => {
    if ((await asUser(db, id, "SELECT * FROM tracker_catalogs")).length !== 1) throw new Error("catalog not readable")
    if ((await asUser(db, id, "SELECT * FROM tracker_checks")).length < 1) throw new Error("checks not readable")
  })
  await step("can't see someone else's", async () => {
    for (const t of ["tracker_catalogs", "tracker_entries", "tracker_opportunities", "tracker_checks", "tracker_opportunity_events"]) {
      const rows = await asUser<{ user_id: string }>(db, id, `SELECT user_id FROM ${t}`)
      if (rows.some((r) => r.user_id === other)) throw new Error(`sees another person's ${t}`)
    }
  })
  await step("can't write someone else's", async () => {
    if (!(await failsAsUser(db, id, "INSERT INTO tracker_entries (user_id, hts_code, country, entry_date, customs_value, duty_paid) VALUES ($1, '1', 'CN', '2026-10-01', 1, 1)", [other])))
      throw new Error("wrote another person's entry")
  })
  // Server (app/api/tracker/checks on master): a check already spent is a 23505
  await step("spending a check twice is a duplicate", async () => {
    try {
      await asService(db, "INSERT INTO tracker_checks (user_id, kind, ref) VALUES ($1, 'savings', '6110202010-CN')", [id])
      throw new Error("no duplicate error")
    } catch (e) {
      if (code(e) !== "23505") throw e
    }
  })
  await step("spend a new check", () => asService(db, "INSERT INTO tracker_checks (user_id, kind, ref) VALUES ($1, 'audit', 'E-1') ON CONFLICT DO NOTHING", [id]))
  // Profile writes the live code makes (Stripe webhook, logo upload): not team fields
  await step("update own profile", () => asUser(db, id, "UPDATE users SET name = 'Pat' WHERE id = $1", [id]))
  return problems
}

describe("Duty Guard teams migration: production as it is today", () => {
  it("the live code works before the migration (the baseline)", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    const b = await seedPerson(db)
    expect(await liveCode(db, a, b)).toEqual([])
  })

  it("keeps everyone's data exactly as it was", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    const b = await seedPerson(db)
    const before = [await snapshot(db, a), await snapshot(db, b)]
    await applyMigration(db, MIGRATION)
    expect([await snapshot(db, a), await snapshot(db, b)]).toEqual(before)
    const teamRows = await asService<{ n: number }>(
      db,
      `SELECT (SELECT count(*) FROM tracker_entries WHERE team_id IS NOT NULL) + (SELECT count(*) FROM tracker_opportunities WHERE team_id IS NOT NULL)
        + (SELECT count(*) FROM tracker_checks WHERE team_id IS NOT NULL) + (SELECT count(*) FROM tracker_team_catalogs) AS n`
    )
    expect(Number(teamRows[0].n)).toBe(0)
  })

  it("the live code still works after the migration, before the new code is deployed", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    const b = await seedPerson(db)
    await applyMigration(db, MIGRATION)
    expect(await liveCode(db, a, b)).toEqual([])
    expect(await liveCode(db, b, a)).toEqual([])
  })

  it("can be run twice", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    const b = await seedPerson(db)
    await applyMigration(db, MIGRATION)
    const once = await snapshot(db, a)
    await applyMigration(db, MIGRATION)
    expect(await snapshot(db, a)).toBe(once)
    expect(await liveCode(db, a, b)).toEqual([])
    const policies = await asService<{ n: number }>(db, "SELECT count(*) AS n FROM pg_policies WHERE tablename = 'tracker_entries'")
    expect(Number(policies[0].n)).toBe(8)
  })

  it("Classify teams: the earliest admin owns it, nothing moves, Duty Guard isn't set up", async () => {
    const db = await makeDb({ before: MIGRATION })
    const [team] = await asService<{ id: string }>(db, "INSERT INTO teams (name) VALUES ('Classify Co') RETURNING id")
    const [empty] = await asService<{ id: string }>(db, "INSERT INTO teams (name) VALUES ('No one') RETURNING id")
    const [noAdmin] = await asService<{ id: string }>(db, "INSERT INTO teams (name) VALUES ('No admin') RETURNING id")
    const early = await addUser(db, { teamId: team.id, role: "user", createdAt: "2025-01-01T00:00:00Z" })
    const admin = await addUser(db, { teamId: team.id, role: "admin", createdAt: "2025-06-01T00:00:00Z" })
    await addUser(db, { teamId: team.id, role: "admin", createdAt: "2025-09-01T00:00:00Z" })
    const first = await addUser(db, { teamId: noAdmin.id, role: "user", createdAt: "2025-02-01T00:00:00Z" })
    await addUser(db, { teamId: noAdmin.id, role: "user", createdAt: "2025-03-01T00:00:00Z" })
    // A member of a Classify team with their own Duty Guard data
    await asUser(db, early, `INSERT INTO tracker_catalogs (user_id, items) VALUES ($1, '{"version":1,"items":[{"code":"6110202010","country":"CN"}]}'::jsonb)`, [early])
    const before = await snapshot(db, early)
    await applyMigration(db, MIGRATION)
    const teams = await asService<{ name: string; owner_id: string | null; duty_guard_at: string | null }>(db, "SELECT name, owner_id, duty_guard_at FROM teams ORDER BY name")
    const byName = Object.fromEntries(teams.map((t) => [t.name, t]))
    expect(byName["Classify Co"].owner_id).toBe(admin)
    expect(byName["No admin"].owner_id).toBe(first)
    expect(byName["No one"].owner_id).toBe(null)
    expect(teams.every((t) => t.duty_guard_at === null)).toBe(true)
    expect(await snapshot(db, early)).toBe(before)
    expect((await asUser(db, early, "SELECT * FROM tracker_catalogs")).length).toBe(1)
    // Roles and membership untouched
    const people = await asService<{ role: string; team_id: string }>(db, "SELECT role, team_id FROM users WHERE team_id = $1 ORDER BY created_at", [team.id])
    expect(people.map((p) => p.role)).toEqual(["user", "admin", "admin"])
    void empty
  })

  it("the browser can't change team fields any more, but the rest of a profile, yes", async () => {
    const db = await makeDb({ before: MIGRATION })
    const [team] = await asService<{ id: string }>(db, "INSERT INTO teams (name) VALUES ('Classify Co') RETURNING id")
    const [other] = await asService<{ id: string }>(db, "INSERT INTO teams (name) VALUES ('Other') RETURNING id")
    const admin = await addUser(db, { teamId: team.id, role: "admin" })
    await applyMigration(db, MIGRATION)
    expect(await failsAsUser(db, admin, "UPDATE users SET team_id = $2 WHERE id = $1", [admin, other.id])).toBe(true)
    expect(await failsAsUser(db, admin, "UPDATE users SET role = 'superAdmin' WHERE id = $1", [admin])).toBe(true)
    expect(await failsAsUser(db, admin, "UPDATE teams SET duty_guard_at = now() WHERE id = $1", [team.id])).toBe(true)
    expect(await failsAsUser(db, admin, "UPDATE users SET name = 'Pat', stripe_customer_id = 'cus_1' WHERE id = $1", [admin])).toBe(false)
    // Classify's team settings (name, logo) still save from the browser
    expect(await failsAsUser(db, admin, "UPDATE teams SET name = 'Classify Co Ltd', logo = 'x.png' WHERE id = $1", [team.id])).toBe(false)
  })

  it("the cleanup: the new code's key works, then it can be run twice", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    await applyMigration(db, MIGRATION)
    await applyMigration(db, CLEANUP)
    await applyMigration(db, CLEANUP)
    await asUser(
      db,
      a,
      `INSERT INTO tracker_opportunities (user_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment)
       VALUES ($1, '6110202010-CN', 'origin', 'VN', 'Edited', 25, 10, 100)
       ON CONFLICT (scope_key, product_key, kind, option_ref) DO UPDATE SET title = EXCLUDED.title`,
      [a]
    )
    const rows = await asUser<{ title: string }>(db, a, "SELECT title FROM tracker_opportunities")
    expect(rows.map((r) => r.title)).toEqual(["Edited"])
  })

  it("the new code's key works before the cleanup too (deploy, then cleanup)", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    await applyMigration(db, MIGRATION)
    await asUser(
      db,
      a,
      `INSERT INTO tracker_opportunities (user_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment)
       VALUES ($1, '6110202010-CN', 'origin', 'VN', 'Edited', 25, 10, 100)
       ON CONFLICT (scope_key, product_key, kind, option_ref) DO UPDATE SET title = EXCLUDED.title`,
      [a]
    )
    expect((await asUser<{ title: string }>(db, a, "SELECT title FROM tracker_opportunities")).map((r) => r.title)).toEqual(["Edited"])
  })

  it("a migration that fails part way changes nothing (it runs as one transaction)", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    const before = await snapshot(db, a)
    const sql = (await import("fs")).readFileSync(require("path").join(__dirname, "../supabase/migrations", MIGRATION), "utf8")
    // A failure just before the end: everything before it is rolled back
    let failed = false
    try {
      await db.exec(sql.replace(/\nCOMMIT;\s*$/, "\nSELECT 1/0;\nCOMMIT;"))
    } catch {
      failed = true
      await db.exec("ROLLBACK")
    }
    expect(failed).toBe(true)
    const cols = await asService<{ n: number }>(db, "SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'tracker_entries' AND column_name = 'team_id'")
    expect(Number(cols[0].n)).toBe(0)
    expect(await snapshot(db, a)).toBe(before)
  })

  it("stops, changing nothing, when production has a policy the migration doesn't know", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    await asService(db, `CREATE POLICY "Admins read all entries" ON tracker_entries FOR SELECT USING (true)`)
    const before = await snapshot(db, a)
    let message = ""
    try {
      await applyMigration(db, MIGRATION)
    } catch (e) {
      message = e instanceof Error ? e.message : String(e)
      await db.exec("ROLLBACK").catch((): undefined => undefined)
    }
    expect(message.includes("Admins read all entries")).toBe(true)
    const cols = await asService<{ n: number }>(db, "SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'teams' AND column_name = 'owner_id'")
    expect(Number(cols[0].n)).toBe(0)
    expect(await snapshot(db, a)).toBe(before)
  })

  it("drops the checks' old key and the savings' old key whatever they're called", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    await asService(db, "ALTER TABLE tracker_checks RENAME CONSTRAINT tracker_checks_pkey TO checks_pk_renamed")
    await asService(db, "ALTER TABLE tracker_opportunities RENAME CONSTRAINT tracker_opportunities_user_id_product_key_kind_option_ref_key TO opp_key_renamed")
    await applyMigration(db, MIGRATION)
    const pk = await asService<{ conname: string }>(db, "SELECT conname FROM pg_constraint WHERE conrelid = 'tracker_checks'::regclass AND contype = 'p'")
    expect(pk.map((r) => r.conname)).toEqual(["tracker_checks_pkey"])
    await applyMigration(db, CLEANUP)
    const old = await asService(db, "SELECT conname FROM pg_constraint WHERE conrelid = 'tracker_opportunities'::regclass AND conname = 'opp_key_renamed'")
    expect(old.length).toBe(0)
    // A team row beside the same person's own saving: allowed once the old key is gone
    const [team] = await asService<{ id: string }>(db, "INSERT INTO teams (name, owner_id, duty_guard_at) VALUES ('T', $1, now()) RETURNING id", [a])
    await asService(db, "UPDATE users SET team_id = $1 WHERE id = $2", [team.id, a])
    await asService(
      db,
      "INSERT INTO tracker_opportunities (user_id, team_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment) VALUES ($1, $2, '6110202010-CN', 'origin', 'VN', 'Team copy', 25, 10, 100)",
      [a, team.id]
    )
    const rows = await asService(db, "SELECT id FROM tracker_opportunities WHERE user_id = $1", [a])
    expect(rows.length).toBe(2)
    // And the check spent by the team doesn't clash with the same check spent on their own
    await asService(db, "INSERT INTO tracker_checks (user_id, team_id, kind, ref) VALUES ($1, $2, 'savings', '6110202010-CN')", [a, team.id])
  })

  it("the cleanup refuses to run before the migration", async () => {
    const db = await makeDb({ before: MIGRATION })
    let failed = false
    try {
      await applyMigration(db, CLEANUP)
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
    const old = await asService(db, "SELECT conname FROM pg_constraint WHERE conrelid = 'tracker_opportunities'::regclass AND contype = 'u'")
    expect(old.length).toBe(1)
  })

  it("the preflight passes on today's schema, flags an unknown policy, and changes nothing", async () => {
    const { readFileSync } = await import("fs")
    const sql = readFileSync(require("path").join(__dirname, "../supabase/duty_guard_teams_preflight.sql"), "utf8")
    const run = async (db: Db) => (await db.query<{ check: string; ok: boolean; detail: string | null }>(sql)).rows
    const db = await makeDb({ before: MIGRATION })
    await seedPerson(db)
    const fresh = await run(db)
    expect(fresh.length).toBe(10)
    expect(fresh.filter((r) => !r.ok).map((r) => r.check)).toEqual([])
    // After the migration: everything still passes but "not run yet"
    await applyMigration(db, MIGRATION)
    expect((await run(db)).filter((r) => !r.ok).map((r) => r.check)).toEqual(["Not run yet (teams.owner_id missing)"])
    const other = await makeDb({ before: MIGRATION })
    await asService(other, `CREATE POLICY "Admins read all entries" ON tracker_entries FOR SELECT USING (true)`)
    const flagged = (await run(other)).find((r) => r.check.startsWith("No unknown policies"))!
    expect(flagged.ok).toBe(false)
    expect(flagged.detail).toBe('tracker_entries: "Admins read all entries"')
  })

  it("checks get a new primary key (team or person, kind, ref) and a person index, run once or twice", async () => {
    const db = await makeDb({ before: MIGRATION })
    const a = await seedPerson(db)
    const pkCols = async () =>
      (
        await asService<{ cols: string }>(
          db,
          `SELECT string_agg(a.attname, ',' ORDER BY a.attname) AS cols FROM pg_constraint c
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
           WHERE c.conrelid = 'tracker_checks'::regclass AND c.contype = 'p'`
        )
      )[0]?.cols
    expect(await pkCols()).toBe("kind,ref,user_id")
    await applyMigration(db, MIGRATION)
    expect(await pkCols()).toBe("kind,ref,scope_key")
    await applyMigration(db, MIGRATION)
    expect(await pkCols()).toBe("kind,ref,scope_key")
    const idx = await asService(db, "SELECT indexname FROM pg_indexes WHERE tablename = 'tracker_checks' AND indexname = 'idx_tracker_checks_user'")
    expect(idx.length).toBe(1)
    // The live checks route still gets its duplicate error
    let dup = ""
    try {
      await asService(db, "INSERT INTO tracker_checks (user_id, kind, ref) VALUES ($1, 'savings', '6110202010-CN')", [a])
    } catch (e) {
      dup = code(e) ?? ""
    }
    expect(dup).toBe("23505")
  })

  it("a database that ran the first version of the migration (dev) gets the new checks key", async () => {
    const db = await makeDb({ before: MIGRATION })
    await seedPerson(db)
    // What the first version left: no primary key, the scope index
    await applyMigration(db, MIGRATION)
    await asService(db, "ALTER TABLE tracker_checks DROP CONSTRAINT tracker_checks_pkey")
    await asService(db, "ALTER TABLE tracker_checks ALTER COLUMN scope_key DROP NOT NULL")
    await asService(db, "CREATE UNIQUE INDEX idx_tracker_checks_scope ON tracker_checks (scope_key, kind, ref)")
    await applyMigration(db, MIGRATION)
    const pk = await asService(db, "SELECT conname FROM pg_constraint WHERE conrelid = 'tracker_checks'::regclass AND contype = 'p'")
    expect(pk.length).toBe(1)
  })

  it("the browser can't move a row between a team and someone's own data; editing in place still works", async () => {
    const db = await makeDb({ before: MIGRATION })
    await applyMigration(db, MIGRATION)
    await applyMigration(db, CLEANUP)
    const owner = await addUser(db)
    const editor = await addUser(db)
    const [team] = await asService<{ id: string }>(db, "INSERT INTO teams (name, owner_id, duty_guard_at) VALUES ('T', $1, now()) RETURNING id", [owner])
    await asService(db, "UPDATE users SET team_id = $1, team_access = 'edit' WHERE id = ANY($2::uuid[])", [team.id, [owner, editor]])
    const [entry] = await asService<{ id: string }>(
      db,
      "INSERT INTO tracker_entries (user_id, team_id, hts_code, country, entry_date, customs_value, duty_paid) VALUES ($1, $2, '6110202010', 'CN', '2026-10-01', 1000, 100) RETURNING id",
      [owner, team.id]
    )
    await asService(
      db,
      "INSERT INTO tracker_opportunities (user_id, team_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment) VALUES ($1, $2, 'p', 'origin', 'VN', 'T', 25, 10, 100)",
      [owner, team.id]
    )
    expect(await failsAsUser(db, editor, "UPDATE tracker_entries SET team_id = NULL, user_id = $1 WHERE id = $2", [editor, entry.id])).toBe(true)
    expect(await failsAsUser(db, editor, "UPDATE tracker_opportunities SET team_id = NULL, user_id = $1 WHERE team_id = $2", [editor, team.id])).toBe(true)
    // A personal row can't be pushed into the team either
    await asUser(db, editor, "INSERT INTO tracker_entries (user_id, hts_code, country, entry_date, customs_value, duty_paid) VALUES ($1, '1', 'CN', '2026-10-01', 1, 1)", [editor])
    expect(await failsAsUser(db, editor, "UPDATE tracker_entries SET team_id = $2 WHERE user_id = $1 AND team_id IS NULL", [editor, team.id])).toBe(true)
    // Editing in place: the entry, and the new code's savings upsert (it writes user_id as the editor)
    expect(await failsAsUser(db, editor, "UPDATE tracker_entries SET duty_paid = 120 WHERE id = $1", [entry.id])).toBe(false)
    await asUser(
      db,
      editor,
      `INSERT INTO tracker_opportunities (user_id, team_id, product_key, kind, option_ref, title, rate_before, rate_after, usd_per_shipment)
       VALUES ($1, $2, 'p', 'origin', 'VN', 'Edited', 25, 10, 100)
       ON CONFLICT (scope_key, product_key, kind, option_ref) DO UPDATE SET user_id = EXCLUDED.user_id, team_id = EXCLUDED.team_id, title = EXCLUDED.title`,
      [editor, team.id]
    )
    const rows = await asService<{ title: string; team_id: string }>(db, "SELECT title, team_id FROM tracker_opportunities WHERE team_id = $1", [team.id])
    expect(rows.map((r) => r.title)).toEqual(["Edited"])
  })

  it("Classify owner: a person with no role doesn't outrank the admins; a super admin counts as one", async () => {
    const db = await makeDb({ before: MIGRATION })
    await asService(db, "ALTER TABLE users ALTER COLUMN role DROP NOT NULL")
    const [t1] = await asService<{ id: string }>(db, "INSERT INTO teams (name) VALUES ('A') RETURNING id")
    const [t2] = await asService<{ id: string }>(db, "INSERT INTO teams (name) VALUES ('B') RETURNING id")
    const nobody = await addUser(db, { teamId: t1.id, createdAt: "2025-01-01T00:00:00Z" })
    await asService(db, "UPDATE users SET role = NULL WHERE id = $1", [nobody])
    const admin = await addUser(db, { teamId: t1.id, role: "admin", createdAt: "2025-05-01T00:00:00Z" })
    await addUser(db, { teamId: t2.id, role: "user", createdAt: "2025-01-01T00:00:00Z" })
    const sup = await addUser(db, { teamId: t2.id, role: "superAdmin", createdAt: "2025-05-01T00:00:00Z" })
    await applyMigration(db, MIGRATION)
    const owners = await asService<{ name: string; owner_id: string }>(db, "SELECT name, owner_id FROM teams ORDER BY name")
    expect(owners.map((t) => t.owner_id)).toEqual([admin, sup])
  })
})
