import * as Cloudflare from "@alchemy.run/cloudflare";

/** The single D1 database holding entity types, schema versions, entities, and history. */
export const EntityDatabase = Cloudflare.D1.Database("EntityDb", { migrations: "./migrations" });
