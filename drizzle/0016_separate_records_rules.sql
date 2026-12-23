-- ============================================================================
-- Records combined by mistake, separated again (DECISIONS.md, item 101).
-- On December 23, 2026 two records of other incidents in other states (Urbana,
-- Illinois, and Dearborn Heights, Michigan) were combined into the Coachella,
-- California record: a record's page listed them as possible duplicates. This
-- migration:
--
--   1. record.combine_incidents() as in 0013, refusing two records in different
--      states: one incident happens in one place.
--   2. record.separate_incidents(keep, retire, note), the only way to undo a
--      combination: senior editors and admins only (in one-editor mode the only
--      editor is one, record.sole_editor()). The retired record must point at
--      the kept one. It is pointed at nothing again (combined_into cleared, as
--      only the schema owner may), stays unpublished, and an incident.separated
--      audit entry is written. The app then publishes it again through the
--      ordinary review and publishing rules, after the kept record's version
--      without it is published (src/server/admin/separate.ts).
-- ============================================================================

-- 1. Combining: one state ----------------------------------------------------------
CREATE OR REPLACE FUNCTION record.combine_incidents(p_keep text, p_retire text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := record.current_actor();
  actor_role record.user_role;
  keep_snap record.published_incidents%ROWTYPE;
  retire_snap record.published_incidents%ROWTYPE;
  missing integer;
BEGIN
  SELECT u.role INTO actor_role FROM record.users u WHERE u.id = actor AND u.active;
  IF actor_role IS NULL OR actor_role NOT IN ('senior_editor', 'admin') THEN
    RAISE EXCEPTION 'combine_requires_senior_editor';
  END IF;
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION 'combine_requires_note';
  END IF;
  IF p_keep IS NULL OR p_retire IS NULL OR p_keep = p_retire THEN
    RAISE EXCEPTION 'combine_requires_two_records';
  END IF;
  -- Both working copies locked, in one order, so two combinations of a pair cannot cross.
  PERFORM 1 FROM record.incidents i WHERE i.id IN (p_keep, p_retire) ORDER BY i.id FOR UPDATE;
  SELECT * INTO keep_snap FROM record.published_incidents WHERE id = p_keep;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'combine_requires_live_records: % is not published', p_keep;
  END IF;
  SELECT * INTO retire_snap FROM record.published_incidents WHERE id = p_retire;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'combine_requires_live_records: % is not published', p_retire;
  END IF;
  IF keep_snap.is_demo IS DISTINCT FROM retire_snap.is_demo THEN
    RAISE EXCEPTION 'combine_requires_two_records: a demonstration record and a real one';
  END IF;
  IF keep_snap.state_fips IS DISTINCT FROM retire_snap.state_fips THEN
    RAISE EXCEPTION 'combine_requires_one_state: % and % are in different states', p_keep, p_retire;
  END IF;
  -- Nothing is lost: every source of the retired record is cited by the kept record's live version.
  SELECT count(*) INTO missing
  FROM jsonb_array_elements(retire_snap.sources) r
  WHERE NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(keep_snap.sources) k
    WHERE record.source_key(k ->> 'url') = record.source_key(r ->> 'url')
  );
  IF missing > 0 THEN
    RAISE EXCEPTION 'combine_sources_missing: % of the % sources of % are not cited by the live version of %',
      missing, jsonb_array_length(retire_snap.sources), p_retire, p_keep;
  END IF;

  -- The retired record: unpublished, as record.unpublish_incident() does, and pointed at the kept one.
  DELETE FROM record.published_incidents WHERE id = p_retire;
  PERFORM set_config('record.publishing', p_retire, true);
  UPDATE record.incidents SET workflow_status = 'unpublished', combined_into = p_keep WHERE id = p_retire;
  PERFORM set_config('record.publishing', '', true);
  -- Records combined into it before now point at the kept record, so one step always reaches a live record.
  UPDATE record.incidents SET combined_into = p_keep WHERE combined_into = p_retire;
  INSERT INTO record.publications (incident_id, revision, action, public_note, actor_id)
  VALUES (p_retire, retire_snap.revision, 'unpublished', btrim(p_note), actor);
  INSERT INTO record.audit_log (actor_id, action, entity_type, entity_id, details)
  VALUES (actor, 'incident.combined', 'incident', p_retire, jsonb_build_object(
    'into', p_keep, 'kept_revision', keep_snap.revision, 'retired_revision', retire_snap.revision,
    'sources', jsonb_array_length(retire_snap.sources), 'note', btrim(p_note)));
END
$$;
--> statement-breakpoint

-- 2. Separating ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION record.separate_incidents(p_keep text, p_retire text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := record.current_actor();
  actor_role record.user_role;
  into_id text;
BEGIN
  SELECT u.role INTO actor_role FROM record.users u WHERE u.id = actor AND u.active;
  IF actor_role IS NULL OR actor_role NOT IN ('senior_editor', 'admin') THEN
    RAISE EXCEPTION 'separate_requires_senior_editor';
  END IF;
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION 'separate_requires_note';
  END IF;
  SELECT i.combined_into INTO into_id FROM record.incidents i WHERE i.id = p_retire FOR UPDATE;
  IF NOT FOUND OR into_id IS DISTINCT FROM p_keep THEN
    RAISE EXCEPTION 'separate_requires_combined: % is not combined into %', p_retire, p_keep;
  END IF;
  UPDATE record.incidents SET combined_into = NULL WHERE id = p_retire;
  INSERT INTO record.audit_log (actor_id, action, entity_type, entity_id, details)
  VALUES (actor, 'incident.separated', 'incident', p_retire, jsonb_build_object('from', p_keep, 'note', btrim(p_note)));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION record.separate_incidents(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION record.separate_incidents(text, text, text) TO record_app;
