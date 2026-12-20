CREATE TABLE "archimancy_analytics_consent" (
	"id" text PRIMARY KEY NOT NULL,
	"application" text NOT NULL,
	"version" text NOT NULL,
	"revoked" boolean NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);

--> statement-breakpoint
CREATE TABLE "archimancy_analytics_event" (
	"id" text PRIMARY KEY NOT NULL,
	"application" text NOT NULL,
	"event" text NOT NULL,
	"source" text NOT NULL,
	"properties" jsonb NOT NULL,
	"visit" text,
	"consent" text,
	"route" text,
	"referrer" text,
	"device" text,
	"country" text,
	"ip_prefix" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);

--> statement-breakpoint
CREATE INDEX "archimancy_analytics_consent_expiry" ON "archimancy_analytics_consent" USING btree ("application","expires_at");
--> statement-breakpoint
CREATE INDEX "archimancy_analytics_event_time" ON "archimancy_analytics_event" USING btree ("application","occurred_at");
--> statement-breakpoint
CREATE INDEX "archimancy_analytics_event_expiry" ON "archimancy_analytics_event" USING btree ("application","expires_at");
--> statement-breakpoint
CREATE INDEX "archimancy_analytics_event_consent" ON "archimancy_analytics_event" USING btree ("consent");
