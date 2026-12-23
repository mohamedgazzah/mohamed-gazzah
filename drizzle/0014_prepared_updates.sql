CREATE TABLE "record"."update_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"incident_id" text NOT NULL,
	"base_revision" integer NOT NULL,
	"status" text DEFAULT 'preparing' NOT NULL,
	"phase" text DEFAULT 'reread' NOT NULL,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"urls" text[] DEFAULT '{}' NOT NULL,
	"texts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proposed" jsonb,
	"written_by" text,
	"fallback_reason" text,
	"changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"editor_notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"public_note" text,
	"model" text,
	"usage" jsonb,
	"error" text,
	"lease_until" timestamp with time zone,
	"prepared_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ready_at" timestamp with time zone,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"saved_revision" integer,
	CONSTRAINT "update_proposals_status" CHECK ("record"."update_proposals"."status" IN ('preparing', 'ready', 'approved', 'discarded', 'stale', 'failed')),
	CONSTRAINT "update_proposals_phase" CHECK ("record"."update_proposals"."phase" IN ('reread', 'search', 'read', 'compare', 'write', 'done')),
	CONSTRAINT "update_proposals_written_by" CHECK ("record"."update_proposals"."written_by" IS NULL OR "record"."update_proposals"."written_by" IN ('claude', 'sources_only')),
	CONSTRAINT "update_proposals_public_note" CHECK ("record"."update_proposals"."public_note" IS NULL OR char_length("record"."update_proposals"."public_note") <= 300)
);
--> statement-breakpoint
ALTER TABLE "record"."update_proposals" ADD CONSTRAINT "update_proposals_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "record"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record"."update_proposals" ADD CONSTRAINT "update_proposals_prepared_by_users_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "record"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record"."update_proposals" ADD CONSTRAINT "update_proposals_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "record"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "update_proposals_open_key" ON "record"."update_proposals" USING btree ("incident_id") WHERE "record"."update_proposals"."status" IN ('preparing', 'ready');--> statement-breakpoint
CREATE INDEX "update_proposals_incident_idx" ON "record"."update_proposals" USING btree ("incident_id","created_at");--> statement-breakpoint
CREATE INDEX "update_proposals_status_idx" ON "record"."update_proposals" USING btree ("status","created_at");