// Employee management for administrators: add staff, edit their pay setup, name and email,
// and email them invitations.
//
// This runs as a Netlify Function (not on the Netlify Server with the rest of the API) because
// creating accounts and changing their email address needs the Identity operator token, which the
// platform provides to Functions.
import { createHash, randomBytes } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { employeeInvitations, employees, invitationTemplates, timeEntries, weeklyTimecards } from "../../db/schema.ts";
import {
  DEFAULT_INVITATION_TEMPLATE, EMPLOYEE_NAME_LIMIT, fillInvitationTemplate, INVITATION_EXPIRY_DAYS, INVITATION_HASH_KEY,
  INVITATION_MESSAGE_LIMIT, INVITATION_SUBJECT_LIMIT,
} from "../../src/lib/invitation.js";
import { HttpError, authenticate, handleError, json, readBody, rekeyEmployee, requireAdmin, upsertEmployee } from "../shared/auth.ts";
import { invitationMailConfigured, sendInvitationMail } from "../shared/invitation-mail.ts";
import { admin, supabaseAdmin } from "../shared/identity.ts";

type Employee = typeof employees.$inferSelect;
type IdentityUser = Awaited<ReturnType<typeof admin.getUser>>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SHARED_TEMPLATE_ID = 1;
const INVITATION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const isPending = (id: string) => id.startsWith("pending:");
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const invalidInvite = () => new HttpError(410, "This invitation is expired or no longer valid. Ask the school office for a new one.");

async function requireIdentity() {
  if (!supabaseAdmin()) {
    throw new HttpError(503, "Account setup and email changes only work on the deployed site.");
  }
}

function requireSameOrigin(req: Request) {
  if (req.headers.get("origin") !== new URL(req.url).origin) {
    throw new HttpError(403, "Open the timecards app directly to continue.");
  }
}

async function listIdentityUsers(): Promise<IdentityUser[] | null> {
  try {
    const all: IdentityUser[] = [];
    for (let page = 1; page <= 20; page++) {
      const batch = await admin.listUsers({ page, perPage: 100 });
      all.push(...batch);
      if (batch.length < 100) break;
    }
    return all;
  } catch {
    return null;
  }
}

async function accountFor(person: Employee): Promise<IdentityUser | null> {
  if (!isPending(person.id)) {
    try {
      return await admin.getUser(person.id);
    } catch (error: any) {
      if (error?.status !== 404) throw new HttpError(502, "The sign-in account couldn't be checked. Please try again.");
    }
  }
  const accounts = await listIdentityUsers();
  if (!accounts) throw new HttpError(502, "Sign-in accounts couldn't be checked. Please try again.");
  return accounts.find((account) => account.email?.toLowerCase() === person.email.toLowerCase()) ?? null;
}

function canSetUpAccount(person: Employee, account: IdentityUser | null) {
  const setupIncomplete = account?.userMetadata?.timecards_setup_employee === person.id &&
    account.appMetadata?.school_timecards_invited !== true;
  return !account || (
    !account.lastSignInAt && !account.roles?.includes("admin") &&
    account.email?.toLowerCase() === person.email.toLowerCase() &&
    (setupIncomplete || (!account.confirmedAt && Boolean(account.invitedAt)))
  );
}

function cleanName(value: unknown) {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, EMPLOYEE_NAME_LIMIT) : "";
  return name || null;
}

function cleanEmail(value: unknown) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!EMAIL_PATTERN.test(email) || email.length > 254) throw new HttpError(400, "Enter a valid email address.");
  return email;
}

function cleanSalary(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const salary = Number(value);
  if (!Number.isFinite(salary) || salary < 0 || salary > 10_000_000) throw new HttpError(400, "Enter a valid annual salary.");
  return Math.round(salary * 100) / 100;
}

function cleanFte(value: unknown) {
  const fte = Number(value);
  if (!Number.isFinite(fte) || fte <= 0 || fte > 1.5) throw new HttpError(400, "FTE must be between 1% and 150% (100% = full time).");
  return Math.max(0.01, Math.round(fte * 100) / 100);
}

function cleanRate(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 0.01 || rate > 1000) throw new HttpError(400, "Enter a valid hourly rate.");
  return Math.round(rate * 100) / 100;
}

async function findEmployee(id: string) {
  const [person] = await db.select().from(employees).where(eq(employees.id, id));
  if (!person) throw new HttpError(404, "That employee wasn't found.");
  return person;
}

async function assertEmailFree(email: string, exceptId?: string, database: Pick<typeof db, "select"> = db) {
  const rows = await database
    .select({ id: employees.id })
    .from(employees)
    .where(sql`lower(${employees.email}) = ${email}`);
  if (rows.some((r) => r.id !== exceptId)) throw new HttpError(409, `Another employee already uses ${email}.`);
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

async function listEmployees() {
  const identityUsers = await listIdentityUsers();

  // Anyone invited from the Netlify dashboard (or who hasn't signed in yet) gets a record too.
  if (identityUsers?.length) {
    const existing = await db.select({ id: employees.id, email: employees.email }).from(employees);
    const known = new Set(existing.map((person) => person.id));
    const knownEmails = new Set(existing.map((person) => person.email.toLowerCase()));
    const missing = identityUsers.filter((user) => !known.has(user.id) && user.email &&
      !knownEmails.has(user.email.toLowerCase()) && (user.invitedAt || user.roles?.includes("admin")));
    if (missing.length) {
      await db
        .insert(employees)
        .values(missing.map((u) => ({
          id: u.id,
          email: u.email!,
          fullName: (u.userMetadata?.full_name as string) || null,
          nonExempt: !u.roles?.includes("admin"),
        })))
        .onConflictDoNothing();
    }
  }

  // One at a time: sending these together through Supabase's connection pooler is the suspected cause of list failures.
  const rows = await db.select().from(employees).orderBy(asc(employees.fullName), asc(employees.email));
  const hours = await db
    .select({ employeeId: timeEntries.employeeId, count: sql<number>`count(*)::int` })
    .from(timeEntries)
    .groupBy(timeEntries.employeeId);
  const cardRows = await db.selectDistinct({ employeeId: weeklyTimecards.employeeId }).from(weeklyTimecards);
  const invitations = await db.select({ employeeId: employeeInvitations.employeeId, sentAt: employeeInvitations.sentAt, expiresAt: employeeInvitations.expiresAt }).from(employeeInvitations);
  const [template] = await db.select({ subject: invitationTemplates.subject, message: invitationTemplates.message, timecardInstructions: invitationTemplates.timecardInstructions })
    .from(invitationTemplates).where(eq(invitationTemplates.id, SHARED_TEMPLATE_ID));
  const cardOwners = new Set(cardRows.map((r) => r.employeeId));
  const byId = new Map((identityUsers ?? []).map((u) => [u.id, u]));
  const entryCounts = new Map(hours.map((h) => [h.employeeId, Number(h.count)]));
  const invitationByEmployee = new Map(invitations.map((invite) => [invite.employeeId, invite]));

  return json({
    identityAvailable: identityUsers !== null,
    invitationMailConfigured: invitationMailConfigured(),
    invitationTemplate: template ?? DEFAULT_INVITATION_TEMPLATE,
    employees: rows.map((person) => {
      const account = byId.get(person.id);
      const invitation = invitationByEmployee.get(person.id);
      let status: string;
      if (account?.confirmedAt || account?.lastSignInAt) status = "active";
      else if (invitation) status = invitation.expiresAt > new Date() ? "invited" : "invite_expired";
      else if (isPending(person.id)) status = "not_invited";
      else if (!identityUsers) status = "unknown";
      else if (!account) status = "no_account";
      else status = "invited";
      return {
        id: person.id,
        email: person.email,
        fullName: person.fullName,
        annualSalary: person.annualSalary,
        fte: person.fte,
        active: person.active,
        nonExempt: person.nonExempt,
        hourlyRate: person.hourlyRate,
        isAdmin: Boolean(account?.roles?.includes("admin")),
        status,
        invitedAt: invitation?.sentAt ?? account?.invitedAt ?? null,
        lastSignInAt: account?.lastSignInAt ?? null,
        hasEntries: (entryCounts.get(person.id) ?? 0) > 0 || cardOwners.has(person.id),
      };
    }),
  });
}

async function createEmployee(req: Request) {
  const body = await readBody(req);
  const email = cleanEmail(body.email);
  const fullName = cleanName(body.fullName);
  if (!fullName) throw new HttpError(400, "Enter the employee's name.");
  await assertEmailFree(email);

  const [person] = await db
    .insert(employees)
    .values({
      id: `pending:${crypto.randomUUID()}`,
      email,
      fullName,
      annualSalary: cleanSalary(body.annualSalary),
      fte: body.fte !== undefined ? cleanFte(body.fte) : 1,
      nonExempt: body.nonExempt !== undefined ? Boolean(body.nonExempt) : true,
      hourlyRate: body.nonExempt === false ? null : cleanRate(body.hourlyRate),
    })
    .returning();

  return json({ ok: true, employee: { id: person.id, email, fullName, nonExempt: person.nonExempt } }, 201);
}

async function updateEmployee(req: Request, id: string, actingUserId: string) {
  const body = await readBody(req);
  return db.transaction(async (tx) => {
    const [person] = await tx.select().from(employees).where(eq(employees.id, id)).for("update");
    if (!person) throw new HttpError(404, "That employee wasn't found.");
    const set: Partial<Employee> = {};

    if (body.fullName !== undefined) {
      const name = cleanName(body.fullName);
      if (!name) throw new HttpError(400, "Enter the employee's name.");
      if (name !== person.fullName) set.fullName = name;
    }
    if (body.annualSalary !== undefined) set.annualSalary = cleanSalary(body.annualSalary);
    if (body.fte !== undefined) set.fte = cleanFte(body.fte);
    if (body.nonExempt !== undefined) set.nonExempt = Boolean(body.nonExempt);
    if (body.hourlyRate !== undefined) set.hourlyRate = cleanRate(body.hourlyRate);
    if (!(set.nonExempt ?? person.nonExempt)) set.hourlyRate = null; // only non-exempt staff are paid by the hour
    if (body.active !== undefined) {
      if (!body.active && id === actingUserId) throw new HttpError(400, "You can't make your own account inactive.");
      set.active = Boolean(body.active);
    }

    if (body.email !== undefined) {
      const email = cleanEmail(body.email);
      if (email !== person.email.toLowerCase()) {
        await assertEmailFree(email, id, tx);
        set.email = email;
      }
    }

    // Keep the sign-in account in step with the employee record.
    if (!isPending(id) && (set.email || set.fullName)) {
      await requireIdentity();
      let account: IdentityUser | null = null;
      try {
        account = await admin.getUser(id);
      } catch (error: any) {
        if (error?.status !== 404) throw new HttpError(502, "The sign-in account couldn't be checked. Please try again.");
      }
      if (account) {
        try {
          if (set.email && account.invitedAt && !account.confirmedAt && !account.lastSignInAt && !account.roles?.includes("admin")) {
            await admin.deleteUser(id);
          } else {
            await admin.updateUser(id, {
              ...(set.email ? { email: set.email } : {}),
              ...(set.fullName ? { user_metadata: { ...(account.userMetadata ?? {}), full_name: set.fullName } } : {}),
            });
          }
        } catch {
          throw new HttpError(502, "The sign-in account couldn't be updated. Please try again.");
        }
      }
    }

    if (Object.keys(set).length) await tx.update(employees).set(set).where(eq(employees.id, id));
    if (set.email || set.active === false) {
      await tx.delete(employeeInvitations).where(eq(employeeInvitations.employeeId, id));
    }
    return json({ ok: true });
  });
}

function validateInvitationText(subject: string, message: string) {
  if (!subject || subject.length > INVITATION_SUBJECT_LIMIT || /[\r\n\x00]/.test(subject)) {
    throw new HttpError(400, `Enter a subject of up to ${INVITATION_SUBJECT_LIMIT} characters on one line.`);
  }
  if (!message || message.length > INVITATION_MESSAGE_LIMIT) {
    throw new HttpError(400, `Enter a message of up to ${INVITATION_MESSAGE_LIMIT} characters.`);
  }
}

async function saveInvitationTemplate(req: Request) {
  const body = await readBody(req);
  const template = {
    subject: typeof body.subject === "string" ? body.subject.trim() : "",
    message: typeof body.message === "string" ? body.message.trim() : "",
    timecardInstructions: typeof body.timecardInstructions === "string" ? body.timecardInstructions.trim() : "",
  };
  validateInvitationText(template.subject, template.message);
  if (template.timecardInstructions.length > INVITATION_MESSAGE_LIMIT) {
    throw new HttpError(400, `Enter timecard instructions of up to ${INVITATION_MESSAGE_LIMIT} characters.`);
  }
  for (const nonExempt of [true, false]) {
    const draft = fillInvitationTemplate(template, { fullName: "X".repeat(EMPLOYEE_NAME_LIMIT), nonExempt });
    if (draft.subject.length > INVITATION_SUBJECT_LIMIT) {
      throw new HttpError(400, "Shorten the subject to leave room for the employee’s name.");
    }
    if (!draft.message || draft.message.length > INVITATION_MESSAGE_LIMIT) {
      throw new HttpError(400, `After adding any names and timecard instructions, the message must have 1 to ${INVITATION_MESSAGE_LIMIT} characters for all recipients.`);
    }
  }
  await db.insert(invitationTemplates).values({ id: SHARED_TEMPLATE_ID, ...template })
    .onConflictDoUpdate({ target: invitationTemplates.id, set: template });
  return json({ invitationTemplate: template });
}

async function inviteEmployee(req: Request, id: string) {
  const body = await readBody(req);
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  validateInvitationText(subject, message);
  const recipient = cleanEmail(body.email);
  if (!invitationMailConfigured()) throw new HttpError(503, "Microsoft 365 invitation delivery is not configured for this site.");
  await requireIdentity();

  return db.transaction(async (tx) => {
    const [person] = await tx.select().from(employees).where(eq(employees.id, id)).for("update");
    if (!person) throw new HttpError(404, "That employee wasn't found.");
    if (!person.active) throw new HttpError(409, "Make this employee active before inviting them.");
    if (recipient !== person.email.toLowerCase()) throw new HttpError(409, "The employee’s email changed. Reopen the invitation before sending.");
    if (!canSetUpAccount(person, await accountFor(person))) {
      throw new HttpError(409, "This employee already has a sign-in account. They can sign in or reset their password.");
    }

    const token = randomBytes(32).toString("base64url");
    const link = new URL("/", req.url);
    link.hash = `${INVITATION_HASH_KEY}=${token}`;
    const sentAt = new Date();
    const expiresAt = new Date(sentAt.getTime() + INVITATION_EXPIRY_DAYS * 86_400_000);
    const invitation = { email: recipient, tokenHash: hashToken(token), sentAt, expiresAt };
    await tx.insert(employeeInvitations).values({ employeeId: id, ...invitation })
      .onConflictDoUpdate({ target: employeeInvitations.employeeId, set: invitation });
    await sendInvitationMail(recipient, subject, `${message}\n\nSet up your account (link expires in ${INVITATION_EXPIRY_DAYS} days):\n${link.href}`);
    return json({ ok: true });
  });
}

async function acceptEmployeeInvite(req: Request) {
  const body = await readBody(req);
  if (typeof body.token !== "string" || !INVITATION_TOKEN_PATTERN.test(body.token)) throw invalidInvite();
  const password = body.password;
  if (typeof password !== "string" || password.length < 8 || Buffer.byteLength(password) > 72) {
    throw new HttpError(400, "Use a password with at least 8 characters and at most 72 bytes.");
  }
  const tokenHash = hashToken(body.token);
  const [match] = await db.select({ id: employeeInvitations.employeeId }).from(employeeInvitations)
    .where(eq(employeeInvitations.tokenHash, tokenHash));
  if (!match) throw invalidInvite();
  await requireIdentity();

  return db.transaction(async (tx) => {
    const [person] = await tx.select().from(employees).where(eq(employees.id, match.id)).for("update");
    const [invitation] = await tx.select().from(employeeInvitations).where(eq(employeeInvitations.employeeId, match.id));
    if (!person?.active || !invitation || invitation.tokenHash !== tokenHash ||
        invitation.expiresAt <= new Date() || invitation.email !== person.email.toLowerCase()) throw invalidInvite();

    let account = await accountFor(person);
    if (!canSetUpAccount(person, account)) throw invalidInvite();
    try {
      if (!account) {
        account = await admin.createUser({
          email: invitation.email,
          password: randomBytes(36).toString("base64url"),
          data: { user_metadata: { full_name: person.fullName, timecards_setup_employee: person.id } },
        });
      }
      await admin.updateUser(account.id, {
        password,
        confirm: true,
        app_metadata: { ...account.appMetadata, school_timecards_invited: true },
        user_metadata: { full_name: person.fullName, timecards_setup_employee: null },
      });
    } catch (error: any) {
      if (error?.status === 400 || error?.status === 422) {
        throw new HttpError(400, "The account couldn't be set up with that password. Try a different password or contact the school office.");
      }
      throw new HttpError(502, "The account couldn't be set up. Please try again.");
    }
    await rekeyEmployee(person, account.id, tx);
    await tx.delete(employeeInvitations).where(eq(employeeInvitations.employeeId, match.id));
    return json({ ok: true });
  });
}

async function deleteEmployee(id: string) {
  const person = await findEmployee(id);
  if (!isPending(person.id)) {
    throw new HttpError(409, "Only employees who haven't been invited yet can be deleted. Make them inactive instead.");
  }
  const [[entry], [card]] = await Promise.all([
    db.select({ id: timeEntries.id }).from(timeEntries).where(eq(timeEntries.employeeId, id)).limit(1),
    db.select({ id: weeklyTimecards.id }).from(weeklyTimecards).where(eq(weeklyTimecards.employeeId, id)).limit(1),
  ]);
  if (entry || card) {
    throw new HttpError(409, "This employee has hours on their timecard, so they can't be deleted. Make them inactive instead.");
  }
  const used = await db.execute(sql`select 1 from absences where employee_id = ${id}
    union all select 1 from leave_balances where employee_id = ${id}
    union all select 1 from contracts where employee_id = ${id}
    union all select 1 from substitutes where employee_id = ${id} limit 1`);
  if ((used as unknown as unknown[]).length) {
    throw new HttpError(409, "This employee has leave or contract records, so they can't be deleted. Make them inactive instead.");
  }
  await db.delete(employees).where(eq(employees.id, id));
  return json({ ok: true });
}

export default async (req: Request) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = req.method;

  try {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) requireSameOrigin(req);
    if (path === "/employee-invite/accept" && method === "POST") return await acceptEmployeeInvite(req);

    const user = await authenticate(req, method !== "GET");
    requireAdmin(user);
    await upsertEmployee(user);

    if (path === "/admin-api/employees" && method === "GET") return await listEmployees();
    if (path === "/admin-api/employees" && method === "POST") return await createEmployee(req);
    if (path === "/admin-api/employees/invitation-template" && method === "PUT") return await saveInvitationTemplate(req);

    const inviteMatch = /^\/admin-api\/employees\/([^/]+)\/invite$/.exec(path);
    if (inviteMatch && method === "POST") return await inviteEmployee(req, decodeURIComponent(inviteMatch[1]));

    const match = /^\/admin-api\/employees\/([^/]+)$/.exec(path);
    if (match && method === "PATCH") return await updateEmployee(req, decodeURIComponent(match[1]), user.id);
    if (match && method === "DELETE") return await deleteEmployee(decodeURIComponent(match[1]));

    return json({ error: "Not found" }, 404);
  } catch (error) {
    return handleError(error);
  }
};

export const config = {
  path: ["/admin-api/employees", "/admin-api/employees/*", "/employee-invite/accept"],
};
