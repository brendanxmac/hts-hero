-- ============================================================
-- Duty Guard teams: preflight (read only)
--
-- Paste into the production SQL editor BEFORE running migrations/duty_guard_teams.sql. It changes
-- nothing and reads no one's data: only the database's structure and the planner's row estimates.
-- Every row should say ok = true. Anything false: don't run the migration, share the result.
-- ============================================================

WITH known_policies(name) AS (
  VALUES
    ('Users read their own entries'), ('Users create their own entries'), ('Users update their own entries'), ('Users delete their own entries'),
    ('Team members read team entries'), ('Team editors create team entries'), ('Team editors update team entries'), ('Team editors delete team entries'),
    ('Users manage their own opportunities'), ('Team members read team opportunities'), ('Team editors create team opportunities'), ('Team editors update team opportunities'),
    ('Users read their own opportunity events'), ('Users log their own opportunity events'), ('Team members read team opportunity events'), ('Team editors log team opportunity events'),
    ('Users read their own checks'), ('Team members read team checks'),
    ('Team members read their team''s catalog')
),
unknown_policies AS (
  SELECT string_agg(format('%s: "%s"', tablename, policyname), ', ') AS list
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('tracker_entries', 'tracker_opportunities', 'tracker_opportunity_events', 'tracker_checks', 'tracker_team_catalogs')
    AND policyname NOT IN (SELECT name FROM known_policies)
),
checks_pk AS (
  SELECT (
    SELECT array_agg(a.attname::text ORDER BY a.attname)
    FROM unnest(c.conkey) AS k(attnum)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
  ) AS cols
  FROM pg_constraint c
  WHERE c.conrelid = 'public.tracker_checks'::regclass AND c.contype = 'p'
),
opp_keys AS (
  SELECT count(*) AS n
  FROM pg_constraint c
  WHERE c.conrelid = 'public.tracker_opportunities'::regclass
    AND c.contype = 'u'
    AND (
      SELECT array_agg(a.attname::text ORDER BY a.attname)
      FROM unnest(c.conkey) AS k(attnum)
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
    ) = ARRAY['kind', 'option_ref', 'product_key', 'user_id']
),
col AS (
  SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'
),
profile_policies AS (
  SELECT string_agg(format('%s %s "%s"', tablename, cmd, policyname), ', ' ORDER BY tablename, cmd) AS list,
         count(*) FILTER (WHERE tablename = 'users' AND cmd IN ('INSERT', 'DELETE', 'ALL')) AS user_writes
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename IN ('users', 'teams')
),
-- Counts only: people on a Classify team with no sign-in account (the owner backfill needs one)
team_people AS (
  SELECT count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM auth.users a WHERE a.id = u.id)) AS no_account
  FROM users u
  WHERE u.team_id IS NOT NULL
),
sizes AS (
  SELECT string_agg(format('%s ~%s rows', relname, greatest(reltuples, 0)::bigint), ', ' ORDER BY relname) AS list
  FROM pg_class
  WHERE relnamespace = 'public'::regnamespace
    AND relname IN ('tracker_entries', 'tracker_opportunities', 'tracker_opportunity_events', 'tracker_checks', 'users', 'teams')
)
SELECT * FROM (VALUES
  (1, 'Not run yet (teams.owner_id missing)',
      NOT EXISTS (SELECT 1 FROM col WHERE table_name = 'teams' AND column_name = 'owner_id'),
      'false only means it already ran: it is safe to run again'),
  (2, 'Helper tracker_catalog_has_real_items exists',
      to_regprocedure('public.tracker_catalog_has_real_items(jsonb)') IS NOT NULL, NULL),
  (3, 'No unknown policies on the Duty Guard tables',
      (SELECT list FROM unknown_policies) IS NULL, (SELECT list FROM unknown_policies)),
  (4, 'tracker_checks key is (user_id, kind, ref), or the new (scope_key, kind, ref)',
      coalesce((SELECT cols FROM checks_pk) IN (ARRAY['kind', 'ref', 'user_id'], ARRAY['kind', 'ref', 'scope_key']), true), (SELECT array_to_string(cols, ', ') FROM checks_pk)),
  (5, 'tracker_opportunities has its (user_id, product_key, kind, option_ref) key',
      (SELECT n FROM opp_keys) = 1, (SELECT n FROM opp_keys)::text || ' found'),
  (6, 'users has team_id and role; teams exists',
      EXISTS (SELECT 1 FROM col WHERE table_name = 'users' AND column_name = 'team_id')
        AND EXISTS (SELECT 1 FROM col WHERE table_name = 'users' AND column_name = 'role')
        AND to_regclass('public.teams') IS NOT NULL, NULL),
  (7, 'No team_id on the Duty Guard tables yet (or already migrated)',
      NOT EXISTS (SELECT 1 FROM col WHERE table_name IN ('tracker_entries', 'tracker_opportunities', 'tracker_checks') AND column_name = 'team_id')
        OR EXISTS (SELECT 1 FROM col WHERE table_name = 'teams' AND column_name = 'owner_id'), NULL),
  (8, 'Everyone on a team has a sign-in account',
      (SELECT no_account FROM team_people) = 0, (SELECT no_account FROM team_people)::text || ' without one'),
  (9, 'The browser can''t add or delete users rows (the team guard covers updates)',
      (SELECT user_writes FROM profile_policies) = 0, (SELECT list FROM profile_policies)),
  (10, 'Table sizes (for how long it locks)', true, (SELECT list FROM sizes))
) AS t(step, "check", ok, detail)
ORDER BY step;
