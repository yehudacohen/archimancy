CREATE TABLE "team_proposals" (
	"id" text PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL,
	"team" text NOT NULL,
	"reason" text NOT NULL,
	"proposed_by" text,
	"status" text DEFAULT 'proposed' NOT NULL,
	"decided_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "team_proposals" ADD CONSTRAINT "team_proposals_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;