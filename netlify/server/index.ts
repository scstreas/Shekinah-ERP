import type { Config, Context } from "@netlify/server";
import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { employees, holidays, timeEntries, weeklyTimecards } from "../../db/schema.ts";
import {
  addDays,
  entryMinutes,
  isPayrollDate,
  isValidTimeZone,
  isWeekStart,
  localDate,
  parseDate,
  payrollCutoff,
  payrollForWeek,
  weekEnd,
  weekStartFor,
  weeksForPayroll,
} from "../../src/lib/calendar.js";
import { payrollTotals } from "../../src/lib/pay.js";
import { type AuthUser, HttpError, authenticate, handleError, json, readBody, requireAdmin, upsertEmployee } from "../shared/auth.ts";
import { contractRoutes } from "./contracts.ts";
import { recordRoutes } from "./records.ts";
import { leaveRoutes } from "./leave.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MAX_SHIFT_MINUTES = 24 * 60;
const MAX_NOTE_LENGTH = 500;
// The timecard has three In/Out rows per day, like the spreadsheet. Older data may have a few more.
const MAX_ENTRIES_PER_DAY = 6;
const LOCKED_STATUSES = ["submitted", "approved"];

type Entry = typeof timeEntries.$inferSelect;
type Employee = typeof employees.$inferSelect;
type WeeklyTimecard = typeof weeklyTimecards.$inferSelect;

function timeZoneOf(req: Request) {
  const tz = req.headers.get("x-timezone");
  return isValidTimeZone(tz) ? (tz as string) : "UTC";
}

function requireWeek(value: unknown) {
  if (typeof value !== "string" || !isWeekStart(value)) throw new HttpError(400, "Choose a valid week (starting on a Sunday).");
  return value;
}

function requirePayroll(value: unknown) {
  if (typeof value !== "string" || !isPayrollDate(value)) throw new HttpError(400, "Choose a valid payroll date.");
  return value;
}

function parseInstant(value: unknown, label: string) {
  const date = typeof value === "string" ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw new HttpError(400, `Enter a valid ${label}.`);
  return date;
}

function cleanNote(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, MAX_NOTE_LENGTH) : "";
}

const publicEmployee = (person: Employee) => ({
  id: person.id,
  email: person.email,
  fullName: person.fullName,
  annualSalary: person.annualSalary,
  fte: person.fte,
  hourlyRate: person.hourlyRate,
  active: person.active,
  nonExempt: person.nonExempt,
  // Added by an administrator but not invited yet, so they can't sign in to submit their own timecard.
  notInvited: person.id.startsWith("pending:"),
});

/** Exempt staff don't keep timecards, so their hours can't be entered or submitted. */
function assertNonExempt(person: Employee, actingForOther: boolean) {
  if (!person.nonExempt) {
    throw new HttpError(
      409,
      actingForOther
        ? "This employee is exempt, so they don't keep timecards. Mark them non-exempt on the Employees tab first."
        : "Your position is exempt, so you don't need to enter timecards.",
    );
  }
}

async function findSelf(user: AuthUser) {
  const [person] = await db.select().from(employees).where(eq(employees.id, user.id));
  if (!person) throw new HttpError(404, "Your employee record wasn't found.");
  return person;
}

/** The employee whose timecard a request is about: yourself, or anyone if you're an administrator. */
async function resolveEmployee(user: AuthUser, requestedId: unknown) {
  const id = typeof requestedId === "string" && requestedId ? requestedId : user.id;
  if (id !== user.id) requireAdmin(user);
  const [person] = await db.select().from(employees).where(eq(employees.id, id));
  if (!person) throw new HttpError(404, "That staff member wasn't found.");
  return person;
}

async function getWeeklyTimecard(employeeId: string, weekStart: string) {
  const [card] = await db
    .select()
    .from(weeklyTimecards)
    .where(and(eq(weeklyTimecards.employeeId, employeeId), eq(weeklyTimecards.weekStart, weekStart)));
  return card ?? null;
}

async function assertWeekOpen(employeeId: string, workDate: string) {
  const card = await getWeeklyTimecard(employeeId, weekStartFor(workDate));
  if (card && LOCKED_STATUSES.includes(card.status)) {
    throw new HttpError(
      409,
      card.status === "approved"
        ? "This week's timecard has been approved and can no longer be changed."
        : "This week's timecard has been submitted. Withdraw it before making changes.",
    );
  }
}

async function getOpenEntry(employeeId: string) {
  const [entry] = await db
    .select()
    .from(timeEntries)
    .where(and(eq(timeEntries.employeeId, employeeId), isNull(timeEntries.clockOut)))
    .limit(1);
  return entry ?? null;
}

async function entriesBetween(employeeIds: string[] | null, from: string, to: string) {
  return db
    .select()
    .from(timeEntries)
    .where(
      and(
        employeeIds ? inArray(timeEntries.employeeId, employeeIds) : undefined,
        gte(timeEntries.workDate, from),
        lte(timeEntries.workDate, to),
      ),
    )
    .orderBy(asc(timeEntries.clockIn));
}

async function holidaysBetween(from: string, to: string) {
  return db
    .select()
    .from(holidays)
    .where(and(gte(holidays.day, from), lte(holidays.day, to)))
    .orderBy(asc(holidays.day));
}

const sumMinutes = (entries: Entry[]) => entries.reduce((sum, e) => sum + entryMinutes(e), 0);

/** Hours and status for each week of a payroll, for one employee. */
async function payrollFor(person: Employee, payDate: string) {
  const weeks = weeksForPayroll(payDate);
  // One query at a time: see the note in netlify/functions/employees.ts.
  const entries = await entriesBetween([person.id], weeks[0], weekEnd(weeks[weeks.length - 1]));
  const cards = await db
    .select()
    .from(weeklyTimecards)
    .where(and(eq(weeklyTimecards.employeeId, person.id), inArray(weeklyTimecards.weekStart, weeks)));
  return {
    payDate,
    cutoff: payrollCutoff(payDate),
    weeks: weeks.map((start) => {
      const mine = entries.filter((e) => e.workDate >= start && e.workDate <= weekEnd(start));
      return {
        weekStart: start,
        weekEnd: weekEnd(start),
        minutes: sumMinutes(mine),
        timecard: cards.find((c) => c.weekStart === start) ?? null,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Timecard routes (employees, and administrators acting on a staff member)
// ---------------------------------------------------------------------------

async function getMe(user: AuthUser) {
  const [person] = await db.select().from(employees).where(eq(employees.id, user.id));
  return json({ user, employee: person ? publicEmployee(person) : null, openEntry: await getOpenEntry(user.id) });
}

async function getWeek(user: AuthUser, url: URL) {
  const weekStart = requireWeek(url.searchParams.get("start"));
  const person = await resolveEmployee(user, url.searchParams.get("employee"));
  const end = weekEnd(weekStart);
  const entries = await entriesBetween([person.id], weekStart, end);
  const timecard = await getWeeklyTimecard(person.id, weekStart);
  const days = await holidaysBetween(weekStart, end);
  const payroll = await payrollFor(person, payrollForWeek(weekStart));
  return json({ employee: publicEmployee(person), weekStart, weekEnd: end, entries, timecard, holidays: days, payroll });
}

type IncomingEntry = { id: number | null; workDate: string; clockIn: Date; clockOut: Date; note: string };

/**
 * Saves a whole week of In/Out times at once, the way the spreadsheet is filled in.
 * Entries in the week that aren't sent are deleted. A shift you're currently clocked in to is left alone.
 */
async function saveWeek(user: AuthUser, req: Request) {
  const body = await readBody(req);
  const weekStart = requireWeek(body.weekStart);
  const end = weekEnd(weekStart);
  const person = await resolveEmployee(user, body.employeeId);
  const actingForOther = person.id !== user.id;
  assertNonExempt(person, actingForOther);
  const tz = timeZoneOf(req);
  const today = localDate(new Date(), tz);

  if (!user.isAdmin) await assertWeekOpen(person.id, weekStart);
  if (!Array.isArray(body.entries) || body.entries.length > 7 * MAX_ENTRIES_PER_DAY) {
    throw new HttpError(400, "Send the week's times as a list.");
  }

  const existing = await entriesBetween([person.id], addDays(weekStart, -1), addDays(end, 1));
  const inWeek = existing.filter((e) => e.workDate >= weekStart && e.workDate <= end);
  const open = existing.find((e) => !e.clockOut) ?? null;
  const editable = new Map(inWeek.filter((e) => e.clockOut).map((e) => [e.id, e]));

  const incoming: IncomingEntry[] = body.entries.map((raw: any) => {
    const workDate = typeof raw?.workDate === "string" && parseDate(raw.workDate) ? raw.workDate : null;
    if (!workDate || workDate < weekStart || workDate > end) throw new HttpError(400, "Every time must be inside this week.");
    if (workDate > today) throw new HttpError(400, "You can't enter time for a day that hasn't happened yet.");
    const clockIn = parseInstant(raw.clockIn, "In time");
    const clockOut = parseInstant(raw.clockOut, "Out time");
    const minutes = (clockOut.getTime() - clockIn.getTime()) / 60000;
    if (minutes <= 0) throw new HttpError(400, `On ${workDate}, an Out time is before its In time.`);
    if (minutes > MAX_SHIFT_MINUTES) throw new HttpError(400, "A single In/Out can't be longer than 24 hours.");
    if (localDate(clockIn, tz) !== workDate) throw new HttpError(400, "An In time doesn't match its day.");
    const id = Number.isInteger(raw.id) && editable.has(raw.id) ? (raw.id as number) : null;
    if (id && editable.get(id)!.breakMinutes >= minutes) throw new HttpError(400, `On ${workDate}, a break is longer than the time worked.`);
    return { id, workDate, clockIn, clockOut, note: raw.note !== undefined ? cleanNote(raw.note) : (id ? editable.get(id)!.note : "") };
  });

  const ids = incoming.map((e) => e.id).filter(Boolean);
  if (new Set(ids).size !== ids.length) throw new HttpError(400, "The same time was sent twice.");

  // Per-day limit and overlaps, including the open shift and neighbouring days in other weeks.
  const perDay = new Map<string, number>();
  for (const e of incoming) perDay.set(e.workDate, (perDay.get(e.workDate) ?? 0) + 1);
  if (open && open.workDate >= weekStart && open.workDate <= end) perDay.set(open.workDate, (perDay.get(open.workDate) ?? 0) + 1);
  if ([...perDay.values()].some((n) => n > MAX_ENTRIES_PER_DAY)) throw new HttpError(400, "That's too many In/Out times for one day.");

  const others = existing.filter((e) => !editable.has(e.id));
  const intervals = [
    ...incoming.map((e) => ({ start: e.clockIn.getTime(), end: e.clockOut.getTime(), day: e.workDate })),
    ...others.map((e) => ({ start: e.clockIn.getTime(), end: e.clockOut ? e.clockOut.getTime() : Date.now(), day: e.workDate })),
  ].sort((a, b) => a.start - b.start);
  for (let i = 1; i < intervals.length; i++) {
    if (intervals[i].start < intervals[i - 1].end) {
      throw new HttpError(409, `Two of the times on ${intervals[i].day} overlap.`);
    }
  }

  const now = new Date();
  const editedBy = actingForOther ? user.email : null;
  await db.transaction(async (tx) => {
    const keep = new Set(ids);
    const removed = [...editable.keys()].filter((id) => !keep.has(id));
    if (removed.length) await tx.delete(timeEntries).where(inArray(timeEntries.id, removed));
    for (const e of incoming) {
      if (e.id) {
        const before = editable.get(e.id)!;
        const changed =
          before.clockIn.getTime() !== e.clockIn.getTime() ||
          before.clockOut!.getTime() !== e.clockOut.getTime() ||
          before.workDate !== e.workDate ||
          before.note !== e.note;
        if (!changed) continue;
        await tx
          .update(timeEntries)
          .set({
            workDate: e.workDate,
            clockIn: e.clockIn,
            clockOut: e.clockOut,
            note: e.note,
            editedBy: editedBy ?? before.editedBy,
            updatedAt: now,
          })
          .where(eq(timeEntries.id, e.id));
      } else {
        await tx.insert(timeEntries).values({
          employeeId: person.id,
          workDate: e.workDate,
          clockIn: e.clockIn,
          clockOut: e.clockOut,
          note: e.note,
          source: "manual",
          editedBy,
        });
      }
    }
  });

  return json({ ok: true });
}

async function clockIn(user: AuthUser, req: Request) {
  assertNonExempt(await findSelf(user), false);
  if (await getOpenEntry(user.id)) throw new HttpError(409, "You're already clocked in.");
  const now = new Date();
  const workDate = localDate(now, timeZoneOf(req));
  await assertWeekOpen(user.id, workDate);
  const today = await entriesBetween([user.id], workDate, workDate);
  if (today.length >= MAX_ENTRIES_PER_DAY) throw new HttpError(409, "That's too many In/Out times for one day.");
  const [entry] = await db
    .insert(timeEntries)
    .values({ employeeId: user.id, workDate, clockIn: now, source: "clock" })
    .returning();
  return json(entry, 201);
}

async function clockOut(user: AuthUser) {
  const open = await getOpenEntry(user.id);
  if (!open) throw new HttpError(409, "You're not clocked in.");
  const now = new Date();
  if ((now.getTime() - open.clockIn.getTime()) / 60000 > MAX_SHIFT_MINUTES) {
    throw new HttpError(409, "This shift is over 24 hours. Ask the school office to correct it.");
  }
  const [entry] = await db
    .update(timeEntries)
    .set({ clockOut: now, updatedAt: now })
    .where(eq(timeEntries.id, open.id))
    .returning();
  return json(entry);
}

async function submitWeek(user: AuthUser, req: Request) {
  const body = await readBody(req);
  const weekStart = requireWeek(body.weekStart);
  assertNonExempt(await findSelf(user), false);
  if (weekStart > localDate(new Date(), timeZoneOf(req))) throw new HttpError(400, "This week hasn't started yet.");
  const entries = await entriesBetween([user.id], weekStart, weekEnd(weekStart));
  if (entries.some((e) => !e.clockOut)) throw new HttpError(400, "Clock out before submitting this week's timecard.");

  const existing = await getWeeklyTimecard(user.id, weekStart);
  if (existing?.status === "approved") throw new HttpError(409, "This timecard is already approved.");
  if (existing?.status === "submitted") throw new HttpError(409, "This timecard is already submitted.");

  const [card] = await db
    .insert(weeklyTimecards)
    .values({ employeeId: user.id, weekStart, status: "submitted" })
    .onConflictDoUpdate({
      target: [weeklyTimecards.employeeId, weeklyTimecards.weekStart],
      set: { status: "submitted", submittedAt: new Date(), reviewedAt: null, reviewedBy: null, reviewNote: "" },
    })
    .returning();
  return json(card);
}

async function withdrawWeek(user: AuthUser, req: Request) {
  const body = await readBody(req);
  const weekStart = requireWeek(body.weekStart);
  const card = await getWeeklyTimecard(user.id, weekStart);
  if (!card || card.status !== "submitted") throw new HttpError(409, "Only a submitted timecard can be withdrawn.");
  await db.delete(weeklyTimecards).where(eq(weeklyTimecards.id, card.id));
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Administrator routes
// ---------------------------------------------------------------------------

async function payrollRows(payDate: string) {
  const weeks = weeksForPayroll(payDate);
  const last = weekEnd(weeks[weeks.length - 1]);
  const staff = await db.select().from(employees).orderBy(asc(employees.fullName), asc(employees.email));
  const entries = await entriesBetween(null, weeks[0], last);
  const cards = await db.select().from(weeklyTimecards).where(inArray(weeklyTimecards.weekStart, weeks));
  const openNow = await db.select({ employeeId: timeEntries.employeeId }).from(timeEntries).where(isNull(timeEntries.clockOut));
  const openSet = new Set(openNow.map((r) => r.employeeId));
  // Exempt staff (such as the administrator) don't keep timecards and are left off payroll.
  const payrollStaff = staff.filter((person) => person.nonExempt);
  const included = new Set(payrollStaff.map((person) => person.id));
  const payrollEntries = entries.filter((e) => included.has(e.employeeId));
  const rows = payrollStaff.flatMap((person) => {
    const mine = payrollEntries.filter((e) => e.employeeId === person.id);
    // Inactive staff only appear for payrolls they have hours in; pending (not yet invited) staff
    // appear so their pay setup can be checked.
    if (!person.active && !mine.length) return [];
    return [{
      employee: publicEmployee(person),
      clockedIn: openSet.has(person.id),
      entryCount: mine.length,
      weeks: weeks.map((start) => {
        const inWeek = mine.filter((e) => e.workDate >= start && e.workDate <= weekEnd(start));
        return {
          weekStart: start,
          weekEnd: weekEnd(start),
          minutes: sumMinutes(inWeek),
          entryCount: inWeek.length,
          timecard: cards.find((c) => c.employeeId === person.id && c.weekStart === start) ?? null,
        };
      }),
    }];
  });
  return { weeks, rows, entries: payrollEntries, staff: payrollStaff };
}

async function adminPayroll(url: URL) {
  const payDate = requirePayroll(url.searchParams.get("date"));
  const { weeks, rows } = await payrollRows(payDate);
  return json({
    payDate,
    cutoff: payrollCutoff(payDate),
    weeks: weeks.map((start) => ({ weekStart: start, weekEnd: weekEnd(start) })),
    rows,
  });
}

async function adminReview(user: AuthUser, req: Request) {
  const body = await readBody(req);
  const weekStart = requireWeek(body.weekStart);
  const employeeId = String(body.employeeId ?? "");
  const action = body.action;
  if (action !== "approve" && action !== "return") throw new HttpError(400, "Choose approve or return.");

  const [person] = await db.select().from(employees).where(eq(employees.id, employeeId));
  if (!person) throw new HttpError(404, "That staff member wasn't found.");
  const card = await getWeeklyTimecard(employeeId, weekStart);
  if (action === "return" && !card) throw new HttpError(409, "This week's timecard hasn't been submitted yet.");
  // Administrators can approve a week they filled in themselves (e.g. for staff who haven't been
  // invited), so a week doesn't have to be submitted first.
  if (action === "approve") {
    if (card?.status === "approved") throw new HttpError(409, "This timecard is already approved.");
    assertNonExempt(person, true);
    if (weekStart > localDate(new Date(), timeZoneOf(req))) throw new HttpError(400, "This week hasn't started yet.");
  }
  if (action === "return" && card!.status === "returned") throw new HttpError(409, "This timecard was already returned.");
  if (action === "approve") {
    const open = await getOpenEntry(employeeId);
    if (open && open.workDate >= weekStart && open.workDate <= weekEnd(weekStart)) {
      throw new HttpError(409, "This staff member is still clocked in for this week.");
    }
  }

  const review = {
    status: action === "approve" ? "approved" : "returned",
    reviewedAt: new Date(),
    reviewedBy: user.email,
    reviewNote: cleanNote(body.note),
  };
  const [updated] = card
    ? await db.update(weeklyTimecards).set(review).where(eq(weeklyTimecards.id, card.id)).returning()
    : await db
        .insert(weeklyTimecards)
        .values({ employeeId, weekStart, ...review })
        .onConflictDoUpdate({ target: [weeklyTimecards.employeeId, weeklyTimecards.weekStart], set: review })
        .returning();
  return json(updated);
}

async function listHolidays(url: URL) {
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (from && to && parseDate(from) && parseDate(to)) return json(await holidaysBetween(from, to));
  return json(await db.select().from(holidays).orderBy(asc(holidays.day)));
}

async function addHoliday(req: Request) {
  const body = await readBody(req);
  const day = typeof body.day === "string" && parseDate(body.day) ? body.day : null;
  if (!day) throw new HttpError(400, "Choose a date.");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
  if (!name) throw new HttpError(400, "Give the day off a name, like “Thanksgiving”.");
  const [row] = await db
    .insert(holidays)
    .values({ day, name, regular: body.regular ? 1 : 0 })
    .onConflictDoUpdate({ target: holidays.day, set: { name, regular: body.regular ? 1 : 0 } })
    .returning();
  return json(row, 201);
}

/** Adds (or renames) many holidays at once, e.g. from an imported Excel sheet. */
async function importHolidays(req: Request) {
  const body = await readBody(req);
  if (!Array.isArray(body.holidays) || !body.holidays.length) throw new HttpError(400, "There are no dates to import.");
  if (body.holidays.length > 500) throw new HttpError(400, "Import up to 500 dates at a time.");
  const rows = new Map<string, { day: string; name: string; regular: number }>();
  for (const raw of body.holidays) {
    const day = typeof raw?.day === "string" && parseDate(raw.day) ? raw.day : null;
    const name = typeof raw?.name === "string" ? raw.name.trim().slice(0, 100) : "";
    if (!day) throw new HttpError(400, "One of the dates isn't valid.");
    if (!name) throw new HttpError(400, `The date ${day} needs a name.`);
    rows.set(day, { day, name, regular: raw.regular ? 1 : 0 });
  }
  const values = [...rows.values()];
  const existing = await db.select({ day: holidays.day }).from(holidays).where(inArray(holidays.day, values.map((v) => v.day)));
  await db
    .insert(holidays)
    .values(values)
    .onConflictDoUpdate({ target: holidays.day, set: { name: sql`excluded.name`, regular: sql`excluded.regular` } });
  return json({ added: values.length - existing.length, updated: existing.length });
}

async function deleteHoliday(id: number) {
  await db.delete(holidays).where(eq(holidays.id, id));
  return json({ ok: true });
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  // Neutralise spreadsheet formulas and quote everything.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

const money = (n: number | null) => (n === null ? "" : n.toFixed(2));
const hours = (n: number) => n.toFixed(2);

function payrollStatus(cards: (WeeklyTimecard | null)[]) {
  if (cards.every((c) => c?.status === "approved")) return "approved";
  if (cards.some((c) => c?.status === "submitted")) return "needs review";
  if (cards.some((c) => c?.status === "returned")) return "returned";
  return cards.some(Boolean) ? "partly submitted" : "not submitted";
}

async function adminExport(req: Request, url: URL) {
  const payDate = requirePayroll(url.searchParams.get("date"));
  const tz = isValidTimeZone(url.searchParams.get("tz")) ? url.searchParams.get("tz")! : timeZoneOf(req);
  const { weeks, rows, entries, staff } = await payrollRows(payDate);
  const timeFmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  const byId = new Map(staff.map((s) => [s.id, s]));

  const lines: string[][] = [
    [`Payroll ${payDate}`, `Weeks ${weeks[0]} to ${weekEnd(weeks[weeks.length - 1])}`],
    [],
    [
      "Employee",
      "Email",
      ...weeks.map((w, i) => `Week ${i + 1} (${w}) hours`),
      "Total hours",
      ...weeks.map((_, i) => `OT wk${i + 1}`),
      "Total regular hours worked",
      "Overtime hours @ 1.5",
      "Annual salary",
      "FTE",
      "Hourly rate",
      "Regular pay",
      "Overtime pay",
      "Total gross",
      "Timecard status",
    ],
  ];
  for (const row of rows) {
    if (!row.entryCount && !row.employee.annualSalary) continue;
    const t = payrollTotals(row.weeks.map((w) => w.minutes), row.employee);
    lines.push([
      row.employee.fullName ?? "",
      row.employee.email,
      ...t.weekHours.map(hours),
      hours(t.totalHours),
      ...t.overtimeByWeek.map(hours),
      hours(t.regularHours),
      hours(t.overtimeHours),
      money(t.annualSalary),
      String(t.fte),
      money(t.hourlyRate),
      money(t.regularPay),
      money(t.overtimePay),
      money(t.grossPay),
      payrollStatus(row.weeks.map((w) => w.timecard)),
    ]);
  }

  lines.push([]);
  lines.push(["Employee", "Email", "Week of", "Date", "In", "Out", "Hours", "Note", "Entry type"]);
  for (const e of entries) {
    const person = byId.get(e.employeeId);
    lines.push([
      person?.fullName ?? "",
      person?.email ?? "",
      weekStartFor(e.workDate),
      e.workDate,
      timeFmt.format(e.clockIn),
      e.clockOut ? timeFmt.format(e.clockOut) : "(still clocked in)",
      hours(entryMinutes(e) / 60),
      e.note,
      e.source === "manual" ? "Typed in" : "Clock",
    ]);
  }

  const csv = lines.map((row) => row.map(csvCell).join(",")).join("\r\n");
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="payroll-${payDate}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

export default async (req: Request, _context: Context) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = req.method;

  try {
    const user = await authenticate(req, path === "/api/me");
    await upsertEmployee(user);

    if (path === "/api/me" && method === "GET") return await getMe(user);
    if (path === "/api/week" && method === "GET") return await getWeek(user, url);
    if (path === "/api/week" && method === "PUT") return await saveWeek(user, req);
    if (path === "/api/week/submit" && method === "POST") return await submitWeek(user, req);
    if (path === "/api/week/withdraw" && method === "POST") return await withdrawWeek(user, req);
    if (path === "/api/clock/in" && method === "POST") return await clockIn(user, req);
    if (path === "/api/clock/out" && method === "POST") return await clockOut(user);
    if (path === "/api/holidays" && method === "GET") return await listHolidays(url);

    const leave = await leaveRoutes(user, req, url, path);
    if (leave) return leave;
    const contract = await contractRoutes(user, req, url, path);
    if (contract) return contract;
    const record = await recordRoutes(user, req, url, path);
    if (record) return record;

    if (path.startsWith("/api/admin/")) {
      requireAdmin(user);
      if (path === "/api/admin/payroll" && method === "GET") return await adminPayroll(url);
      if (path === "/api/admin/review" && method === "POST") return await adminReview(user, req);
      if (path === "/api/admin/export" && method === "GET") return await adminExport(req, url);
      if (path === "/api/admin/holidays" && method === "POST") return await addHoliday(req);
      if (path === "/api/admin/holidays/import" && method === "POST") return await importHolidays(req);
      const holidayMatch = /^\/api\/admin\/holidays\/(\d+)$/.exec(path);
      if (holidayMatch && method === "DELETE") return await deleteHoliday(Number(holidayMatch[1]));
    }

    return json({ error: "Not found" }, 404);
  } catch (error) {
    return handleError(error);
  }
};

export const config: Config = {
  path: "/api/*",
};
