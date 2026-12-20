CREATE TABLE "tickets" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_email" text NOT NULL,
	"subject" text NOT NULL,
	"team" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "tickets_status_idx" ON "tickets" USING btree ("status");