-- ============================================================================
-- Research publishes single-source records too (DECISIONS.md, item 124). The
-- owner decided (2026-12-27), before the site went public, that a research
-- lead whose record is a single-source report (V1) is published by itself as
-- well, labelled on the record as a single-source report and as not yet
-- reviewed by an editor, as the news scan's V1 records are. Every other rule
-- of record.autopublish_research_incident() (0019) is unchanged; the check on
-- published_incidents (published_auto_levels) already allows an
-- auto_published V1 snapshot.
-- ============================================================================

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
  -- A single-source report (V1), independently reported (V2) or confirmed by authorities (V3), the last
  -- two checked against the sources below; only the kinds of source research adds (not social media or a
  -- victim's own account); naming no one.
  IF inc.verification_level NOT IN ('V1', 'V2', 'V3') THEN
    RAISE EXCEPTION 'autopublish_research_requires_level';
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
