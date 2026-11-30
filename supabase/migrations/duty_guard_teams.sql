-- ============================================================
-- Duty Guard teams: a shared workspace per team
--
-- A team's imports, entry audits, savings and the checks it has spent belong to the team, not to
-- whoever made them, so they stay put as people join and leave. Each person keeps their own alert
-- settings (tracker_alert_settings, tracker_alert_emails) and their own alert history.
--
--   teams.duty_guard_at      when the team's Duty Guard workspace was set up (null: a team from
--                            Classify that hasn't set it up yet; its people keep their own data)
--   teams.owner_id           the owner: whose plan covers the team, and who changes the plan
--   teams.billing_user_id    who pays, when that's not the owner (ownership handed over while the
--                            old owner's plan still runs: billing stays with the purchase)
--   teams.trial_started_at   the team's trial (the creator's, carried over; or its first imports)
--   users.team_access        edit or view, inside the team (users.role 'admin' manages it)
--
-- A personal row has team_id null and belongs to user_id, as before. A team row has team_id set,
-- and user_id is who made it. Someone who joins a team keeps their personal rows (hidden while
-- they're on it, back if they leave); the person who creates the team brings theirs in.
--
-- Membership changes only through the server (the team API routes, with the service role): the
-- users and teams guards below refuse them from the browser.
--
-- Apply by pasting into the SQL editor, BEFORE deploying the code. It's safe to run while the
-- current code is live: every existing row is personal and reads as it does today. Then, after the
-- deploy, run duty_guard_teams_cleanup.sql.
--
-- It runs as one transaction: if anything fails, nothing changes. Safe to run again.
-- ============================================================

BEGIN;

-- Waits at most 5 seconds for a busy table, then stops (changing nothing): paste it again
SET LOCAL lock_timeout = '5s';

-- ── Before anything changes: the database is the one this was written for ──
-- Stops (changing nothing) when a table has a row level security policy this file doesn't know: it
-- would stay in place beside the new ones and could show team rows to the wrong people.
DO $$
DECLARE
  unknown text;
BEGIN
  IF to_regprocedure('tracker_catalog_has_real_items(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Run tracker_onboarding.sql first: tracker_catalog_has_real_items is missing';
  END IF;
  SELECT string_agg(format('%s: "%s"', tablename, policyname), ', ') INTO unknown
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('tracker_entries', 'tracker_opportunities', 'tracker_opportunity_events', 'tracker_checks', 'tracker_team_catalogs')
    AND policyname NOT IN (
      'Users read their own entries', 'Users create their own entries', 'Users update their own entries', 'Users delete their own entries',
      'Team members read team entries', 'Team editors create team entries', 'Team editors update team entries', 'Team editors delete team entries',
      'Users manage their own opportunities', 'Team members read team opportunities', 'Team editors create team opportunities', 'Team editors update team opportunities',
      'Users read their own opportunity events', 'Users log their own opportunity events', 'Team members read team opportunity events', 'Team editors log team opportunity events',
      'Users read their own checks', 'Team members read team checks',
      'Team members read their team''s catalog'
    );
  IF unknown IS NOT NULL THEN
    RAISE EXCEPTION 'Nothing was changed. These policies aren''t in the migrations, so check them first: %', unknown;
  END IF;
END;
$$;

-- ── Teams and members ──

ALTER TABLE teams ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES auth.users (id) ON DELETE SET NULL;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS billing_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS duty_guard_at timestamptz;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS trial_started_at timestamptz;
-- Set by the admin (/admin/teams) to give a team longer: the trial ends here when it's later
ALTER TABLE teams ADD COLUMN IF NOT EXISTS trial_ends_override timestamptz;
-- A Classify team: its people share classifications and get Classify's team access. Every team
-- made before this is one; a team made from Duty Guard (the first invite) isn't, so making or
-- joining it gives nobody Classify.
ALTER TABLE teams ADD COLUMN IF NOT EXISTS classify_team boolean NOT NULL DEFAULT true;

ALTER TABLE users ADD COLUMN IF NOT EXISTS team_access text NOT NULL DEFAULT 'edit';
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_team_access_check;
ALTER TABLE users ADD CONSTRAINT users_team_access_check CHECK (team_access IN ('edit', 'view'));
-- When they joined their team: seats go to the earliest when a plan has fewer than the team has
ALTER TABLE users ADD COLUMN IF NOT EXISTS team_joined_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_users_team_id ON users (team_id);

-- The same for one person's own trial (/admin/teams)
ALTER TABLE tracker_onboarding ADD COLUMN IF NOT EXISTS trial_ends_override timestamptz;

-- Membership and the team's plan fields change only from the server. current_user is the role the
-- statement runs as: a browser request's 'authenticated', but the owner inside the SECURITY DEFINER
-- functions here (the team trial trigger) and 'service_role' on the server.
CREATE OR REPLACE FUNCTION users_guard_team_fields()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.team_id IS DISTINCT FROM OLD.team_id
       OR NEW.role IS DISTINCT FROM OLD.role
       OR NEW.team_access IS DISTINCT FROM OLD.team_access
       OR NEW.team_joined_at IS DISTINCT FROM OLD.team_joined_at) THEN
    RAISE EXCEPTION 'Team membership changes through HTS Hero only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_guard_team_fields ON users;
CREATE TRIGGER users_guard_team_fields
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION users_guard_team_fields();

CREATE OR REPLACE FUNCTION teams_guard_duty_guard_fields()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.owner_id IS DISTINCT FROM OLD.owner_id
       OR NEW.billing_user_id IS DISTINCT FROM OLD.billing_user_id
       OR NEW.duty_guard_at IS DISTINCT FROM OLD.duty_guard_at
       OR NEW.trial_started_at IS DISTINCT FROM OLD.trial_started_at
       OR NEW.trial_ends_override IS DISTINCT FROM OLD.trial_ends_override
       OR NEW.classify_team IS DISTINCT FROM OLD.classify_team) THEN
    RAISE EXCEPTION 'Team plan changes through HTS Hero only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS teams_guard_duty_guard_fields ON teams;
CREATE TRIGGER teams_guard_duty_guard_fields
  BEFORE UPDATE ON teams
  FOR EACH ROW EXECUTE FUNCTION teams_guard_duty_guard_fields();

-- The signed-in person's access to a team's Duty Guard workspace: 'edit', 'view', or null when
-- they're not on it (or it isn't set up). Row level security on the team rows reads it. Whether
-- the team's plan still covers them is the server's call (libs/tariff-tracker/team.ts).
CREATE OR REPLACE FUNCTION tracker_team_access(p_team uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT u.team_access
  FROM users u
  JOIN teams t ON t.id = u.team_id
  WHERE u.id = auth.uid() AND u.team_id = p_team AND t.duty_guard_at IS NOT NULL;
$$;

-- Invitations: by email, for 7 days, one open per team and address. Only a hash of the link's
-- token is kept. Service role only.
CREATE TABLE IF NOT EXISTS team_invites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id      uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  email        text NOT NULL CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 320),
  role         text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  access       text NOT NULL DEFAULT 'edit' CHECK (access IN ('edit', 'view')),
  token_hash   text NOT NULL UNIQUE,
  invited_by   uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  accepted_at  timestamptz,
  accepted_by  uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  revoked_at   timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_team_invites_open ON team_invites (team_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_team_invites_email ON team_invites (email);

ALTER TABLE team_invites ENABLE ROW LEVEL SECURITY;

-- What happened in each team, for the record and the admin page: created, invited, joined, left,
-- removed, role and access changes, ownership handed over, trial extended. Service role only.
CREATE TABLE IF NOT EXISTS team_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id     uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  actor_id    uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  subject_id  uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  kind        text NOT NULL,
  details     jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_team_events_team ON team_events (team_id, created_at DESC);

ALTER TABLE team_events ENABLE ROW LEVEL SECURITY;

-- ── The team's catalog ──

-- One per team, in the same shape as tracker_catalogs. `version` goes up with every save: a save
-- names the version it started from and is refused when someone else saved since
-- (save_team_catalog), so two people editing never overwrite each other.
CREATE TABLE IF NOT EXISTS tracker_team_catalogs (
  team_id      uuid PRIMARY KEY REFERENCES teams (id) ON DELETE CASCADE,
  items        jsonb NOT NULL DEFAULT '[]'::jsonb,
  adjustments  jsonb NOT NULL DEFAULT '{}'::jsonb,
  version      integer NOT NULL DEFAULT 1,
  updated_by   uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tracker_team_catalogs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Team members read their team's catalog" ON tracker_team_catalogs;
CREATE POLICY "Team members read their team's catalog" ON tracker_team_catalogs
  FOR SELECT USING (tracker_team_access(team_id) IS NOT NULL);

-- Saves the team's catalog when nobody saved since `p_version` (0: there's none yet). Returns
-- whether it saved and the version the team now has.
CREATE OR REPLACE FUNCTION save_team_catalog(p_team uuid, p_items jsonb, p_adjustments jsonb, p_version integer)
RETURNS TABLE (saved boolean, version integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_version integer;
BEGIN
  IF tracker_team_access(p_team) IS DISTINCT FROM 'edit' THEN
    RAISE EXCEPTION 'No edit access to this team''s imports' USING ERRCODE = '42501';
  END IF;
  SELECT c.version INTO current_version FROM tracker_team_catalogs c WHERE c.team_id = p_team FOR UPDATE;
  IF current_version IS NULL THEN
    IF p_version <> 0 THEN
      -- It was removed since: start again from nothing
      RETURN QUERY SELECT false, 0;
      RETURN;
    END IF;
    INSERT INTO tracker_team_catalogs (team_id, items, adjustments, version, updated_by, updated_at)
    VALUES (p_team, p_items, p_adjustments, 1, auth.uid(), now())
    ON CONFLICT (team_id) DO NOTHING;
    IF NOT FOUND THEN
      RETURN QUERY SELECT false, (SELECT c.version FROM tracker_team_catalogs c WHERE c.team_id = p_team);
      RETURN;
    END IF;
    RETURN QUERY SELECT true, 1;
    RETURN;
  END IF;
  IF current_version <> p_version THEN
    RETURN QUERY SELECT false, current_version;
    RETURN;
  END IF;
  UPDATE tracker_team_catalogs c
  SET items = p_items, adjustments = p_adjustments, version = current_version + 1, updated_by = auth.uid(), updated_at = now()
  WHERE c.team_id = p_team;
  RETURN QUERY SELECT true, current_version + 1;
END;
$$;

REVOKE ALL ON FUNCTION save_team_catalog(uuid, jsonb, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_team_catalog(uuid, jsonb, jsonb, integer) TO authenticated;

-- The team's trial starts with its first real imports, when it didn't bring one along
CREATE OR REPLACE FUNCTION tracker_team_start_trial()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF tracker_catalog_has_real_items(NEW.items) THEN
    UPDATE teams SET trial_started_at = now() WHERE id = NEW.team_id AND trial_started_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tracker_team_catalogs_start_trial ON tracker_team_catalogs;
CREATE TRIGGER tracker_team_catalogs_start_trial
  AFTER INSERT OR UPDATE OF items ON tracker_team_catalogs
  FOR EACH ROW EXECUTE FUNCTION tracker_team_start_trial();

-- ── Team rows on the data tables ──

ALTER TABLE tracker_entries ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES teams (id) ON DELETE CASCADE;
ALTER TABLE tracker_opportunities ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES teams (id) ON DELETE CASCADE;
ALTER TABLE tracker_opportunity_events ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES teams (id) ON DELETE CASCADE;
ALTER TABLE tracker_checks ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES teams (id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_tracker_entries_team ON tracker_entries (team_id, entry_date DESC) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tracker_opportunities_team ON tracker_opportunities (team_id, product_key) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tracker_opportunity_events_team ON tracker_opportunity_events (team_id, created_at) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tracker_checks_team ON tracker_checks (team_id) WHERE team_id IS NOT NULL;

-- Whose a row is: the team's, or the person's. Savings and checks are unique per owner, so the same
-- option or check can be in a team and in someone's own data.
ALTER TABLE tracker_opportunities ADD COLUMN IF NOT EXISTS scope_key text
  GENERATED ALWAYS AS (COALESCE('t:' || team_id::text, 'u:' || user_id::text)) STORED;
ALTER TABLE tracker_checks ADD COLUMN IF NOT EXISTS scope_key text
  GENERATED ALWAYS AS (COALESCE('t:' || team_id::text, 'u:' || user_id::text)) STORED;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tracker_opportunities_scope
  ON tracker_opportunities (scope_key, product_key, kind, option_ref);

-- Checks are written by the server alone, which treats a duplicate as already spent. Their key was
-- (user_id, kind, ref); now it's (scope_key, kind, ref), so a team's checks and a person's own don't
-- clash. Done once: the old key is found by its columns, whatever it's called, and a second run
-- leaves the new one alone. (The savings' old unique key stays until the cleanup file, as the code
-- live before this deploy upserts on it.)
DO $$
DECLARE
  pk text;
  pk_cols text[];
BEGIN
  SELECT c.conname, (
    SELECT array_agg(a.attname::text ORDER BY a.attname)
    FROM unnest(c.conkey) AS k(attnum)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
  )
  INTO pk, pk_cols
  FROM pg_constraint c
  WHERE c.conrelid = 'tracker_checks'::regclass AND c.contype = 'p';
  IF pk_cols = ARRAY['kind', 'ref', 'scope_key'] THEN
    RETURN;
  END IF;
  IF pk IS NOT NULL THEN
    EXECUTE format('ALTER TABLE tracker_checks DROP CONSTRAINT %I', pk);
  END IF;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_tracker_checks_scope ON tracker_checks (scope_key, kind, ref);
  ALTER TABLE tracker_checks ALTER COLUMN scope_key SET NOT NULL;
  ALTER TABLE tracker_checks ADD CONSTRAINT tracker_checks_pkey PRIMARY KEY USING INDEX idx_tracker_checks_scope;
END;
$$;

-- Looking up one person's own checks (the old key did this)
CREATE INDEX IF NOT EXISTS idx_tracker_checks_user ON tracker_checks (user_id);

-- A row stays in its workspace: the browser can't move a team's row into someone's own data, or
-- theirs into a team (the server does that, with the service role, when a team is set up)
CREATE OR REPLACE FUNCTION tracker_guard_row_team()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') AND NEW.team_id IS DISTINCT FROM OLD.team_id THEN
    RAISE EXCEPTION 'Rows move between workspaces through HTS Hero only' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tracker_entries_guard_team ON tracker_entries;
CREATE TRIGGER tracker_entries_guard_team BEFORE UPDATE ON tracker_entries
  FOR EACH ROW EXECUTE FUNCTION tracker_guard_row_team();
DROP TRIGGER IF EXISTS tracker_opportunities_guard_team ON tracker_opportunities;
CREATE TRIGGER tracker_opportunities_guard_team BEFORE UPDATE ON tracker_opportunities
  FOR EACH ROW EXECUTE FUNCTION tracker_guard_row_team();
DROP TRIGGER IF EXISTS tracker_opportunity_events_guard_team ON tracker_opportunity_events;
CREATE TRIGGER tracker_opportunity_events_guard_team BEFORE UPDATE ON tracker_opportunity_events
  FOR EACH ROW EXECUTE FUNCTION tracker_guard_row_team();

-- ── Row level security ──
-- Personal rows: exactly as before, now only those with no team. Team rows: anyone on the team
-- reads them; people with edit access write them, as themselves.

-- Entries
DROP POLICY IF EXISTS "Users read their own entries" ON tracker_entries;
CREATE POLICY "Users read their own entries" ON tracker_entries
  FOR SELECT USING (auth.uid() = user_id AND team_id IS NULL);

DROP POLICY IF EXISTS "Users create their own entries" ON tracker_entries;
CREATE POLICY "Users create their own entries" ON tracker_entries
  FOR INSERT WITH CHECK (auth.uid() = user_id AND team_id IS NULL);

DROP POLICY IF EXISTS "Users update their own entries" ON tracker_entries;
CREATE POLICY "Users update their own entries" ON tracker_entries
  FOR UPDATE USING (auth.uid() = user_id AND team_id IS NULL) WITH CHECK (auth.uid() = user_id AND team_id IS NULL);

DROP POLICY IF EXISTS "Users delete their own entries" ON tracker_entries;
CREATE POLICY "Users delete their own entries" ON tracker_entries
  FOR DELETE USING (auth.uid() = user_id AND team_id IS NULL);

DROP POLICY IF EXISTS "Team members read team entries" ON tracker_entries;
CREATE POLICY "Team members read team entries" ON tracker_entries
  FOR SELECT USING (team_id IS NOT NULL AND tracker_team_access(team_id) IS NOT NULL);

DROP POLICY IF EXISTS "Team editors create team entries" ON tracker_entries;
CREATE POLICY "Team editors create team entries" ON tracker_entries
  FOR INSERT WITH CHECK (team_id IS NOT NULL AND auth.uid() = user_id AND tracker_team_access(team_id) = 'edit');

DROP POLICY IF EXISTS "Team editors update team entries" ON tracker_entries;
CREATE POLICY "Team editors update team entries" ON tracker_entries
  FOR UPDATE USING (team_id IS NOT NULL AND tracker_team_access(team_id) = 'edit')
  WITH CHECK (team_id IS NOT NULL AND tracker_team_access(team_id) = 'edit');

DROP POLICY IF EXISTS "Team editors delete team entries" ON tracker_entries;
CREATE POLICY "Team editors delete team entries" ON tracker_entries
  FOR DELETE USING (team_id IS NOT NULL AND tracker_team_access(team_id) = 'edit');

-- Savings
DROP POLICY IF EXISTS "Users manage their own opportunities" ON tracker_opportunities;
CREATE POLICY "Users manage their own opportunities" ON tracker_opportunities
  FOR ALL USING (auth.uid() = user_id AND team_id IS NULL) WITH CHECK (auth.uid() = user_id AND team_id IS NULL);

DROP POLICY IF EXISTS "Team members read team opportunities" ON tracker_opportunities;
CREATE POLICY "Team members read team opportunities" ON tracker_opportunities
  FOR SELECT USING (team_id IS NOT NULL AND tracker_team_access(team_id) IS NOT NULL);

DROP POLICY IF EXISTS "Team editors create team opportunities" ON tracker_opportunities;
CREATE POLICY "Team editors create team opportunities" ON tracker_opportunities
  FOR INSERT WITH CHECK (team_id IS NOT NULL AND auth.uid() = user_id AND tracker_team_access(team_id) = 'edit');

DROP POLICY IF EXISTS "Team editors update team opportunities" ON tracker_opportunities;
CREATE POLICY "Team editors update team opportunities" ON tracker_opportunities
  FOR UPDATE USING (team_id IS NOT NULL AND tracker_team_access(team_id) = 'edit')
  WITH CHECK (team_id IS NOT NULL AND tracker_team_access(team_id) = 'edit');

-- Savings history
DROP POLICY IF EXISTS "Users read their own opportunity events" ON tracker_opportunity_events;
CREATE POLICY "Users read their own opportunity events" ON tracker_opportunity_events
  FOR SELECT USING (auth.uid() = user_id AND team_id IS NULL);

DROP POLICY IF EXISTS "Users log their own opportunity events" ON tracker_opportunity_events;
CREATE POLICY "Users log their own opportunity events" ON tracker_opportunity_events
  FOR INSERT WITH CHECK (auth.uid() = user_id AND team_id IS NULL);

DROP POLICY IF EXISTS "Team members read team opportunity events" ON tracker_opportunity_events;
CREATE POLICY "Team members read team opportunity events" ON tracker_opportunity_events
  FOR SELECT USING (team_id IS NOT NULL AND tracker_team_access(team_id) IS NOT NULL);

DROP POLICY IF EXISTS "Team editors log team opportunity events" ON tracker_opportunity_events;
CREATE POLICY "Team editors log team opportunity events" ON tracker_opportunity_events
  FOR INSERT WITH CHECK (team_id IS NOT NULL AND auth.uid() = user_id AND tracker_team_access(team_id) = 'edit');

-- Checks (written by the server)
DROP POLICY IF EXISTS "Users read their own checks" ON tracker_checks;
CREATE POLICY "Users read their own checks" ON tracker_checks
  FOR SELECT USING (auth.uid() = user_id AND team_id IS NULL);

DROP POLICY IF EXISTS "Team members read team checks" ON tracker_checks;
CREATE POLICY "Team members read team checks" ON tracker_checks
  FOR SELECT USING (team_id IS NOT NULL AND tracker_team_access(team_id) IS NOT NULL);

-- ── Teams from Classify ──
-- Teams made before this have no owner: their earliest admin is it (else their earliest member).
-- Their Duty Guard workspace isn't set up (duty_guard_at stays null) until an admin sets it up from
-- the Team tab, so nobody's imports move or vanish today.
UPDATE teams t
SET owner_id = (
  SELECT u.id FROM users u
  WHERE u.team_id = t.id
  ORDER BY COALESCE(u.role IN ('admin', 'superAdmin'), false) DESC, u.created_at ASC
  LIMIT 1
)
WHERE t.owner_id IS NULL;

COMMIT;
