-- ============================================================================
-- Two people behind every reviewed version of the news scan's text
-- (DECISIONS.md, item 84).
--
-- A record the news scan wrote is confirmed the usual way: a person edits it
-- and a second person approves it. Until now the database asked only that the
-- reviewer be neither the record's author (here the news scan's account) nor
-- an editor of the revision under review, so one senior editor could take a
-- record the scan published off the site, submit it, approve it unedited and
-- publish it again as a reviewed record, alone.
--
--   1. record.news_scan_text_unedited(): the news scan's account wrote this
--      revision and no person other than the reviewer has edited it.
--   2. record.reviews_before_insert() refuses to approve such a revision
--      (news_scan_revision_unedited). Returning it with comments is allowed.
--   3. record.enforce_publish_rules() refuses a new snapshot approved that
--      way, so an approval given before this migration cannot publish it
--      either. A snapshot already public is not judged again: the archiving
--      job's updates to it decide nothing.
--
-- Both functions are otherwise unchanged from 0002_rules.sql and
-- 0005_news_autopublish_rules.sql.
-- ============================================================================

-- 1. The news scan's text, unedited ------------------------------------------
CREATE OR REPLACE FUNCTION record.news_scan_text_unedited(p_incident_id text, p_revision integer, p_reviewer_id uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
           SELECT 1 FROM record.incident_edits e
           WHERE e.incident_id = p_incident_id AND e.revision = p_revision AND e.actor_id = record.news_scan_actor())
     AND NOT EXISTS (
           SELECT 1 FROM record.incident_edits e
           WHERE e.incident_id = p_incident_id AND e.revision = p_revision
             AND e.actor_id IS DISTINCT FROM record.news_scan_actor() AND e.actor_id IS DISTINCT FROM p_reviewer_id)
$$;
--> statement-breakpoint

-- 2. Reviews ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION record.reviews_before_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  inc record.incidents%ROWTYPE;
  reviewer_role record.user_role;
  blockers text[];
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
  IF NEW.reviewer_id = inc.created_by THEN
    RAISE EXCEPTION 'reviewer_is_author';
  END IF;
  IF EXISTS (
    SELECT 1 FROM record.incident_edits e
    WHERE e.incident_id = inc.id AND e.revision = inc.revision AND e.actor_id = NEW.reviewer_id
  ) THEN
    RAISE EXCEPTION 'reviewer_edited_revision';
  END IF;
  -- The news scan's text needs a person who edited it and a second who approves it (0006).
  IF NEW.decision = 'approved' AND record.news_scan_text_unedited(inc.id, inc.revision, NEW.reviewer_id) THEN
    RAISE EXCEPTION 'news_scan_revision_unedited: no person other than the reviewer has edited the news scan''s text';
  END IF;
  IF NEW.decision = 'approved' THEN
    blockers := record.publish_blockers(inc.id);
    IF cardinality(blockers) > 0 THEN
      RAISE EXCEPTION 'approval_blocked: %', array_to_string(blockers, ', ');
    END IF;
  END IF;
  NEW.revision := inc.revision;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- 3. Publish rules --------------------------------------------------------------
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
    -- Everything people publish: as in 0002_rules.sql, and the news scan's text only once a person has edited it.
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
    -- New snapshots only (0006): one already public is not judged again.
    IF TG_OP = 'INSERT' AND record.news_scan_text_unedited(NEW.id, rev.revision, rev.reviewer_id) THEN
      RAISE EXCEPTION 'news_scan_revision_unedited: no person other than the reviewer has edited the news scan''s text';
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

-- Privileges: the rules call the new function; neither runtime role needs it.
REVOKE ALL ON FUNCTION record.news_scan_text_unedited(text, integer, uuid) FROM PUBLIC;
