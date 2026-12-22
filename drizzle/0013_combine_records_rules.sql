-- ============================================================================
-- Combining two records of one incident (DECISIONS.md, item 99).
-- 0012 (generated) added record.incidents.combined_into, its checks (never the
-- record itself; set only on an unpublished record) and index, and
-- record.duplicate_dismissals. This migration:
--
--   1. record.incident_content() leaves combined_into out: setting it is
--      bookkeeping, not a new revision of the record. A trigger refuses any
--      other way to set or clear it: only record.combine_incidents(), which
--      runs as the schema owner, may (the app's own role never can, whatever
--      settings it sets).
--   2. record.source_key(): a source's address compared loosely enough that
--      http or https, "www.", a #fragment or a trailing slash do not make two
--      sources of one. Mirrors sourceKey() in src/server/admin/combine-proposal.ts
--      (tests/db/combine-records.test.ts keeps them in sync).
--   3. record.combine_incidents(keep, retire, note), the only way to combine:
--      senior editors and admins only (in one-editor mode the only editor is
--      one, record.sole_editor()). Both records must be live and different, and
--      the kept record's live version must already cite every source of the
--      retired record's live version, so nothing is lost. The retired record is
--      then unpublished as record.unpublish_incident() does, pointed at the kept
--      one (combined_into), with its public note, and an incident.combined
--      audit entry. Records combined into it before now point at the kept one.
--   4. record.dismiss_duplicate(a, b, note): "Not the same incident", so a pair
--      is not proposed again; senior editors and admins only, audited.
--   5. record_public.combined_records (the retired id, the kept id and the date,
--      nothing else) for the redirect and the notice, and record_public.incidents
--      as in 0011 with one new last column, combined_ids (the ids combined into
--      each record), for the site and the downloads.
--   6. Privileges and row-level security, as for every internal table.
--
-- Nothing here replaces record.publish_incident(), autopublish_incident() or
-- autopublish_update() (0011): the kept record's combined revision is
-- published by publish_incident() like any other revision.
-- ============================================================================

-- 1. Content ------------------------------------------------------------------
-- As in 0002_rules.sql, with combined_into left out.
CREATE OR REPLACE FUNCTION record.incident_content(r record.incidents) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT to_jsonb(r) - ARRAY[
    'revision', 'revision_txid', 'workflow_status', 'exclusion_reason', 'updated_at',
    'submitted_at', 'published_at', 'first_published_at', 'next_review_due',
    'editor_notes', 'map_lat', 'map_lng', 'geom', 'lead_id', 'created_at', 'created_by',
    'combined_into'
  ]
$$;
--> statement-breakpoint
-- Not SECURITY DEFINER, so current_user is whoever wrote the row: the app's
-- role for a direct write, the owner inside record.combine_incidents().
CREATE OR REPLACE FUNCTION record.incidents_combined_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = record, pg_catalog, pg_temp AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.combined_into IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.combined_into IS DISTINCT FROM OLD.combined_into) THEN
    IF NOT pg_has_role(current_user, (SELECT c.relowner FROM pg_class c WHERE c.oid = 'record.incidents'::regclass), 'MEMBER') THEN
      RAISE EXCEPTION 'combine_via_combine_incidents_only';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER incidents_combined_guard BEFORE INSERT OR UPDATE OF combined_into ON record.incidents
  FOR EACH ROW EXECUTE FUNCTION record.incidents_combined_guard();
--> statement-breakpoint

-- 2. One source, one key --------------------------------------------------------
-- The host in lower case without "www.", "amp." or "m.", the path without a
-- trailing slash, the query as it is; no scheme and no fragment.
CREATE OR REPLACE FUNCTION record.source_key(p_url text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN s ~ '^[A-Za-z][A-Za-z0-9+.-]*://' THEN
      regexp_replace(lower(substring(s FROM '^[A-Za-z][A-Za-z0-9+.-]*://([^/?]*)')), '^(www|amp|m)\.', '')
      || regexp_replace(coalesce(substring(s FROM '^[A-Za-z][A-Za-z0-9+.-]*://[^/?]*([^?]*)'), ''), '/+$', '')
      || coalesce(substring(s FROM '(\?.*)$'), '')
    ELSE s
  END
  FROM (SELECT regexp_replace(btrim(coalesce(p_url, '')), '#.*$', '') AS s) x
$$;
--> statement-breakpoint

-- 3. Combining ----------------------------------------------------------------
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

-- 4. Not the same incident -------------------------------------------------------
CREATE OR REPLACE FUNCTION record.dismiss_duplicate(p_a text, p_b text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := record.current_actor();
  actor_role record.user_role;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  SELECT u.role INTO actor_role FROM record.users u WHERE u.id = actor AND u.active;
  IF actor_role IS NULL OR actor_role NOT IN ('senior_editor', 'admin') THEN
    RAISE EXCEPTION 'combine_requires_senior_editor';
  END IF;
  IF p_a IS NULL OR p_b IS NULL OR p_a = p_b THEN
    RAISE EXCEPTION 'combine_requires_two_records';
  END IF;
  INSERT INTO record.duplicate_dismissals (incident_a, incident_b, note, dismissed_by)
  VALUES (least(p_a, p_b), greatest(p_a, p_b), v_note, actor)
  ON CONFLICT (incident_a, incident_b) DO NOTHING;
  IF FOUND THEN
    INSERT INTO record.audit_log (actor_id, action, entity_type, entity_id, details)
    VALUES (actor, 'incident.duplicate_dismissed', 'incident', least(p_a, p_b),
            jsonb_build_object('other', greatest(p_a, p_b), 'note', v_note));
  END IF;
END
$$;
--> statement-breakpoint

-- 5. Public views -------------------------------------------------------------------
-- A retired id, the live record it redirects to, and the date it was combined.
CREATE OR REPLACE VIEW record_public.combined_records WITH (security_barrier = true) AS
SELECT i.id, i.combined_into, c.combined_at
FROM record.incidents i
JOIN record.published_incidents k ON k.id = i.combined_into
JOIN LATERAL (
  SELECT max(pub.created_at) AS combined_at
  FROM record.publications pub
  WHERE pub.incident_id = i.id AND pub.action = 'unpublished'
) c ON c.combined_at IS NOT NULL
WHERE k.verification_level IN ('V1', 'V2', 'V3')
  AND (NOT i.is_demo OR coalesce(current_setting('record.allow_demo', true), '') = 'on');
--> statement-breakpoint
-- As in 0011_agency_finding_rules.sql, plus combined_ids as the last column.
CREATE OR REPLACE VIEW record_public.incidents WITH (security_barrier = true) AS
SELECT
  p.id, p.slug, p.title, p.summary, p.date_start, p.date_end,
  p.date_precision::text AS date_precision,
  p.state_fips, p.state_code, p.county_fips, p.city, p.lat, p.lng, p.map_lat, p.map_lng,
  p.location_precision::text AS location_precision,
  p.incident_types::text[] AS incident_types,
  p.target_type::text AS target_type,
  p.target_attributes::text[] AS target_attributes,
  p.severity, p.deaths, p.injuries,
  p.property_damage::text AS property_damage,
  p.perpetrator_type::text AS perpetrator_type,
  p.perpetrator_count, p.perpetrator_names,
  p.bias_indicators::text[] AS bias_indicators,
  p.verification_level::text AS verification_level,
  p.legal_status::text AS legal_status,
  p.hate_crime_charged::text AS hate_crime_charged,
  -- The investigating agencies: those the record lists, then each other agency a legal event names, once.
  ARRAY(
    SELECT d.a FROM (
      SELECT DISTINCT ON (lower(s.a)) s.a, s.o FROM (
        SELECT btrim(regexp_replace(l.a, '\s+', ' ', 'g')) AS a, l.i AS o
        FROM unnest(p.agencies_involved) WITH ORDINALITY AS l(a, i)
        UNION ALL
        SELECT btrim(regexp_replace(x.e ->> 'agency', '\s+', ' ', 'g')), 1000000 + x.i
        FROM jsonb_array_elements(p.legal_events) WITH ORDINALITY AS x(e, i)
      ) s
      WHERE coalesce(s.a, '') <> ''
      ORDER BY lower(s.a), s.o
    ) d
    ORDER BY d.o
  ) AS agencies_involved,
  p.case_ids, p.related_incident_ids, p.tags,
  p.source_types::text[] AS source_types,
  p.source_count, p.sources,
  -- Every event with the same keys: one published before events had an agency has none.
  coalesce((
    SELECT jsonb_agg(jsonb_build_object('agency', NULL::text) || x.e ORDER BY x.i)
    FROM jsonb_array_elements(p.legal_events) WITH ORDINALITY AS x(e, i)
  ), '[]'::jsonb) AS legal_events,
  p.statements, p.cases,
  coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'date', to_char(pub.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'action', pub.action,
      'note', pub.public_note,
      'changed_fields', to_jsonb(pub.changed_fields),
      'revision', pub.revision) ORDER BY pub.id)
    FROM record.publications pub
    WHERE pub.incident_id = p.id
  ), '[]'::jsonb) AS change_log,
  p.methodology_version, p.is_demo, p.created_at, p.published_at, p.updated_at,
  p.search_text, p.search_document,
  p.auto_published,
  p.single_editor_review,
  -- The official bias finding: that of the latest event stating one (as record.latest_finding()), and
  -- its date. A record with none whose bias indicators say an official body stated the incident was
  -- bias-motivated, or that records a hate-crime charge (as one published before findings were dated
  -- may), shows a hate-crime finding without a date.
  coalesce((
    SELECT CASE x.e ->> 'event_type'
             WHEN 'finding_hate_crime' THEN 'hate_crime'
             WHEN 'hate_crime_charge_filed' THEN 'hate_crime'
             WHEN 'finding_not_hate_crime' THEN 'not_hate_crime'
             WHEN 'finding_under_review' THEN 'under_review'
           END
    FROM jsonb_array_elements(p.legal_events) WITH ORDINALITY AS x(e, i)
    WHERE x.e ->> 'event_type' IN ('finding_hate_crime', 'hate_crime_charge_filed', 'finding_not_hate_crime', 'finding_under_review')
    ORDER BY x.e ->> 'date' DESC,
      CASE x.e ->> 'event_type' WHEN 'finding_under_review' THEN 1 WHEN 'finding_hate_crime' THEN 2 WHEN 'finding_not_hate_crime' THEN 3 WHEN 'hate_crime_charge_filed' THEN 4 END DESC,
      x.i DESC
    LIMIT 1
  ), CASE WHEN 'official_finding' = ANY (p.bias_indicators::text[]) OR p.hate_crime_charged::text = 'yes' THEN 'hate_crime' ELSE 'no_statement' END) AS official_finding,
  (
    SELECT (x.e ->> 'date')::date
    FROM jsonb_array_elements(p.legal_events) WITH ORDINALITY AS x(e, i)
    WHERE x.e ->> 'event_type' IN ('finding_hate_crime', 'hate_crime_charge_filed', 'finding_not_hate_crime', 'finding_under_review')
    ORDER BY x.e ->> 'date' DESC,
      CASE x.e ->> 'event_type' WHEN 'finding_under_review' THEN 1 WHEN 'finding_hate_crime' THEN 2 WHEN 'finding_not_hate_crime' THEN 3 WHEN 'hate_crime_charge_filed' THEN 4 END DESC,
      x.i DESC
    LIMIT 1
  ) AS official_finding_date,
  -- The records combined into this one (DECISIONS.md, item 99).
  ARRAY(SELECT c.id FROM record.incidents c WHERE c.combined_into = p.id ORDER BY c.id) AS combined_ids
FROM record.published_incidents p
WHERE p.verification_level IN ('V1', 'V2', 'V3')
  AND (NOT p.is_demo OR coalesce(current_setting('record.allow_demo', true), '') = 'on');
--> statement-breakpoint

-- 6. Privileges -------------------------------------------------------------------
REVOKE ALL ON record.duplicate_dismissals FROM PUBLIC;--> statement-breakpoint
-- Read by the app; written only through record.dismiss_duplicate().
GRANT SELECT ON record.duplicate_dismissals TO record_app;--> statement-breakpoint
ALTER TABLE record.duplicate_dismissals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY record_app_access ON record.duplicate_dismissals TO record_app USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON FUNCTION record.source_key(text), record.combine_incidents(text, text, text), record.dismiss_duplicate(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION record.source_key(text), record.combine_incidents(text, text, text), record.dismiss_duplicate(text, text, text) TO record_app;
--> statement-breakpoint
GRANT SELECT ON record_public.combined_records TO record_app, record_public;
