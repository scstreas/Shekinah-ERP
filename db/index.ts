import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.ts";

// Supabase transaction pooler: prepared statements must be off. This connection bypasses
// row-level security, so every API route must do its own permission check.
const client = postgres(process.env.DATABASE_URL ?? "", { prepare: false, max: 3 });
export const db = drizzle({ client, schema });
