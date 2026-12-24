-- ============================================================================
-- Research records published without review (DECISIONS.md, item 108). The
-- owner decided (2026-12-23) that a research lead whose record is
-- independently reported (V2) or confirmed by authorities (V3) is published
-- by itself, labelled as not yet reviewed by an editor, as the news scan's
-- leads are; a single-source (V1) research record waits for an editor's vote.
-- These rules decide what may be published that way.
--
--   1. Research's own account: the author and publisher of the records it
--      publishes. Like the news scan's, it cannot sign in, and nothing can
--      change or remove it.
--   2. record.autopublish_research_incident(): the only way it publishes, and
--      only its own first publication of a record it drafted from a research
--      lead and no person has edited: V2 with two or more independent news
--      outlets among the sources, or V3 with a police statement, a
--      prosecutor's release or a court record among them; only the kinds of
--      source research adds; every legal step dated on or after the incident;
--      naming no one (no people charged, no statements, no court cases).
--   3. record.enforce_publish_rules() accepts that snapshot as it does the
--      news scan's: an auto_published snapshot is published by the account
--      that drafted the record, one of these two, and no person edited it.
--   4. A review of such a record by the project's only editor is a review by
--      one editor (single_editor_review), as for the news scan's records: the
--      account that drafted it is not a second person.
--   5. The check on published_incidents (published_auto_news_levels, 0008,
--      renamed published_auto_levels) also allows an auto_published V3 snapshot
--      that cites a police statement, a prosecutor's release or a court record
--      (record.official_sources()).
--
-- Everything else is unchanged. An editor confirms such a record the usual
-- way (edit, submit, approval, publish), which replaces the snapshot with a
-- reviewed one; unpublish and exclude work as for any record.
-- ============================================================================

-- 1. Research's account -------------------------------------------------------
-- Mirrors RESEARCH_ACTOR_ID in src/db/schema.ts (tests/db/research-publish.test.ts keeps them in sync).
CREATE OR REPLACE FUNCTION record.research_actor() RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT '00000000-0000-4000-8000-000000000002'::uuid
$$;
--> statement-breakpoint
-- Inactive with no usable password hash, so it can never sign in; the lowest role, so the
-- ordinary review and publish functions refuse it too.
INSERT INTO record.users (id, email, display_name, role, password_hash, must_change_password, active)
VALUES (record.research_actor(), 'research@automation.invalid', 'Research (automated)', 'contributor', '!', false, false)
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION record.protect_research_account() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'research_account_is_fixed: research''s account cannot be changed or removed';
END
$$;
--> statement-breakpoint
CREATE TRIGGER users_protect_research BEFORE UPDATE OR DELETE ON record.users
  FOR EACH ROW WHEN (OLD.id = record.research_actor()) EXECUTE FUNCTION record.protect_research_account();
--> statement-breakpoint

-- 2. Publishing without review: research's own drafts of research leads only ----
-- The snapshot is built exactly as record.autopublish_incident() (0011) builds it; keep the two in step.
CREATE OR REPLACE FUNCTION record.autopublish_research_incident(p_incident_id text, p_note text, p_methodology_version text) RETURNS integer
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
  v_note text := coalesce(nullif(btrim(p_note), ''), 'Published automatically from research into published sources; not yet reviewed by an editor.');
BEGIN
  IF actor IS DISTINCT FROM record.research_actor() THEN
    RAISE EXCEPTION 'autopublish_requires_research: only research''s account publishes research records without review';
  END IF;
  IF p_methodology_version IS NULL OR btrim(p_methodology_version) = '' THEN
    RAISE EXCEPTION 'publish_requires_methodology_version';
  END IF;

  SELECT * INTO inc FROM record.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found';
  END IF;
  -- A draft research wrote from a research lead, that no person has edited, never public before.
  IF inc.created_by IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'autopublish_own_drafts_only';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM record.leads l WHERE l.id = inc.lead_id AND l.source = 'research') THEN
    RAISE EXCEPTION 'autopublish_research_leads_only';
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
  -- Independently reported (V2) or confirmed by authorities (V3), checked against the sources below;
  -- only the kinds of source research adds (not social media or a victim's own account); naming no one.
  IF inc.verification_level NOT IN ('V2', 'V3') THEN
    RAISE EXCEPTION 'autopublish_research_requires_corroboration: a single-source research record waits for an editor''s vote';
  END IF;
  IF EXISTS (SELECT 1 FROM record.sources s WHERE s.incident_id = inc.id
             AND s.source_type NOT IN ('news', 'police', 'prosecutor', 'court_record', 'government', 'advocacy_org', 'academic')) THEN
    RAISE EXCEPTION 'autopublish_research_sources_only';
  END IF;
  IF cardinality(inc.perpetrator_names) > 0
     OR EXISTS (SELECT 1 FROM record.statements m WHERE m.incident_id = inc.id)
     OR EXISTS (SELECT 1 FROM record.incident_cases ic WHERE ic.incident_id = inc.id) THEN
    RAISE EXCEPTION 'autopublish_names_not_allowed';
  END IF;
  -- Every legal step and official finding dated on or after the incident.
  IF EXISTS (SELECT 1 FROM record.legal_events e WHERE e.incident_id = inc.id AND e.date < inc.date_start) THEN
    RAISE EXCEPTION 'autopublish_event_before_incident';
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

  -- The level as the sources bear it out: V2 with two or more independent news outlets among them
  -- (record.independent_outlets(), 0008, as the news scan counts them); V3 with a police statement,
  -- a prosecutor's release or a court record.
  IF inc.verification_level = 'V2' AND record.independent_outlets(v_sources) < 2 THEN
    RAISE EXCEPTION 'autopublish_requires_independent_outlets: V2 needs two or more independent news outlets among the sources';
  END IF;
  IF inc.verification_level = 'V3' AND record.official_sources(v_sources) < 1 THEN
    RAISE EXCEPTION 'autopublish_requires_official_source: V3 needs a police statement, a prosecutor''s release or a court record among the sources';
  END IF;

  v_events := record.legal_events_json(inc.id);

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
          jsonb_build_object('revision', inc.revision, 'note', v_note, 'via', 'research',
                             'verification_level', inc.verification_level, 'independent_outlets', record.independent_outlets(v_sources)));
  RETURN inc.revision;
END
$$;
--> statement-breakpoint

-- 3. Publish rules: the news scan's exception, now also research's -------------
-- As in 0007_single_editor_rules.sql, except the auto_published branch.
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
    -- Published without review: written only by record.autopublish_incident() and record.autopublish_update()
    -- (the news scan) or record.autopublish_research_incident() (research), only by the account that drafted
    -- the record, which is one of those two, and no person edited this revision.
    IF TG_OP = 'INSERT' AND coalesce(current_setting('record.autopublishing', true), '') <> NEW.id THEN
      RAISE EXCEPTION 'autopublish_via_autopublish_incident_only';
    END IF;
    IF NEW.published_by IS NULL OR NEW.published_by IS DISTINCT FROM inc.created_by
       OR NEW.published_by NOT IN (record.news_scan_actor(), record.research_actor()) THEN
      RAISE EXCEPTION 'publish_requires_second_editor_approval: only the news scan and research publish without review, and only records they drafted';
    END IF;
    IF EXISTS (
      SELECT 1 FROM record.incident_edits e
      WHERE e.incident_id = NEW.id AND e.revision = NEW.revision AND e.actor_id IS DISTINCT FROM NEW.published_by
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

-- 4. Reviews: a research record reviewed by the only editor is reviewed by one --
-- As in 0007_single_editor_rules.sql, except that research's records count as the news scan's do.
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
  -- news scan or research wrote that no other person edited.
  NEW.single_editor_review := own_work OR (
    inc.created_by IN (record.news_scan_actor(), record.research_actor())
    AND NEW.reviewer_id IS NOT DISTINCT FROM record.sole_editor()
    AND NOT EXISTS (
      SELECT 1 FROM record.incident_edits e
      WHERE e.incident_id = inc.id AND e.revision = inc.revision
        AND e.actor_id <> NEW.reviewer_id AND e.actor_id <> record.news_scan_actor() AND e.actor_id <> record.research_actor()
    )
  );
  NEW.created_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- 5. The kinds of snapshot published without an editor -------------------------
-- How many of a snapshot's sources (its `sources` JSON) are official: a police
-- statement, a prosecutor's release or a court record. Used by the check below
-- and by record.autopublish_research_incident().
CREATE OR REPLACE FUNCTION record.official_sources(p_sources jsonb) RETURNS integer
LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF p_sources IS NULL OR jsonb_typeof(p_sources) <> 'array' THEN
    RETURN 0;
  END IF;
  RETURN (
    SELECT count(*)::integer
    FROM jsonb_array_elements(p_sources) e
    WHERE jsonb_typeof(e) = 'object' AND e ->> 'source_type' IN ('police', 'prosecutor', 'court_record')
  );
END
$$;
--> statement-breakpoint
ALTER TABLE "record"."published_incidents" DROP CONSTRAINT "published_auto_news_levels";--> statement-breakpoint
ALTER TABLE "record"."published_incidents" ADD CONSTRAINT "published_auto_levels" CHECK (NOT "record"."published_incidents"."auto_published" OR "record"."published_incidents"."verification_level" = 'V1' OR ("record"."published_incidents"."verification_level" = 'V2' AND record.independent_outlets("record"."published_incidents"."sources") >= 2) OR ("record"."published_incidents"."verification_level" = 'V3' AND record.official_sources("record"."published_incidents"."sources") >= 1));
--> statement-breakpoint

REVOKE ALL ON FUNCTION record.research_actor(), record.autopublish_research_incident(text, text, text), record.protect_research_account(), record.official_sources(jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION record.research_actor(), record.autopublish_research_incident(text, text, text), record.official_sources(jsonb) TO record_app;
