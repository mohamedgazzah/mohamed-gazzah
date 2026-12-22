-- ============================================================================
-- Publishing from news reports (DECISIONS.md, item 84). Off unless the app
-- sets NEWS_AUTOPUBLISH=on; these rules decide what it may do even then.
--
--   1. The news scan's own account: the author and publisher of the records it
--      publishes. It cannot sign in, and nothing can change or remove it.
--   2. record.autopublish_incident(): the only way to publish without a second
--      editor's approval, and only for the news scan's own first publication
--      of a record it drafted and no person has edited. The snapshot is marked
--      auto_published, is always V1, and has no approved review.
--   3. record.enforce_publish_rules() accepts that one kind of snapshot and
--      nothing else; every rule for records people publish is unchanged.
--   4. The public view gains auto_published (last column), so the label and
--      the downloads can say which records no editor has reviewed yet.
--
-- An editor confirms such a record the usual way: edit, submit, approval by a
-- second editor, publish. That replaces the snapshot with a reviewed one
-- (auto_published false). Unpublish and exclude work as for any record.
-- ============================================================================

-- 1. The news scan's account ------------------------------------------------
-- Mirrors NEWS_SCAN_ACTOR_ID in src/db/schema.ts (tests/db/news-autopublish.test.ts keeps them in sync).
CREATE OR REPLACE FUNCTION record.news_scan_actor() RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT '00000000-0000-4000-8000-000000000001'::uuid
$$;
--> statement-breakpoint
-- Inactive with no usable password hash, so it can never sign in; the lowest role, so the
-- ordinary review and publish functions refuse it too.
INSERT INTO record.users (id, email, display_name, role, password_hash, must_change_password, active)
VALUES (record.news_scan_actor(), 'news-scan@automation.invalid', 'News scan (automated)', 'contributor', '!', false, false)
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION record.protect_news_scan_account() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'news_scan_account_is_fixed: the news scan''s account cannot be changed or removed';
END
$$;
--> statement-breakpoint
CREATE TRIGGER users_protect_news_scan BEFORE UPDATE OR DELETE ON record.users
  FOR EACH ROW WHEN (OLD.id = record.news_scan_actor()) EXECUTE FUNCTION record.protect_news_scan_account();
--> statement-breakpoint

-- 3. Publish rules, with the one exception ------------------------------------
CREATE OR REPLACE FUNCTION record.enforce_publish_rules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  inc record.incidents%ROWTYPE;
  rev record.reviews%ROWTYPE;
  skip_cols text[] := ARRAY['sources', 'updated_at', 'search_document', 'geom'];
BEGIN
  SELECT * INTO inc FROM record.incidents WHERE id = NEW.id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found';
  END IF;
  IF NEW.auto_published THEN
    -- Published by the news scan without review: written only by record.autopublish_incident(),
    -- only by the scan's account, only for a record it drafted, and no person edited this revision.
    IF TG_OP = 'INSERT' AND coalesce(current_setting('record.autopublishing', true), '') <> NEW.id THEN
      RAISE EXCEPTION 'autopublish_via_autopublish_incident_only';
    END IF;
    IF NEW.published_by IS DISTINCT FROM record.news_scan_actor() OR inc.created_by IS DISTINCT FROM record.news_scan_actor() THEN
      RAISE EXCEPTION 'publish_requires_second_editor_approval: only the news scan publishes without review, and only records it drafted';
    END IF;
    IF EXISTS (
      SELECT 1 FROM record.incident_edits e
      WHERE e.incident_id = NEW.id AND e.revision = NEW.revision AND e.actor_id IS DISTINCT FROM record.news_scan_actor()
    ) THEN
      RAISE EXCEPTION 'publish_requires_second_editor_approval: a person edited this revision';
    END IF;
  ELSE
    -- Everything people publish: unchanged from 0002_rules.sql.
    SELECT * INTO rev FROM record.reviews WHERE id = NEW.approved_review_id;
    IF NOT FOUND OR rev.incident_id <> NEW.id OR rev.decision <> 'approved' OR rev.revision <> NEW.revision THEN
      RAISE EXCEPTION 'publish_requires_second_editor_approval';
    END IF;
    IF rev.reviewer_id = inc.created_by THEN
      RAISE EXCEPTION 'publish_requires_second_editor_approval: reviewer is the author';
    END IF;
    IF EXISTS (
      SELECT 1 FROM record.incident_edits e
      WHERE e.incident_id = NEW.id AND e.revision = rev.revision AND e.actor_id = rev.reviewer_id
    ) THEN
      RAISE EXCEPTION 'publish_requires_second_editor_approval: reviewer edited this revision';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM record.users u WHERE u.id = NEW.published_by AND u.role IN ('senior_editor', 'admin')) THEN
      RAISE EXCEPTION 'publish_requires_senior_editor';
    END IF;
  END IF;
  IF NEW.verification_level IS NULL OR NEW.verification_level = 'V0' THEN
    RAISE EXCEPTION 'publish_requires_verification_level';
  END IF;
  IF NEW.legal_status IS NULL THEN
    RAISE EXCEPTION 'publish_requires_legal_status';
  END IF;
  IF NEW.source_count < 1 OR jsonb_array_length(NEW.sources) < 1 THEN
    RAISE EXCEPTION 'publish_requires_source';
  END IF;
  IF cardinality(NEW.perpetrator_names) > 0 AND NOT record.is_charged_or_later(NEW.legal_status) THEN
    RAISE EXCEPTION 'names_require_charge';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.revision <> inc.revision THEN
    RAISE EXCEPTION 'publish_revision_mismatch';
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - skip_cols) IS DISTINCT FROM (to_jsonb(OLD) - skip_cols) THEN
    RAISE EXCEPTION 'published_snapshot_is_immutable: republish through publish_incident()';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- 2. Publishing without review: the news scan's own drafts only ----------------
-- The snapshot is built exactly as record.publish_incident() builds it; keep the two in step.
CREATE OR REPLACE FUNCTION record.autopublish_incident(p_incident_id text, p_note text, p_methodology_version text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := record.current_actor();
  inc record.incidents%ROWTYPE;
  blockers text[];
  st record.us_states%ROWTYPE;
  v_sources jsonb;
  v_source_count integer;
  v_source_types record.source_type[];
  v_events jsonb;
  v_statements jsonb;
  v_cases jsonb;
  v_case_ids text[];
  v_case_names text;
  v_note text := coalesce(nullif(btrim(p_note), ''), 'Published automatically from a news report; not yet reviewed by an editor.');
BEGIN
  IF actor IS DISTINCT FROM record.news_scan_actor() THEN
    RAISE EXCEPTION 'autopublish_requires_news_scan: only the news scan''s account publishes without review';
  END IF;
  IF p_methodology_version IS NULL OR btrim(p_methodology_version) = '' THEN
    RAISE EXCEPTION 'publish_requires_methodology_version';
  END IF;

  SELECT * INTO inc FROM record.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found';
  END IF;
  -- A draft the news scan wrote, that no person has edited, never public before.
  IF inc.created_by IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'autopublish_own_drafts_only';
  END IF;
  IF inc.workflow_status <> 'draft' THEN
    RAISE EXCEPTION 'autopublish_requires_draft';
  END IF;
  IF EXISTS (SELECT 1 FROM record.incident_edits e WHERE e.incident_id = inc.id AND e.actor_id IS DISTINCT FROM actor) THEN
    RAISE EXCEPTION 'autopublish_record_edited_by_a_person';
  END IF;
  IF EXISTS (SELECT 1 FROM record.publications p WHERE p.incident_id = inc.id) THEN
    RAISE EXCEPTION 'autopublish_first_publication_only';
  END IF;
  -- One kind of record only: a single-source report from news articles, naming no one.
  IF inc.verification_level <> 'V1' THEN
    RAISE EXCEPTION 'autopublish_requires_single_source';
  END IF;
  IF EXISTS (SELECT 1 FROM record.sources s WHERE s.incident_id = inc.id AND s.source_type <> 'news') THEN
    RAISE EXCEPTION 'autopublish_news_sources_only';
  END IF;
  IF cardinality(inc.perpetrator_names) > 0
     OR EXISTS (SELECT 1 FROM record.statements m WHERE m.incident_id = inc.id)
     OR EXISTS (SELECT 1 FROM record.incident_cases ic WHERE ic.incident_id = inc.id) THEN
    RAISE EXCEPTION 'autopublish_names_not_allowed';
  END IF;
  blockers := record.publish_blockers(inc.id);
  IF cardinality(blockers) > 0 THEN
    RAISE EXCEPTION 'publish_blocked: %', array_to_string(blockers, ', ');
  END IF;

  SELECT * INTO st FROM record.us_states WHERE fips = inc.state_fips;

  WITH s AS (
    SELECT src.*, row_number() OVER (ORDER BY src.position, src.created_at, src.id) AS n
    FROM record.sources src WHERE src.incident_id = inc.id
  )
  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'n', s.n, 'outlet', s.outlet, 'title', s.title, 'author', s.author, 'url', s.url,
      'archived_url', s.archived_url, 'published_date', s.published_date, 'accessed_date', s.accessed_date,
      'source_type', s.source_type, 'claim_attribution', s.claim_attribution) ORDER BY s.n), '[]'::jsonb),
    count(*),
    coalesce(array_agg(DISTINCT s.source_type), '{}')
  INTO v_sources, v_source_count, v_source_types
  FROM s;

  WITH s AS (
    SELECT src.id, row_number() OVER (ORDER BY src.position, src.created_at, src.id) AS n
    FROM record.sources src WHERE src.incident_id = inc.id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'date', e.date, 'event_type', e.event_type, 'description', e.description,
      'case_id', e.case_id, 'source_n', s.n) ORDER BY e.date, e.created_at, e.id), '[]'::jsonb)
  INTO v_events
  FROM record.legal_events e LEFT JOIN s ON s.id = e.source_id
  WHERE e.incident_id = inc.id;

  -- No statements and no cases (checked above), so these are empty; kept in the same form as publish_incident().
  v_statements := '[]'::jsonb;
  v_cases := '[]'::jsonb;
  v_case_ids := '{}';
  v_case_names := '';

  PERFORM set_config('record.autopublishing', inc.id, true);
  INSERT INTO record.published_incidents (
    id, revision, slug, title, summary, date_start, date_end, date_precision, state_fips, county_fips, city,
    lat, lng, map_lat, map_lng, location_precision, incident_types, target_type, target_attributes, severity,
    deaths, injuries, property_damage, perpetrator_type, perpetrator_count, perpetrator_names, bias_indicators,
    hate_crime_charged, agencies_involved, related_incident_ids, tags, state_code, verification_level,
    legal_status, case_ids, source_types, source_count, sources, legal_events, statements, cases,
    methodology_version, is_demo, created_at, published_at, updated_at, approved_review_id, published_by,
    auto_published, search_text
  ) VALUES (
    inc.id, inc.revision, inc.slug, inc.title, inc.summary, inc.date_start, inc.date_end, inc.date_precision,
    inc.state_fips, inc.county_fips, inc.city, inc.lat, inc.lng, inc.map_lat, inc.map_lng, inc.location_precision,
    inc.incident_types, inc.target_type, inc.target_attributes, inc.severity, inc.deaths, inc.injuries,
    inc.property_damage, inc.perpetrator_type, inc.perpetrator_count, inc.perpetrator_names, inc.bias_indicators,
    inc.hate_crime_charged, inc.agencies_involved, inc.related_incident_ids, inc.tags, st.code,
    inc.verification_level, inc.legal_status, v_case_ids, v_source_types, v_source_count, v_sources, v_events,
    v_statements, v_cases, p_methodology_version, inc.is_demo, inc.created_at,
    coalesce(inc.first_published_at, now()), now(), NULL, actor,
    true, concat_ws(' ', inc.title, regexp_replace(inc.summary, '\[[0-9]+\]', '', 'g'), inc.city, st.name, v_case_names)
  );
  PERFORM set_config('record.autopublishing', '', true);

  PERFORM set_config('record.publishing', inc.id, true);
  UPDATE record.incidents SET
    workflow_status = 'published',
    published_at = now(),
    first_published_at = coalesce(first_published_at, now()),
    next_review_due = CASE WHEN record.is_final_status(inc.legal_status) THEN NULL ELSE current_date + 30 END
  WHERE id = inc.id;
  PERFORM set_config('record.publishing', '', true);

  INSERT INTO record.publications (incident_id, revision, action, public_note, changed_fields, actor_id, review_id)
  VALUES (inc.id, inc.revision, 'published', v_note, '{}', actor, NULL);
  INSERT INTO record.audit_log (actor_id, action, entity_type, entity_id, details)
  VALUES (actor, 'incident.auto_published', 'incident', inc.id,
          jsonb_build_object('revision', inc.revision, 'note', v_note, 'via', 'news_scan'));
  RETURN inc.revision;
END
$$;
--> statement-breakpoint

-- 4. The public view: the same columns as before, then auto_published ---------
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
  p.agencies_involved, p.case_ids, p.related_incident_ids, p.tags,
  p.source_types::text[] AS source_types,
  p.source_count, p.sources, p.legal_events, p.statements, p.cases,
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
  p.auto_published
FROM record.published_incidents p
WHERE p.verification_level IN ('V1', 'V2', 'V3')
  AND (NOT p.is_demo OR coalesce(current_setting('record.allow_demo', true), '') = 'on');
--> statement-breakpoint

-- Privileges: new functions are not executable by default roles; the app may call these two.
REVOKE ALL ON FUNCTION record.news_scan_actor(), record.autopublish_incident(text, text, text), record.protect_news_scan_account() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION record.news_scan_actor(), record.autopublish_incident(text, text, text) TO record_app;
