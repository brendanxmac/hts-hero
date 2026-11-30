import { readFileSync } from "fs"
import { join } from "path"
import { PGlite } from "@electric-sql/pglite"

// A real Postgres in memory (PGlite) with the parts of Supabase the migrations lean on: the auth
// schema (auth.users, auth.uid(), auth.role()), the authenticated role that row level security
// applies to, and the tables made outside the migrations folder (users, teams, purchases). Then the
// Duty Guard migrations, in the order they were applied, so the tests run against the real SQL.

const MIGRATIONS = [
  "tariff_tracker_accounts.sql",
  "tracker_onboarding.sql",
  "tracker_entry_adjustments.sql",
  "duty_guard_teams.sql",
  "duty_guard_teams_cleanup.sql",
]

const SUPABASE = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz NOT NULL DEFAULT now());
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $$;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO anon, authenticated, service_role;

  CREATE TABLE teams (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text,
    logo text,
    disclaimer text,
    address text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE users (
    id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
    name text,
    email text,
    team_id uuid REFERENCES teams (id),
    role text NOT NULL DEFAULT 'user',
    stripe_customer_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  ALTER TABLE users ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "Users update their own profile" ON users FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
  CREATE POLICY "Users read their own profile" ON users FOR SELECT USING (auth.uid() = id);
  ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
  CREATE POLICY "Members update their team" ON teams FOR UPDATE USING (true) WITH CHECK (true);
  CREATE POLICY "Members read their team" ON teams FOR SELECT USING (true);
  CREATE TABLE purchases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid REFERENCES auth.users (id),
    product_name text,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );
`

export type Db = PGlite

// Runs one migration file, as the SQL editor would
export const applyMigration = async (db: Db, file: string) => {
  try {
    await db.exec(readFileSync(join(__dirname, "../../supabase/migrations", file), "utf8"))
  } catch (e) {
    throw new Error(`${file}: ${e instanceof Error ? e.message : e}`)
  }
  await grant(db)
}

const grant = (db: Db) =>
  db.exec(`
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated, service_role;
  `)

// The database with every migration, or (before) the schema as it was before that file: production
// today, for testing a migration against the code that's live while it runs
export const makeDb = async (opts: { before?: string } = {}): Promise<Db> => {
  const db = new PGlite()
  await db.exec(SUPABASE)
  const stop = opts.before ? MIGRATIONS.indexOf(opts.before) : MIGRATIONS.length
  if (stop < 0) throw new Error(`No migration ${opts.before}`)
  for (const file of MIGRATIONS.slice(0, stop)) await applyMigration(db, file)
  await grant(db)
  return db
}

// Runs as a signed-in person, with row level security, as a browser request would: the rows they
// see, or the error Postgres gives
export const asUser = async <T = Record<string, unknown>>(db: Db, userId: string, sql: string, params: readonly unknown[] = []) => {
  await db.exec("BEGIN")
  try {
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)", [userId])
    await db.exec("SET LOCAL ROLE authenticated")
    const res = await db.query<T>(sql, [...params])
    await db.exec("COMMIT")
    return res.rows
  } catch (e) {
    await db.exec("ROLLBACK")
    throw e
  }
}

// Whether a signed-in person's statement fails (row level security, a guard)
export const failsAsUser = async (db: Db, userId: string, sql: string, params: readonly unknown[] = []) => {
  try {
    await asUser(db, userId, sql, [...params])
    return false
  } catch {
    return true
  }
}

// As the server (service role: no row level security)
export const asService = async <T = Record<string, unknown>>(db: Db, sql: string, params: readonly unknown[] = []) => {
  const res = await db.query<T>(sql, [...params])
  return res.rows
}

let n = 0
// A person with an account: auth.users and users rows
export const addUser = async (db: Db, opts: { teamId?: string | null; role?: string; createdAt?: string } = {}) => {
  n++
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
  await db.query("INSERT INTO auth.users (id, email, created_at) VALUES ($1, $2, COALESCE($3::timestamptz, now()))", [id, `user${n}@example.com`, opts.createdAt ?? null])
  await db.query("INSERT INTO users (id, email, team_id, role, created_at) VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()))", [
    id,
    `user${n}@example.com`,
    opts.teamId ?? null,
    opts.role ?? "user",
    opts.createdAt ?? null,
  ])
  return id
}

export const addTeam = async (db: Db, opts: { dutyGuard?: boolean; ownerId?: string | null; name?: string } = {}) => {
  const rows = await asService<{ id: string }>(db, "INSERT INTO teams (name, owner_id, duty_guard_at) VALUES ($1, $2, $3) RETURNING id", [
    opts.name ?? "Acme Imports",
    opts.ownerId ?? null,
    opts.dutyGuard === false ? null : new Date().toISOString(),
  ])
  return rows[0].id
}
