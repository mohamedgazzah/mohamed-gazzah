CREATE TABLE "record"."duplicate_dismissals" (
	"incident_a" text NOT NULL,
	"incident_b" text NOT NULL,
	"note" text,
	"dismissed_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "duplicate_dismissals_incident_a_incident_b_pk" PRIMARY KEY("incident_a","incident_b"),
	CONSTRAINT "duplicate_dismissals_order" CHECK ("record"."duplicate_dismissals"."incident_a" < "record"."duplicate_dismissals"."incident_b")
);
--> statement-breakpoint
ALTER TABLE "record"."incidents" ADD COLUMN "combined_into" text;--> statement-breakpoint
ALTER TABLE "record"."duplicate_dismissals" ADD CONSTRAINT "duplicate_dismissals_incident_a_incidents_id_fk" FOREIGN KEY ("incident_a") REFERENCES "record"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record"."duplicate_dismissals" ADD CONSTRAINT "duplicate_dismissals_incident_b_incidents_id_fk" FOREIGN KEY ("incident_b") REFERENCES "record"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record"."duplicate_dismissals" ADD CONSTRAINT "duplicate_dismissals_dismissed_by_users_id_fk" FOREIGN KEY ("dismissed_by") REFERENCES "record"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record"."incidents" ADD CONSTRAINT "incidents_combined_into_incidents_id_fk" FOREIGN KEY ("combined_into") REFERENCES "record"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incidents_combined_into_idx" ON "record"."incidents" USING btree ("combined_into");--> statement-breakpoint
ALTER TABLE "record"."incidents" ADD CONSTRAINT "incidents_combined_not_self" CHECK ("record"."incidents"."combined_into" IS NULL OR "record"."incidents"."combined_into" <> "record"."incidents"."id");--> statement-breakpoint
ALTER TABLE "record"."incidents" ADD CONSTRAINT "incidents_combined_unpublished" CHECK ("record"."incidents"."combined_into" IS NULL OR "record"."incidents"."workflow_status" = 'unpublished');