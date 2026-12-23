-- ============================================================================
-- Prepared updates (DECISIONS.md, item 100).
-- 0014 (generated) added record.update_proposals: a published record's next
-- revision, prepared in short calls from its sources read again and the
-- coverage found since, for an editor to read and vote on. This migration:
--
--   1. record.update_proposals_guard(), on every insert and update:
--      - a proposal starts as "preparing", from the record's current revision,
--        by the signed-in actor: an active editor, senior editor or admin, or
--        the news scan's account (the job); only for a record that has been
--        published (live or unpublished), not excluded, not combined into
--        another, and not a demonstration record unless the database allows
--        them (record.allow_demo, never in production);
--      - its record, base revision, preparer and creation time never change;
--      - "ready" needs the proposed record; once ready its content is frozen;
--      - Approve and Discard are recorded by the signed-in actor (decided_by):
--        Approve by an active editor or above, and only while the record is
--        still at the base revision; Discard also by the news scan's account
--        (a new preparation set the old one aside);
--      - "stale" only once the record has moved on (a later revision, or it
--        was combined into another or excluded);
--      - approved, discarded, stale and failed are final, except that the
--        revision Approve saved is written once.
--   2. record.update_proposals_mark_stale(): when a record's revision moves
--      past a proposal being prepared or ready (or the record is combined or
--      excluded), the proposal is stale. Approve claims its proposal in the
--      same transaction as the save, before the record changes, so its own
--      save never makes it stale.
--   3. Privileges and row-level security, as for every internal table. Rows
--      are never deleted: a discarded or stale proposal is kept.
--
-- Nothing here replaces the workflow's own rules: Approve saves the record as
-- the editor, then submits, reviews and publishes it through
-- record.publish_incident() and the review rules like any other revision
-- (one-editor mode through record.sole_editor()).
-- ============================================================================

-- 1. The guard -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION record.update_proposals_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
DECLARE
  inc record.incidents%ROWTYPE;
  actor uuid;
  actor_role record.user_role;
  frozen_old jsonb;
  frozen_new jsonb;
BEGIN
  SELECT * INTO inc FROM record.incidents WHERE id = NEW.incident_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'incident_not_found';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'preparing' OR NEW.phase <> 'reread' OR NEW.proposed IS NOT NULL OR NEW.ready_at IS NOT NULL
       OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.saved_revision IS NOT NULL THEN
      RAISE EXCEPTION 'update_starts_preparing';
    END IF;
    actor := record.current_actor();
    IF NEW.prepared_by IS DISTINCT FROM actor THEN
      RAISE EXCEPTION 'update_actor_mismatch';
    END IF;
    SELECT u.role INTO actor_role FROM record.users u WHERE u.id = actor AND u.active;
    IF actor IS DISTINCT FROM record.news_scan_actor() AND (actor_role IS NULL OR actor_role NOT IN ('editor', 'senior_editor', 'admin')) THEN
      RAISE EXCEPTION 'update_requires_editor';
    END IF;
    IF inc.combined_into IS NOT NULL THEN
      RAISE EXCEPTION 'update_record_combined';
    END IF;
    IF inc.first_published_at IS NULL OR inc.workflow_status = 'excluded' THEN
      RAISE EXCEPTION 'update_requires_published_record';
    END IF;
    IF inc.is_demo AND coalesce(current_setting('record.allow_demo', true), '') <> 'on' THEN
      RAISE EXCEPTION 'update_demo_record';
    END IF;
    IF NEW.base_revision IS DISTINCT FROM inc.revision THEN
      RAISE EXCEPTION 'update_revision_mismatch';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.incident_id IS DISTINCT FROM OLD.incident_id OR NEW.base_revision IS DISTINCT FROM OLD.base_revision
     OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'update_proposal_fields_are_permanent';
  END IF;
  -- What the editor reads: frozen once the proposal is ready.
  frozen_old := jsonb_build_array(OLD.phase, OLD.state, OLD.urls, OLD.texts, OLD.proposed, OLD.written_by, OLD.fallback_reason, OLD.changes,
                                  OLD.editor_notes, OLD.public_note, OLD.model, OLD.usage, OLD.error, OLD.ready_at);
  frozen_new := jsonb_build_array(NEW.phase, NEW.state, NEW.urls, NEW.texts, NEW.proposed, NEW.written_by, NEW.fallback_reason, NEW.changes,
                                  NEW.editor_notes, NEW.public_note, NEW.model, NEW.usage, NEW.error, NEW.ready_at);

  IF OLD.status IN ('approved', 'discarded', 'stale', 'failed') THEN
    -- Final; only the revision Approve saved is written, once.
    IF OLD.status = 'approved' AND NEW.status = 'approved' AND OLD.saved_revision IS NULL AND NEW.saved_revision IS NOT NULL
       AND frozen_new = frozen_old AND NEW.decided_by IS NOT DISTINCT FROM OLD.decided_by AND NEW.decided_at IS NOT DISTINCT FROM OLD.decided_at
       AND NEW.decision_note IS NOT DISTINCT FROM OLD.decision_note THEN
      NEW.updated_at := now();
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'update_proposal_is_final';
  END IF;

  IF NEW.saved_revision IS NOT NULL THEN
    RAISE EXCEPTION 'update_status_change_not_allowed';
  END IF;

  IF OLD.status = 'ready' AND (frozen_new IS DISTINCT FROM frozen_old) THEN
    RAISE EXCEPTION 'update_ready_is_frozen';
  END IF;

  IF NEW.status IN ('approved', 'discarded') THEN
    IF NEW.status = 'approved' AND OLD.status <> 'ready' THEN
      RAISE EXCEPTION 'update_status_change_not_allowed';
    END IF;
    actor := record.current_actor();
    IF NEW.decided_by IS DISTINCT FROM actor OR NEW.decided_at IS NULL THEN
      RAISE EXCEPTION 'update_actor_mismatch';
    END IF;
    SELECT u.role INTO actor_role FROM record.users u WHERE u.id = actor AND u.active;
    IF NOT (coalesce(actor_role IN ('editor', 'senior_editor', 'admin'), false) OR (NEW.status = 'discarded' AND actor = record.news_scan_actor())) THEN
      RAISE EXCEPTION 'update_requires_editor';
    END IF;
    IF NEW.status = 'approved' AND (OLD.base_revision IS DISTINCT FROM inc.revision OR inc.combined_into IS NOT NULL OR inc.workflow_status = 'excluded') THEN
      RAISE EXCEPTION 'update_revision_mismatch';
    END IF;
  ELSE
    IF NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_note IS NOT NULL THEN
      RAISE EXCEPTION 'update_status_change_not_allowed';
    END IF;
    IF NEW.status = 'stale' THEN
      IF NOT (OLD.base_revision < inc.revision OR inc.combined_into IS NOT NULL OR inc.workflow_status = 'excluded') THEN
        RAISE EXCEPTION 'update_not_stale';
      END IF;
    ELSIF OLD.status = 'ready' AND NEW.status <> 'ready' THEN
      RAISE EXCEPTION 'update_status_change_not_allowed';
    ELSIF OLD.status = 'preparing' AND NEW.status = 'ready' THEN
      IF NEW.proposed IS NULL OR NEW.written_by IS NULL OR NEW.phase <> 'done' OR NEW.ready_at IS NULL THEN
        RAISE EXCEPTION 'update_ready_requires_proposal';
      END IF;
      IF OLD.base_revision IS DISTINCT FROM inc.revision THEN
        RAISE EXCEPTION 'update_revision_mismatch';
      END IF;
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER update_proposals_guard BEFORE INSERT OR UPDATE ON record.update_proposals
  FOR EACH ROW EXECUTE FUNCTION record.update_proposals_guard();
--> statement-breakpoint

-- 2. Stale once the record moves on ------------------------------------------------
CREATE OR REPLACE FUNCTION record.update_proposals_mark_stale() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = record, pg_catalog, pg_temp AS $$
BEGIN
  UPDATE record.update_proposals p
  SET status = 'stale', lease_until = NULL
  WHERE p.incident_id = NEW.id
    AND p.status IN ('preparing', 'ready')
    AND (p.base_revision < NEW.revision OR NEW.combined_into IS NOT NULL OR NEW.workflow_status = 'excluded');
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER incidents_update_proposals_stale AFTER UPDATE ON record.incidents
  FOR EACH ROW
  WHEN (NEW.revision > OLD.revision OR NEW.combined_into IS DISTINCT FROM OLD.combined_into
        OR (NEW.workflow_status = 'excluded' AND OLD.workflow_status IS DISTINCT FROM 'excluded'))
  EXECUTE FUNCTION record.update_proposals_mark_stale();
--> statement-breakpoint

-- 3. Privileges ------------------------------------------------------------------
REVOKE ALL ON record.update_proposals FROM PUBLIC;--> statement-breakpoint
-- Read and written by the app (never deleted), under the guard above.
GRANT SELECT, INSERT, UPDATE ON record.update_proposals TO record_app;--> statement-breakpoint
ALTER TABLE record.update_proposals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY record_app_access ON record.update_proposals TO record_app USING (true) WITH CHECK (true);--> statement-breakpoint
REVOKE ALL ON FUNCTION record.update_proposals_guard(), record.update_proposals_mark_stale() FROM PUBLIC;
