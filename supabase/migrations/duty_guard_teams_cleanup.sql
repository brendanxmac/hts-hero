-- ============================================================
-- Duty Guard teams, part 2: run AFTER the teams code is deployed
--
-- The savings' old unique key (one per person, product and option) was kept by
-- duty_guard_teams.sql because the code live before the deploy upserts on it. Savings are now
-- unique per owner (idx_tracker_opportunities_scope: the team's, or the person's), so the old key
-- would wrongly stop someone tracking, in their team, an option they'd tracked on their own.
--
-- Apply by pasting into the SQL editor. Safe to run again.
-- ============================================================

-- Found by its columns, whatever it's called
DO $$
DECLARE
  key text;
BEGIN
  IF to_regclass('idx_tracker_opportunities_scope') IS NULL THEN
    RAISE EXCEPTION 'Run duty_guard_teams.sql first: the new savings key is missing';
  END IF;
  FOR key IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'tracker_opportunities'::regclass
      AND c.contype = 'u'
      AND (
        SELECT array_agg(a.attname::text ORDER BY a.attname)
        FROM unnest(c.conkey) AS k(attnum)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
      ) = ARRAY['kind', 'option_ref', 'product_key', 'user_id']
  LOOP
    EXECUTE format('ALTER TABLE tracker_opportunities DROP CONSTRAINT %I', key);
  END LOOP;
END;
$$;
