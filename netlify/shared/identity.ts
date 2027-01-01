// Server-side Supabase Auth, shaped like the Identity admin calls the app already makes.
import { createClient, type User } from "@supabase/supabase-js";

let client: ReturnType<typeof createClient> | null = null;
export function supabaseAdmin() {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  return (client ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
}
function auth() {
  const c = supabaseAdmin();
  if (!c) throw Object.assign(new Error("Supabase is not configured."), { status: 503 });
  return c.auth.admin;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const shape = (u: User) => ({
  id: u.id, email: u.email, confirmedAt: u.email_confirmed_at, invitedAt: u.invited_at, lastSignInAt: u.last_sign_in_at,
  roles: u.app_metadata?.role === "admin" ? ["admin"] : [],
  userMetadata: u.user_metadata as Record<string, any>, appMetadata: u.app_metadata as Record<string, any>,
});
function unwrap<T>({ data, error }: { data: T; error: unknown }) {
  if (error) throw error;
  return data;
}

export const admin = {
  async getUser(id: string) {
    if (!UUID.test(id)) throw Object.assign(new Error("Not found"), { status: 404 });
    return shape(unwrap<any>(await auth().getUserById(id)).user);
  },
  async listUsers(page: { page: number; perPage: number }) {
    return unwrap<any>(await auth().listUsers(page)).users.map(shape);
  },
  async createUser({ email, password, data }: { email: string; password: string; data: { user_metadata: object } }) {
    return shape(unwrap<any>(await auth().createUser({ email, password, user_metadata: data.user_metadata })).user);
  },
  async updateUser(id: string, { confirm, ...changes }: Record<string, any>) {
    if (confirm || changes.email) changes.email_confirm = true;
    return shape(unwrap<any>(await auth().updateUserById(id, changes)).user);
  },
  async deleteUser(id: string) {
    unwrap(await auth().deleteUser(id) as any);
  },
};
