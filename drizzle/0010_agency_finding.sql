ALTER TYPE "record"."legal_event_type" ADD VALUE 'finding_under_review' BEFORE 'suspect_identified';--> statement-breakpoint
ALTER TYPE "record"."legal_event_type" ADD VALUE 'finding_hate_crime' BEFORE 'suspect_identified';--> statement-breakpoint
ALTER TYPE "record"."legal_event_type" ADD VALUE 'finding_not_hate_crime' BEFORE 'suspect_identified';--> statement-breakpoint
ALTER TABLE "record"."legal_events" ADD COLUMN "agency" text;--> statement-breakpoint
ALTER TABLE "record"."legal_events" ADD CONSTRAINT "legal_events_agency_text" CHECK ("record"."legal_events"."agency" IS NULL OR char_length(btrim("record"."legal_events"."agency")) BETWEEN 1 AND 200);