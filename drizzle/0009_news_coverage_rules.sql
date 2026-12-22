-- ============================================================================
-- Adding further news reports to a record the news scan published
-- (DECISIONS.md, item 90). One new function, for the news scan's own records
-- only; nothing changes for records people publish.
--
--   record.autopublish_update() republishes such a record after the scan has
--   added sources to it, without a review, and only when:
--     - the caller is the news scan's account, the record is one it drafted,
--       its live version is the one the scan published (auto_published), and
--       no person has ever edited, reviewed or published it;
--     - the only changes since that version are new sources appended after the
--       existing ones (which stay as they are), source markers in the summary
--       (its words unchanged) and the verification level: the title, date,
--       place, types, target, severity, legal status and events, and every
--       other field are as published;
--     - every source is a news report, an advocacy organization's release or a
--       social-media post; there are still no names, statements or cases; the
--       usual publish preconditions hold;
--     - the level is V1, or V2 with two or more independent news outlets among
--       the sources (record.independent_outlets(), 0008), which the check on
--       published_incidents enforces again.
--   The snapshot stays auto_published, so the record keeps its label "From
--   news reports; not yet reviewed by an editor." The public change log gets an
--   "updated" entry with the scan's note, and the audit log records it.
--
-- Records the scan published that a person has touched in any way, and records
-- people published, are never changed by the scan: it leaves a lead for the
-- editors instead (src/server/jobs/news/coverage.ts).
-- ============================================================================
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
  v_changed text[];
  last_published_revision integer;
  v_note text := btrim(coalesce(p_note, ''));
  -- Fields an update from news reports may not change: everything but sources, markers and the level.
  fixed text[] := ARRAY[
    'title', 'slug', 'date_start', 'date_end', 'date_precision', 'state_fips', 'county_fips', 'city', 'lat', 'lng',
    'location_precision', 'incident_types', 'target_type', 'target_attributes', 'severity', 'deaths', 'injuries',
    'property_damage', 'perpetrator_type', 'perpetrator_count', 'perpetrator_names', 'bias_indicators',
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

  -- Only sources, their markers and the verification level may have changed.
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

  -- The sources already published are unchanged and keep their numbers; new ones come after them.
  IF v_source_count < jsonb_array_length(snap.sources) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(snap.sources) WITH ORDINALITY AS o(elem, i)
    WHERE ((v_sources -> (o.i::integer - 1)) - 'archived_url') IS DISTINCT FROM (o.elem - 'archived_url')
  ) OR v_events IS DISTINCT FROM snap.legal_events THEN
    RAISE EXCEPTION 'autopublish_update_sources_only: published sources and legal events must stay as they are';
  END IF;

  IF inc.verification_level NOT IN ('V1', 'V2') THEN
    RAISE EXCEPTION 'autopublish_update_level: a record from news reports is V1, or V2 once independently reported';
  END IF;
  IF inc.verification_level = 'V2' AND record.independent_outlets(v_sources) < 2 THEN
    RAISE EXCEPTION 'autopublish_v2_requires_independent_outlets: V2 needs two or more independent news outlets among the sources';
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
                             'verification_level', inc.verification_level, 'independent_outlets', record.independent_outlets(v_sources)));
  RETURN inc.revision;
END
$$;
--> statement-breakpoint

-- Privileges: a new function is executable by every role by default; only the app may call this one.
REVOKE ALL ON FUNCTION record.autopublish_update(text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION record.autopublish_update(text, text, text) TO record_app;
