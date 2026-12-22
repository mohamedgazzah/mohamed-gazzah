-- ============================================================================
-- Investigating agency and official bias finding (DECISIONS.md, item 97).
-- Both optional, both read from the record's dated, sourced legal events, the
-- way the legal status is backed by them; every record stays valid as it is.
-- 0010 (generated) added three legal event types for official findings and
-- an optional agency on every legal event. This migration:
--
--   1. record.legal_events_json(): a record's legal events as its snapshot
--      holds them, now with each event's agency. The three functions that
--      write a snapshot (publish_incident, autopublish_incident and
--      autopublish_update) build them with it, so they cannot drift apart.
--   2. record.latest_finding(): the finding a list of events records (that
--      of the latest event stating one: an official-finding event, or a
--      hate-crime charge, which says it was a hate crime; else no_statement).
--      Latest by date; on one date, the one the record's timeline shows last,
--      as it orders events of a date by type (the order of the legal event
--      types: under review, hate crime, not a hate crime, then a hate-crime
--      charge), then as listed. And record.finding_event_description(),
--      the standard words of each official-finding event. Mirror
--      src/lib/official-finding.ts and LEGAL_EVENT_META
--      (tests/db/agency-finding.test.ts keeps them in step).
--   3. record.publish_incident() and record.autopublish_incident(): unchanged
--      but for the agency on each event.
--   4. record.autopublish_update(): the news scan may now also append official
--      findings to a record it published and no person has touched, and
--      nothing else new: each finding dated between the incident and today,
--      citing a news report added in the same update, with no case and the
--      standard words (the agency is the only text the scan writes); every published
--      event stays as it was. The bias indicators may change only by adding
--      "official finding" when the finding is now a hate crime, and after a
--      finding is added the indicator must agree with it, so the scan cannot
--      reverse an official finding of bias by itself. Everything else is as in
--      0009.
--   5. The public view: agencies_involved holds the record's listed agencies,
--      then each other agency a legal event names, once; every legal event
--      carries the key `agency` (empty on events published before it existed);
--      and two new last columns, official_finding and official_finding_date,
--      derived from the events with the same rule as record.latest_finding()
--      (written out here, as the public role may not call internal functions).
--      A record with no event stating a finding whose bias indicators say an
--      official body stated bias, or that records a hate-crime charge (one
--      published before findings were dated), shows a hate-crime finding
--      without a date, so the fields never disagree.
--
-- Statements in this migration compare event types as text, never as enum
-- literals: 0010 added the values in the same transaction, and Postgres
-- refuses to use a new enum value before it is committed.
-- ============================================================================

-- 1. A record's legal events, as a snapshot holds them -------------------------
-- Sources are numbered in editor order, as for the snapshot's sources; events in date order.
CREATE OR REPLACE FUNCTION record.legal_events_json(p_incident_id text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = record, pg_catalog, pg_temp AS $$
  WITH s AS (
    SELECT src.id, row_number() OVER (ORDER BY src.position, src.created_at, src.id) AS n
    FROM record.sources src WHERE src.incident_id = p_incident_id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'date', e.date, 'event_type', e.event_type, 'description', e.description,
      'case_id', e.case_id, 'source_n', s.n, 'agency', e.agency) ORDER BY e.date, e.created_at, e.id), '[]'::jsonb)
  FROM record.legal_events e LEFT JOIN s ON s.id = e.source_id
  WHERE e.incident_id = p_incident_id
$$;
--> statement-breakpoint

-- 2. The finding a timeline records -------------------------------------------
-- An event states a finding when it is an official finding, or a hate-crime charge (prosecutors who
-- charge a hate crime say it was one). Mirrors FINDING_OF_EVENT in src/db/enums.ts; events of one
-- date are taken in the order of LEGAL_EVENT_TYPES there, as the record's timeline shows them.
CREATE OR REPLACE FUNCTION record.latest_finding(p_events jsonb) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce((
    SELECT CASE x.e ->> 'event_type'
             WHEN 'finding_hate_crime' THEN 'hate_crime'
             WHEN 'hate_crime_charge_filed' THEN 'hate_crime'
             WHEN 'finding_not_hate_crime' THEN 'not_hate_crime'
             WHEN 'finding_under_review' THEN 'under_review'
           END
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_events) = 'array' THEN p_events ELSE '[]'::jsonb END) WITH ORDINALITY AS x(e, i)
    WHERE x.e ->> 'event_type' IN ('finding_hate_crime', 'hate_crime_charge_filed', 'finding_not_hate_crime', 'finding_under_review')
    ORDER BY x.e ->> 'date' DESC,
      CASE x.e ->> 'event_type' WHEN 'finding_under_review' THEN 1 WHEN 'finding_hate_crime' THEN 2 WHEN 'finding_not_hate_crime' THEN 3 WHEN 'hate_crime_charge_filed' THEN 4 END DESC,
      x.i DESC
    LIMIT 1
  ), 'no_statement')
$$;
--> statement-breakpoint
-- Mirrors LEGAL_EVENT_META in src/db/enums.ts: the only words the news scan may publish on an official finding.
CREATE OR REPLACE FUNCTION record.finding_event_description(p_event_type text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_event_type
    WHEN 'finding_hate_crime' THEN 'Authorities said it was a hate crime or bias-motivated.'
    WHEN 'finding_not_hate_crime' THEN 'Authorities said it was not a hate crime.'
    WHEN 'finding_under_review' THEN 'Authorities said they were reviewing whether it was a hate crime.'
  END
$$;
--> statement-breakpoint

-- 3. Publishing: as in 0007_single_editor_rules.sql, with each event's agency --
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

  v_events := record.legal_events_json(inc.id);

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

-- As in 0005_news_autopublish_rules.sql, with each event's agency.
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
          jsonb_build_object('revision', inc.revision, 'note', v_note, 'via', 'news_scan'));
  RETURN inc.revision;
END
$$;
--> statement-breakpoint

-- 4. Updates from news reports: further sources, and now official findings -----
-- As in 0009_news_coverage_rules.sql, except where it says otherwise.
CREATE OR REPLACE FUNCTION record.autopublish_update(p_incident_id text, p_note text, p_methodology_version text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  actor uuid := record.current_actor();
  inc record.incidents%ROWTYPE;
  snap record.published_incidents%ROWTYPE;
  blockers text[];
  st record.us_states%ROWTYPE;
  v_sources jsonb;
  v_source_count integer;
  v_source_types record.source_type[];
  v_events jsonb;
  v_published_events jsonb;
  v_added jsonb;
  v_events_changed boolean;
  v_finding text;
  v_changed text[];
  last_published_revision integer;
  v_note text := btrim(coalesce(p_note, ''));
  -- Fields an update from news reports may not change: everything but sources, markers, the level,
  -- and (below) official findings with the one bias indicator that follows from them.
  fixed text[] := ARRAY[
    'title', 'slug', 'date_start', 'date_end', 'date_precision', 'state_fips', 'county_fips', 'city', 'lat', 'lng',
    'location_precision', 'incident_types', 'target_type', 'target_attributes', 'severity', 'deaths', 'injuries',
    'property_damage', 'perpetrator_type', 'perpetrator_count', 'perpetrator_names',
    'hate_crime_charged', 'agencies_involved', 'related_incident_ids', 'tags', 'legal_status', 'is_demo'
  ];
BEGIN
  IF actor IS DISTINCT FROM record.news_scan_actor() THEN
    RAISE EXCEPTION 'autopublish_requires_news_scan: only the news scan''s account publishes without review';
  END IF;
  IF p_methodology_version IS NULL OR btrim(p_methodology_version) = '' THEN
    RAISE EXCEPTION 'publish_requires_methodology_version';
  END IF;
  IF v_note = '' THEN
    RAISE EXCEPTION 'publish_requires_public_note';
  END IF;

  SELECT * INTO inc FROM record.incidents WHERE id = p_incident_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found';
  END IF;
  IF inc.created_by IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'autopublish_own_drafts_only';
  END IF;

  -- Live as the news scan published it, and never touched by a person.
  SELECT * INTO snap FROM record.published_incidents WHERE id = inc.id FOR UPDATE;
  IF NOT FOUND OR NOT snap.auto_published THEN
    RAISE EXCEPTION 'autopublish_update_requires_live_auto_record';
  END IF;
  IF EXISTS (SELECT 1 FROM record.incident_edits e WHERE e.incident_id = inc.id AND e.actor_id IS DISTINCT FROM actor) THEN
    RAISE EXCEPTION 'autopublish_record_edited_by_a_person';
  END IF;
  IF EXISTS (SELECT 1 FROM record.reviews r WHERE r.incident_id = inc.id) THEN
    RAISE EXCEPTION 'autopublish_record_reviewed';
  END IF;
  IF EXISTS (SELECT 1 FROM record.publications p WHERE p.incident_id = inc.id AND p.actor_id IS DISTINCT FROM actor) THEN
    RAISE EXCEPTION 'autopublish_record_published_by_a_person';
  END IF;
  IF inc.workflow_status <> 'draft' OR inc.revision <= snap.revision THEN
    RAISE EXCEPTION 'autopublish_update_nothing_to_publish';
  END IF;

  -- Only sources, their markers, the verification level and official findings may have changed.
  IF EXISTS (SELECT 1 FROM unnest(fixed) k WHERE (to_jsonb(inc) -> k) IS DISTINCT FROM (to_jsonb(snap) -> k))
     OR regexp_replace(inc.summary, '\[[0-9]+\]', '', 'g') IS DISTINCT FROM regexp_replace(snap.summary, '\[[0-9]+\]', '', 'g') THEN
    RAISE EXCEPTION 'autopublish_update_sources_only: only new sources, their markers and the verification level may change';
  END IF;
  IF EXISTS (SELECT 1 FROM record.sources s WHERE s.incident_id = inc.id AND s.source_type NOT IN ('news', 'advocacy_org', 'social_media')) THEN
    RAISE EXCEPTION 'autopublish_update_source_type: only news reports, advocacy releases and social-media posts';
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

  -- The snapshot is built exactly as record.autopublish_incident() builds it.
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

  v_events := record.legal_events_json(inc.id);

  -- The sources already published are unchanged and keep their numbers; new ones come after them.
  IF v_source_count < jsonb_array_length(snap.sources) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(snap.sources) WITH ORDINALITY AS o(elem, i)
    WHERE ((v_sources -> (o.i::integer - 1)) - 'archived_url') IS DISTINCT FROM (o.elem - 'archived_url')
  ) THEN
    RAISE EXCEPTION 'autopublish_update_sources_only: published sources and legal events must stay as they are';
  END IF;

  -- New in 0011. Every published legal event is still there as it was (one published before
  -- events had an agency has none), and the events added since are counted out.
  SELECT coalesce(jsonb_agg(jsonb_build_object('agency', NULL::text) || x.e ORDER BY x.i), '[]'::jsonb)
  INTO v_published_events
  FROM jsonb_array_elements(snap.legal_events) WITH ORDINALITY AS x(e, i);
  WITH was AS (SELECT x.e, count(*) AS n FROM jsonb_array_elements(v_published_events) AS x(e) GROUP BY x.e),
       now_ AS (SELECT x.e, count(*) AS n FROM jsonb_array_elements(v_events) AS x(e) GROUP BY x.e)
  SELECT
    EXISTS (SELECT 1 FROM was LEFT JOIN now_ ON now_.e = was.e WHERE coalesce(now_.n, 0) < was.n),
    (SELECT coalesce(jsonb_agg(now_.e), '[]'::jsonb)
       FROM now_ LEFT JOIN was ON was.e = now_.e
       CROSS JOIN LATERAL generate_series(1, now_.n - coalesce(was.n, 0)) AS g)
  INTO v_events_changed, v_added;
  IF v_events_changed THEN
    RAISE EXCEPTION 'autopublish_update_sources_only: published sources and legal events must stay as they are';
  END IF;
  -- An added event is an official finding, dated between the incident and today, citing a news report
  -- added in this same update, in no court case, with the standard words: the agency is the only text
  -- the scan writes.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_added) AS x(e)
    WHERE NOT coalesce(
      x.e ->> 'event_type' IN ('finding_hate_crime', 'finding_not_hate_crime', 'finding_under_review')
      AND (x.e ->> 'date')::date BETWEEN inc.date_start AND current_date
      AND (x.e ->> 'source_n')::integer > jsonb_array_length(snap.sources)
      AND (v_sources -> ((x.e ->> 'source_n')::integer - 1) ->> 'source_type') = 'news'
      AND (x.e ->> 'case_id') IS NULL
      AND (x.e ->> 'description') = record.finding_event_description(x.e ->> 'event_type'),
      false)
  ) THEN
    RAISE EXCEPTION 'autopublish_update_events: only official findings may be added, each dated, citing a news report added with it, with the standard words';
  END IF;

  -- The bias indicators stay as published, except that "official finding" is added when the record's
  -- finding is now a hate crime; once a finding is added the indicator must agree with it, so a
  -- finding that reverses an official finding of bias waits for an editor.
  v_finding := record.latest_finding(v_events);
  IF (SELECT array_agg(b ORDER BY b) FROM unnest(inc.bias_indicators) b) IS DISTINCT FROM (SELECT array_agg(b ORDER BY b) FROM unnest(snap.bias_indicators) b)
     AND NOT (
       jsonb_array_length(v_added) > 0 AND v_finding = 'hate_crime' AND NOT ('official_finding' = ANY (snap.bias_indicators))
       AND (SELECT array_agg(b ORDER BY b) FROM unnest(inc.bias_indicators) b)
           = (SELECT array_agg(b ORDER BY b) FROM unnest(array_append(snap.bias_indicators, 'official_finding'::record.bias_indicator)) b)
     ) THEN
    RAISE EXCEPTION 'autopublish_update_sources_only: the bias indicators may change only by adding the official finding of a hate crime';
  END IF;
  IF jsonb_array_length(v_added) > 0 AND ('official_finding' = ANY (inc.bias_indicators)) IS DISTINCT FROM (v_finding = 'hate_crime') THEN
    RAISE EXCEPTION 'autopublish_update_finding: the "official finding" bias indicator must agree with the record''s official finding';
  END IF;

  IF inc.verification_level NOT IN ('V1', 'V2') THEN
    RAISE EXCEPTION 'autopublish_update_level: a record from news reports is V1, or V2 once independently reported';
  END IF;
  IF inc.verification_level = 'V2' AND record.independent_outlets(v_sources) < 2 THEN
    RAISE EXCEPTION 'autopublish_requires_independent_outlets: V2 needs two or more independent news outlets among the sources';
  END IF;

  SELECT max(p.revision) INTO last_published_revision FROM record.publications p
  WHERE p.incident_id = inc.id AND p.action IN ('published', 'updated');
  SELECT coalesce(array_agg(DISTINCT c.field ORDER BY c.field), '{}') INTO v_changed
  FROM record.change_log c
  WHERE c.incident_id = inc.id AND c.revision > last_published_revision AND c.revision <= inc.revision
    AND c.field NOT IN ('record', 'workflow_status', 'editor_notes', 'exclusion_reason', 'next_review_due',
                        'published_at', 'first_published_at', 'submitted_at', 'lead_id');

  PERFORM set_config('record.autopublishing', inc.id, true);
  DELETE FROM record.published_incidents WHERE id = inc.id;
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
    inc.verification_level, inc.legal_status, '{}', v_source_types, v_source_count, v_sources, v_events,
    '[]'::jsonb, '[]'::jsonb, p_methodology_version, inc.is_demo, inc.created_at,
    coalesce(inc.first_published_at, now()), now(), NULL, actor,
    true, concat_ws(' ', inc.title, regexp_replace(inc.summary, '\[[0-9]+\]', '', 'g'), inc.city, st.name, '')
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
  VALUES (inc.id, inc.revision, 'updated', v_note, v_changed, actor, NULL);
  INSERT INTO record.audit_log (actor_id, action, entity_type, entity_id, details)
  VALUES (actor, 'incident.auto_updated', 'incident', inc.id,
          jsonb_build_object('revision', inc.revision, 'note', v_note, 'via', 'news_scan', 'changed_fields', to_jsonb(v_changed),
                             'verification_level', inc.verification_level, 'independent_outlets', record.independent_outlets(v_sources),
                             'official_finding', v_finding, 'findings_added', jsonb_array_length(v_added)));
  RETURN inc.revision;
END
$$;
--> statement-breakpoint

-- 5. The public view: the same columns as before, two of them now derived, then the finding --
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
  ) AS official_finding_date
FROM record.published_incidents p
WHERE p.verification_level IN ('V1', 'V2', 'V3')
  AND (NOT p.is_demo OR coalesce(current_setting('record.allow_demo', true), '') = 'on');
--> statement-breakpoint

-- Privileges: new functions are executable by every role by default. The app may call the two
-- pure ones (tests compare them with the app's own rules); the snapshot builder stays internal.
REVOKE ALL ON FUNCTION record.legal_events_json(text), record.latest_finding(jsonb), record.finding_event_description(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION record.latest_finding(jsonb), record.finding_event_description(text) TO record_app;
