-- ============================================================================
-- One-editor mode (DECISIONS.md, item 86). While the project has a single
-- editor, that editor may review and publish their own work; it ends by itself
-- the moment a second account that can review exists. There is no setting.
--
--   1. record.sole_editor(): the only active account (the news scan's aside)
--      whose role may review (editor, senior editor, admin), provided that role
--      may also publish (senior editor, admin). NULL when there are two or
--      more such accounts, or when the only one cannot publish.
--   2. Reviews: the sole editor may review a record they wrote or a revision
--      they edited. The database marks single_editor_review (whatever the app
--      sends) on every review the sole editor gives with no second person
--      behind it: their own work, or a revision the news scan wrote that no
--      other person edited. Its audit log entry says so.
--   3. Publishing: a snapshot may rest on such a review only while its
--      reviewer is still the sole editor, and only when that editor publishes
--      it. The snapshot carries single_editor_review, copied from the review
--      and checked against it.
--   4. The public view gains single_editor_review (last column), so the record
--      page and the downloads can say which records one editor reviewed.
--
-- Everything else is unchanged. With two or more accounts that can review,
-- the author and anyone who edited a revision cannot approve it, and no one
-- can publish an approval the only editor gave alone while they were the only one.
-- The news scan's path (record.autopublish_incident()) is untouched.
-- ============================================================================

-- 1. Who the sole editor is --------------------------------------------------
CREATE OR REPLACE FUNCTION record.sole_editor() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
  SELECT CASE WHEN count(*) = 1 AND bool_and(u.role IN ('senior_editor', 'admin')) THEN (array_agg(u.id))[1] END
  FROM record.users u
  WHERE u.active
    AND u.role IN ('editor', 'senior_editor', 'admin')
    AND u.id IS DISTINCT FROM record.news_scan_actor()
$$;
--> statement-breakpoint

-- 2. Reviews -----------------------------------------------------------------
-- As in 0002_rules.sql, except that the sole editor may review their own work.
CREATE OR REPLACE FUNCTION record.reviews_before_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  inc record.incidents%ROWTYPE;
  reviewer_role record.user_role;
  blockers text[];
  own_work boolean;
BEGIN
  SELECT * INTO inc FROM record.incidents WHERE id = NEW.incident_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found';
  END IF;
  IF NEW.reviewer_id IS DISTINCT FROM record.current_actor() THEN
    RAISE EXCEPTION 'review_actor_mismatch';
  END IF;
  SELECT u.role INTO reviewer_role FROM record.users u WHERE u.id = NEW.reviewer_id AND u.active;
  IF reviewer_role IS NULL OR reviewer_role NOT IN ('editor', 'senior_editor', 'admin') THEN
    RAISE EXCEPTION 'review_requires_editor_role';
  END IF;
  IF inc.workflow_status <> 'in_review' THEN
    RAISE EXCEPTION 'review_requires_in_review_status';
  END IF;
  -- Two-person review: not the author, and not an editor of this revision,
  -- unless the reviewer is the only editor the project has.
  own_work := NEW.reviewer_id = inc.created_by OR EXISTS (
    SELECT 1 FROM record.incident_edits e
    WHERE e.incident_id = inc.id AND e.revision = inc.revision AND e.actor_id = NEW.reviewer_id
  );
  IF own_work AND NEW.reviewer_id IS DISTINCT FROM record.sole_editor() THEN
    IF NEW.reviewer_id = inc.created_by THEN
      RAISE EXCEPTION 'reviewer_is_author';
    END IF;
    RAISE EXCEPTION 'reviewer_edited_revision';
  END IF;
  IF NEW.decision = 'approved' THEN
    blockers := record.publish_blockers(inc.id);
    IF cardinality(blockers) > 0 THEN
      RAISE EXCEPTION 'approval_blocked: %', array_to_string(blockers, ', ');
    END IF;
  END IF;
  NEW.revision := inc.revision;
  -- Set here, never taken from the caller: no second person stands behind this
  -- review. Either the sole editor reviewed their own work, or a revision the
  -- news scan wrote that no other person edited.
  NEW.single_editor_review := own_work OR (
    inc.created_by = record.news_scan_actor()
    AND NEW.reviewer_id IS NOT DISTINCT FROM record.sole_editor()
    AND NOT EXISTS (
      SELECT 1 FROM record.incident_edits e
      WHERE e.incident_id = inc.id AND e.revision = inc.revision
        AND e.actor_id <> NEW.reviewer_id AND e.actor_id <> record.news_scan_actor()
    )
  );
  NEW.created_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION record.reviews_after_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
BEGIN
  PERFORM set_config('record.reviewing', NEW.incident_id, true);
  UPDATE record.incidents
  SET workflow_status = CASE WHEN NEW.decision = 'approved' THEN 'approved'::record.workflow_status
                             ELSE 'returned'::record.workflow_status END
  WHERE id = NEW.incident_id;
  PERFORM set_config('record.reviewing', '', true);
  INSERT INTO record.audit_log (actor_id, action, entity_type, entity_id, details)
  VALUES (NEW.reviewer_id, 'incident.review.' || NEW.decision, 'incident', NEW.incident_id,
          jsonb_build_object('review_id', NEW.id, 'revision', NEW.revision)
          || CASE WHEN NEW.single_editor_review
               THEN jsonb_build_object('single_editor_review', true,
                      'note', 'One-editor mode: the only editor reviewed this alone, with no second person behind the review.')
               ELSE '{}'::jsonb END);
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- 3. Publishing --------------------------------------------------------------
-- As in 0005_news_autopublish_rules.sql, plus single_editor_review.
CREATE OR REPLACE FUNCTION record.enforce_publish_rules() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  inc record.incidents%ROWTYPE;
  rev record.reviews%ROWTYPE;
  own_work boolean;
  skip_cols text[] := ARRAY['sources', 'updated_at', 'search_document', 'geom'];
BEGIN
  SELECT * INTO inc FROM record.incidents WHERE id = NEW.id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found';
  END IF;
  IF NEW.auto_published THEN
    -- Published by the news scan without review: written only by record.autopublish_incident(),
    -- only by the scan's account, only for a record it drafted, and no person edited this revision.
    -- Unchanged from 0005_news_autopublish_rules.sql.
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
    -- Everything people publish.
    SELECT * INTO rev FROM record.reviews WHERE id = NEW.approved_review_id;
    IF NOT FOUND OR rev.incident_id <> NEW.id OR rev.decision <> 'approved' OR rev.revision <> NEW.revision THEN
      RAISE EXCEPTION 'publish_requires_second_editor_approval';
    END IF;
    -- The snapshot says whether one editor reviewed it, exactly as its review does.
    IF NEW.single_editor_review IS DISTINCT FROM rev.single_editor_review THEN
      RAISE EXCEPTION 'publish_requires_second_editor_approval: single_editor_review must match the approving review';
    END IF;
    own_work := rev.reviewer_id = inc.created_by OR EXISTS (
      SELECT 1 FROM record.incident_edits e
      WHERE e.incident_id = NEW.id AND e.revision = rev.revision AND e.actor_id = rev.reviewer_id
    );
    -- The two-person rule, as before, except for a review the database marked
    -- single_editor_review. That one holds only while its reviewer is still the
    -- only editor, and only when they publish it; a later write to the same
    -- snapshot (an archived link) keeps it.
    IF (own_work AND NOT rev.single_editor_review)
       OR (rev.single_editor_review AND TG_OP = 'INSERT'
           AND NOT (rev.reviewer_id IS NOT DISTINCT FROM record.sole_editor() AND NEW.published_by IS NOT DISTINCT FROM rev.reviewer_id)) THEN
      IF rev.reviewer_id = inc.created_by THEN
        RAISE EXCEPTION 'publish_requires_second_editor_approval: reviewer is the author';
      ELSIF own_work THEN
        RAISE EXCEPTION 'publish_requires_second_editor_approval: reviewer edited this revision';
      END IF;
      RAISE EXCEPTION 'publish_requires_second_editor_approval: approved by one editor alone while they were the only editor';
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
-- As in 0002_rules.sql, plus single_editor_review: the snapshot takes it from
-- its approving review, and the publication's audit entry says so.
CREATE OR REPLACE FUNCTION record.publish_incident(p_incident_id text, p_note text, p_methodology_version text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := record.current_actor();
  actor_role record.user_role;
  inc record.incidents%ROWTYPE;
  rev record.reviews%ROWTYPE;
  blockers text[];
  prev record.published_incidents%ROWTYPE;
  is_live boolean;
  last_published_revision integer;
  st record.us_states%ROWTYPE;
  v_sources jsonb;
  v_source_count integer;
  v_source_types record.source_type[];
  v_events jsonb;
  v_statements jsonb;
  v_cases jsonb;
  v_case_ids text[];
  v_case_names text;
  v_changed text[];
  v_action record.publication_action;
  v_note text;
BEGIN
  SELECT u.role INTO actor_role FROM record.users u WHERE u.id = actor AND u.active;
  IF actor_role IS NULL OR actor_role NOT IN ('senior_editor', 'admin') THEN
    RAISE EXCEPTION 'publish_requires_senior_editor';
  END IF;
  IF p_methodology_version IS NULL OR btrim(p_methodology_version) = '' THEN
    RAISE EXCEPTION 'publish_requires_methodology_version';
  END IF;

  SELECT * INTO inc FROM record.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found';
  END IF;
  IF inc.workflow_status <> 'approved' THEN
    RAISE EXCEPTION 'publish_requires_second_editor_approval';
  END IF;
  SELECT * INTO rev FROM record.reviews r
  WHERE r.incident_id = inc.id AND r.revision = inc.revision AND r.decision = 'approved'
  ORDER BY r.created_at DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'publish_requires_second_editor_approval';
  END IF;
  -- An approval the only editor gave alone holds only while they are still the
  -- only editor, and only for them (the publish trigger checks this again).
  IF rev.single_editor_review
     AND (rev.reviewer_id IS DISTINCT FROM record.sole_editor() OR actor IS DISTINCT FROM rev.reviewer_id) THEN
    RAISE EXCEPTION 'publish_requires_second_editor_approval: approved by one editor alone while they were the only editor; a second editor must approve it now';
  END IF;
  blockers := record.publish_blockers(inc.id);
  IF cardinality(blockers) > 0 THEN
    RAISE EXCEPTION 'publish_blocked: %', array_to_string(blockers, ', ');
  END IF;

  SELECT * INTO st FROM record.us_states WHERE fips = inc.state_fips;
  SELECT * INTO prev FROM record.published_incidents WHERE id = inc.id;
  is_live := FOUND;
  SELECT max(p.revision) INTO last_published_revision FROM record.publications p
  WHERE p.incident_id = inc.id AND p.action IN ('published', 'updated');

  IF last_published_revision IS NULL THEN
    v_action := 'published';
    v_note := 'Published.';
    v_changed := '{}';
  ELSE
    IF p_note IS NULL OR btrim(p_note) = '' THEN
      RAISE EXCEPTION 'publish_requires_public_note';
    END IF;
    v_action := CASE WHEN is_live THEN 'updated'::record.publication_action ELSE 'published'::record.publication_action END;
    v_note := btrim(p_note);
    SELECT coalesce(array_agg(DISTINCT c.field ORDER BY c.field), '{}') INTO v_changed
    FROM record.change_log c
    WHERE c.incident_id = inc.id AND c.revision > last_published_revision AND c.revision <= inc.revision
      AND c.field NOT IN ('record', 'workflow_status', 'editor_notes', 'exclusion_reason', 'next_review_due',
                          'published_at', 'first_published_at', 'submitted_at', 'lead_id');
  END IF;

  -- Sources are numbered in editor order; summary markers [n] refer to these.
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

  WITH s AS (
    SELECT src.id, row_number() OVER (ORDER BY src.position, src.created_at, src.id) AS n
    FROM record.sources src WHERE src.incident_id = inc.id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'speaker', m.speaker, 'speaker_role', m.speaker_role, 'organization', m.organization,
      'statement_type', m.statement_type, 'date', m.date, 'quote', m.quote,
      'paraphrase', m.paraphrase, 'source_n', s.n) ORDER BY m.date NULLS LAST, m.created_at, m.id), '[]'::jsonb)
  INTO v_statements
  FROM record.statements m LEFT JOIN s ON s.id = m.source_id
  WHERE m.incident_id = inc.id;

  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'court', c.court, 'jurisdiction', c.jurisdiction,
      'docket_number', c.docket_number, 'case_type', c.case_type, 'parties', to_jsonb(c.parties),
      'stage', c.stage, 'next_date', c.next_date, 'courtlistener_url', c.courtlistener_url) ORDER BY c.id), '[]'::jsonb),
    coalesce(array_agg(c.id ORDER BY c.id), '{}'),
    coalesce(string_agg(c.name, ' '), '')
  INTO v_cases, v_case_ids, v_case_names
  FROM record.incident_cases ic JOIN record.cases c ON c.id = ic.case_id
  WHERE ic.incident_id = inc.id;

  DELETE FROM record.published_incidents WHERE id = inc.id;
  INSERT INTO record.published_incidents (
    id, revision, slug, title, summary, date_start, date_end, date_precision, state_fips, county_fips, city,
    lat, lng, map_lat, map_lng, location_precision, incident_types, target_type, target_attributes, severity,
    deaths, injuries, property_damage, perpetrator_type, perpetrator_count, perpetrator_names, bias_indicators,
    hate_crime_charged, agencies_involved, related_incident_ids, tags, state_code, verification_level,
    legal_status, case_ids, source_types, source_count, sources, legal_events, statements, cases,
    methodology_version, is_demo, created_at, published_at, updated_at, approved_review_id, published_by,
    single_editor_review, search_text
  ) VALUES (
    inc.id, inc.revision, inc.slug, inc.title, inc.summary, inc.date_start, inc.date_end, inc.date_precision,
    inc.state_fips, inc.county_fips, inc.city, inc.lat, inc.lng, inc.map_lat, inc.map_lng, inc.location_precision,
    inc.incident_types, inc.target_type, inc.target_attributes, inc.severity, inc.deaths, inc.injuries,
    inc.property_damage, inc.perpetrator_type, inc.perpetrator_count, inc.perpetrator_names, inc.bias_indicators,
    inc.hate_crime_charged, inc.agencies_involved, inc.related_incident_ids, inc.tags, st.code,
    inc.verification_level, inc.legal_status, v_case_ids, v_source_types, v_source_count, v_sources, v_events,
    v_statements, v_cases, p_methodology_version, inc.is_demo, inc.created_at,
    coalesce(inc.first_published_at, now()), now(), rev.id, actor,
    rev.single_editor_review,
    concat_ws(' ', inc.title, regexp_replace(inc.summary, '\[[0-9]+\]', '', 'g'), inc.city, st.name, v_case_names)
  );

  PERFORM set_config('record.publishing', inc.id, true);
  UPDATE record.incidents SET
    workflow_status = 'published',
    published_at = now(),
    first_published_at = coalesce(first_published_at, now()),
    next_review_due = CASE WHEN record.is_final_status(inc.legal_status) THEN NULL ELSE current_date + 30 END
  WHERE id = inc.id;
  PERFORM set_config('record.publishing', '', true);

  INSERT INTO record.publications (incident_id, revision, action, public_note, changed_fields, actor_id, review_id)
  VALUES (inc.id, inc.revision, v_action, v_note, v_changed, actor, rev.id);
  INSERT INTO record.audit_log (actor_id, action, entity_type, entity_id, details)
  VALUES (actor, 'incident.' || v_action, 'incident', inc.id,
          jsonb_build_object('revision', inc.revision, 'review_id', rev.id, 'note', v_note)
          || CASE WHEN rev.single_editor_review
               THEN jsonb_build_object('single_editor_review', true,
                      'single_editor_note', 'One-editor mode: reviewed and published by one editor alone.')
               ELSE '{}'::jsonb END);
  RETURN inc.revision;
END
$$;
--> statement-breakpoint

-- 4. The public view: the same columns as before, then single_editor_review ------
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
  p.auto_published,
  p.single_editor_review
FROM record.published_incidents p
WHERE p.verification_level IN ('V1', 'V2', 'V3')
  AND (NOT p.is_demo OR coalesce(current_setting('record.allow_demo', true), '') = 'on');
--> statement-breakpoint

-- Privileges: a new function is executable by every role by default; only the app may call this one.
REVOKE ALL ON FUNCTION record.sole_editor() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION record.sole_editor() TO record_app;
