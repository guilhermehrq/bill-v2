import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const connectionString = process.env.POSTGRES_URL;
if (!connectionString) {
  throw new Error("POSTGRES_URL is not set");
}

// The Supabase/Vercel integration may append `supa=...` to the URL; postgres.js
// would forward it to the server as a startup parameter.
const url = new URL(connectionString);
url.searchParams.delete("supa");

const client = postgres(url.toString(), {
  prepare: false,
});

export const db = drizzle(client, { schema });
