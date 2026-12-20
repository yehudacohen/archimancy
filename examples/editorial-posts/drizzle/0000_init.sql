CREATE TABLE "posts" (
	"id" text PRIMARY KEY NOT NULL,
	"body" text NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone
);
