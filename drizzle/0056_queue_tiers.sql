CREATE TABLE "server_queue_tiers" (
	"server_id" text NOT NULL,
	"steam_id" text NOT NULL,
	"tier" smallint NOT NULL,
	CONSTRAINT "server_queue_tiers_server_id_steam_id_pk" PRIMARY KEY("server_id","steam_id")
);
--> statement-breakpoint
ALTER TABLE "lists" DROP CONSTRAINT "lists_group_shape";--> statement-breakpoint
ALTER TABLE "lists" ADD COLUMN "tier" smallint;--> statement-breakpoint
ALTER TABLE "server_queue_tiers" ADD CONSTRAINT "server_queue_tiers_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lists" ADD CONSTRAINT "lists_tier" CHECK ("lists"."tier" between 1 and 5);--> statement-breakpoint
ALTER TABLE "lists" ADD CONSTRAINT "lists_group_shape" CHECK (("lists"."server_id" is null and not "lists"."is_default") or ("lists"."on_from" is null and "lists"."on_until" is null and "lists"."every_server" and "lists"."tier" is null and "lists"."archived_at" is null));