// Shared by the Netlify Server API (netlify/server) and the employee-admin function (netlify/functions).
import { and, eq, inArray, isNull, like, or, sql } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { supabaseAdmin } from "./identity.ts";
import { absences, contracts, employees, leaveBalances, substitutes, timeEntries, timecards, weeklyTimecards } from "../../db/schema.ts";

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export type AuthUser = { id: string; email: string; name: string | null; isAdmin: boolean };

// Short-lived cache so each request doesn't round-trip to Identity.
const authCache = new Map<string, { user: AuthUser; expires: number }>();

/** Validates the caller's Supabase session (bearer token). */
export async function authenticate(req: Request, fresh = false): Promise<AuthUser> {
  const header = req.headers.get("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) throw new HttpError(401, "Please sign in.");

  const cached = authCache.get(token);
  if (!fresh && cached && cached.expires > Date.now()) return cached.user;

  const supabase = supabaseAdmin();
  if (!supabase) throw new HttpError(503, "Sign-in isn't configured yet.");
  const { data: result, error } = await supabase.auth.getUser(token);
  if (error || !result.user) throw new HttpError(401, "Your session has expired. Please sign in again.");

  const data = result.user;
  const user: AuthUser = {
    id: data.id,
    email: String(data.email),
    name: data.user_metadata?.full_name || null,
    isAdmin: data.app_metadata?.role === "admin",
  };

  // Staff accounts are invite-only. Reject accounts that were created by self sign-up.
  const acceptedSchoolInvite = data?.app_metadata?.school_timecards_invited === true && Boolean(data?.email_confirmed_at);
  if (!data?.invited_at && !acceptedSchoolInvite && !user.isAdmin) {
    throw new HttpError(403, "This account wasn't created from a school invitation. Please contact the school office.");
  }

  if (authCache.size > 500) authCache.clear();
  authCache.set(token, { user, expires: Date.now() + 60_000 });
  return user;
}

export function requireAdmin(user: AuthUser) {
  if (!user.isAdmin) throw new HttpError(403, "Administrator access is required.");
}

type Employee = typeof employees.$inferSelect;
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Moves an employee record (and any hours and approvals already entered for it) to a new Identity
 * user ID. Used when an employee an administrator added (and may have entered time for) is invited
 * or signs in, or when someone whose sign-in account was deleted is invited again.
 */
export async function rekeyEmployee(person: Employee, identityId: string, transaction?: Transaction) {
  if (person.id === identityId) return;
  const move = async (tx: Transaction) => {
    const [existing] = await tx.select().from(employees).where(eq(employees.id, identityId));
    if (existing) {
      await tx
        .update(employees)
        .set({
          fullName: existing.fullName ?? person.fullName,
          annualSalary: person.annualSalary ?? existing.annualSalary,
          fte: person.fte,
          active: person.active,
          nonExempt: person.nonExempt,
          hourlyRate: person.hourlyRate,
        })
        .where(eq(employees.id, identityId));
    } else {
      await tx.insert(employees).values({ ...person, id: identityId });
    }
    // If both records have a timecard for the same week, keep the one already on the account.
    const taken = await tx.select({ weekStart: weeklyTimecards.weekStart }).from(weeklyTimecards).where(eq(weeklyTimecards.employeeId, identityId));
    if (taken.length) {
      await tx
        .delete(weeklyTimecards)
        .where(and(eq(weeklyTimecards.employeeId, person.id), inArray(weeklyTimecards.weekStart, taken.map((t) => t.weekStart))));
    }
    const takenLegacy = await tx.select({ periodStart: timecards.periodStart }).from(timecards).where(eq(timecards.employeeId, identityId));
    if (takenLegacy.length) {
      await tx
        .delete(timecards)
        .where(and(eq(timecards.employeeId, person.id), inArray(timecards.periodStart, takenLegacy.map((t) => t.periodStart))));
    }
    await tx.update(timeEntries).set({ employeeId: identityId }).where(eq(timeEntries.employeeId, person.id));
    await tx.update(weeklyTimecards).set({ employeeId: identityId }).where(eq(weeklyTimecards.employeeId, person.id));
    await tx.update(timecards).set({ employeeId: identityId }).where(eq(timecards.employeeId, person.id));
    await tx.update(leaveBalances).set({ employeeId: identityId }).where(eq(leaveBalances.employeeId, person.id));
    await tx.update(absences).set({ employeeId: identityId }).where(eq(absences.employeeId, person.id));
    // One current contract per person per year: if both records have one, the account's stays current.
    await tx.execute(sql`update contracts set status = 'ended' where employee_id = ${person.id} and status <> 'ended'
      and school_year_id in (select school_year_id from contracts where employee_id = ${identityId} and status <> 'ended')`);
    await tx.execute(sql`update credentials set employee_id = ${identityId} where employee_id = ${person.id}`);
    await tx.execute(sql`update employee_profiles set employee_id = ${identityId} where employee_id = ${person.id}
      and not exists (select 1 from employee_profiles where employee_id = ${identityId})`);
    await tx.update(contracts).set({ employeeId: identityId }).where(eq(contracts.employeeId, person.id));
    await tx.update(substitutes).set({ employeeId: identityId }).where(eq(substitutes.employeeId, person.id));
    await tx.delete(employees).where(eq(employees.id, person.id));
  };
  if (transaction) await move(transaction);
  else await db.transaction(move);
}

const knownIds = new Set<string>();

/**
 * Makes sure the signed-in person has an employee record, and keeps their email and name current.
 * If an administrator added them before inviting them (a "pending:" record with the same email),
 * that record is linked to their account. Inactive staff are turned away unless they're administrators.
 */
export async function upsertEmployee(user: AuthUser) {
  if (!knownIds.has(user.id)) {
    const [existing] = await db.select({ id: employees.id }).from(employees).where(eq(employees.id, user.id));
    if (!existing) {
      const [pending] = await db
        .select()
        .from(employees)
        .where(and(or(like(employees.id, "pending:%"), isNull(employees.authUserId)), sql`lower(${employees.email}) = lower(${user.email})`))
        .limit(1);
      if (pending) await rekeyEmployee(pending, user.id);
    }
  }
  const [row] = await db
    .insert(employees)
    // Administrators are assumed exempt (no timecards) until someone marks them otherwise.
    .values({ id: user.id, authUserId: user.id, email: user.email, fullName: user.name, nonExempt: !user.isAdmin })
    .onConflictDoUpdate({
      target: employees.id,
      set: {
        authUserId: user.id,
        email: user.email,
        fullName: sql`coalesce(${user.name}::text, ${employees.fullName})`,
        lastSeenAt: new Date(),
      },
    })
    .returning({ active: employees.active });
  knownIds.add(user.id);
  if (knownIds.size > 2000) knownIds.clear();
  if (!row.active && !user.isAdmin) {
    throw new HttpError(403, "Your timecard account is inactive. Please contact the school office.");
  }
}

export async function readBody(req: Request): Promise<Record<string, any>> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

export function handleError(error: unknown) {
  if (error instanceof HttpError) return json({ error: error.message }, error.status);
  console.error(error);
  return json({ error: "Something went wrong. Please try again." }, 500);
}
