// Leave, approvals, substitute coverage and leave rules. Tables are in supabase/migrations.
// The database connection bypasses row-level security, so every route here checks who is asking.
// Queries run one at a time on purpose (see netlify/functions/employees.ts).
import { sql, type SQL } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { type AuthUser, HttpError, json, readBody, requireAdmin } from "../shared/auth.ts";

export const rows = async <T = any>(query: SQL) => Array.from((await db.execute(query)) as any) as T[];

export function day(value: unknown, label: string) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)) return value;
  }
  throw new HttpError(400, `Enter a valid ${label}.`);
}
export function range(body: Record<string, any>) {
  const start = day(body.startDate, "start date");
  const end = day(body.endDate || body.startDate, "end date");
  if (end < start) throw new HttpError(400, "The end date is before the start date.");
  return { start, end };
}
export function number(value: unknown, label: string, min: number, max: number) {
  const n = value === "" || value === null || value === undefined ? NaN : Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${label} must be between ${min} and ${max}.`);
  return n;
}
export const text = (value: unknown, max = 500) => (typeof value === "string" ? value.trim().slice(0, max) : "");

const absenceColumns = sql`a.id, a.employee_id as "employeeId", coalesce(e.full_name, e.email) as "employeeName",
  a.leave_type_code as "type", t.name as "typeName", a.start_date::text as "startDate", a.end_date::text as "endDate",
  a.hours::float8 as hours, a.status, a.note, a.approved_by as "reviewedBy"`;
const absenceFrom = sql`from absences a join employees e on e.id = a.employee_id join leave_types t on t.code = a.leave_type_code`;

const leaveTypes = () => rows(sql`select code, name, help_text as "helpText", paid, balance,
  limit_amount::float8 as "limitAmount", limit_unit as "limitUnit", limit_period as "limitPeriod", active
  from leave_types order by sort_order`);
const schoolYears = () => rows(sql`select id, name, start_date::text as "startDate", end_date::text as "endDate",
  hours_per_day::float8 as "hoursPerDay", sick_hours::float8 as "sickHours", personal_hours::float8 as "personalHours",
  carryover_rate::float8 as "carryoverRate", sick_round::float8 as "sickRound", personal_round::float8 as "personalRound"
  from school_years order by start_date desc`);

export async function pickYear(url: URL) {
  const years = await schoolYears();
  const today = new Date().toISOString().slice(0, 10);
  const year = years.find((y) => String(y.id) === url.searchParams.get("year"))
    ?? years.find((y) => y.startDate <= today && today <= y.endDate) ?? years[0];
  if (!year) throw new HttpError(409, "No school year is set up yet.");
  return { years, year };
}

const balancesFor = (yearId: number) => sql`select employee_id as "employeeId",
  sick_allowed::float8 as "sickAllowed", personal_allowed::float8 as "personalAllowed",
  sick_used::float8 as "sickUsed", personal_used::float8 as "personalUsed",
  sick_balance::float8 as "sickBalance", personal_balance::float8 as "personalBalance"
  from leave_balance_summary where school_year_id = ${yearId}`;

async function insertAbsence(employeeId: string, body: Record<string, any>, approver: string | null) {
  const { start, end } = range(body);
  const hours = number(body.hours, "Hours", 0.25, 2000);
  const [type] = await rows(sql`select code from leave_types where code = ${text(body.type, 40)} and active`);
  if (!type) throw new HttpError(400, "Choose a leave type.");
  await db.execute(sql`insert into absences (employee_id, leave_type_code, start_date, end_date, hours, note, status, approved_by, approved_at)
    values (${employeeId}, ${type.code}, ${start}, ${end}, ${hours}, ${text(body.note)},
      ${approver ? "approved" : "pending"}, ${approver}, ${approver ? sql`now()` : sql`null`})`);
}

// ---- Staff -----------------------------------------------------------------

async function myLeave(user: AuthUser, url: URL) {
  const { years, year } = await pickYear(url);
  const [balance] = await rows(sql`${balancesFor(year.id)} and employee_id = ${user.id}`);
  const requests = await rows(sql`select ${absenceColumns} ${absenceFrom}
    where a.employee_id = ${user.id} and a.start_date between ${year.startDate} and ${year.endDate}
    order by a.start_date desc, a.id desc`);
  return json({ years, year, balance: balance ?? null, types: await leaveTypes(), requests });
}

// ---- Administrators --------------------------------------------------------

async function overview(url: URL) {
  const { years, year } = await pickYear(url);
  const staff = await rows(sql`select e.id, coalesce(e.full_name, e.email) as name,
      coalesce(b.leave_fte, e.fte)::float8 as "leaveFte", coalesce(b.months_worked, 12)::float8 as "monthsWorked",
      coalesce(b.prior_sick_unused, 0)::float8 as "priorSickUnused", coalesce(b.sick_adjustment, 0)::float8 as "sickAdjustment",
      coalesce(b.personal_adjustment, 0)::float8 as "personalAdjustment", coalesce(b.adjustment_reason, '') as "adjustmentReason",
      coalesce(b.approved_by, '') as "approvedBy", (b.employee_id is not null) as "isSetUp"
    from employees e left join leave_balances b on b.employee_id = e.id and b.school_year_id = ${year.id}
    where e.active order by 2`);
  const balances = await rows(balancesFor(year.id));
  const absences = await rows(sql`select ${absenceColumns} ${absenceFrom}
    where a.status = 'pending' or a.start_date between ${year.startDate} and ${year.endDate}
    order by a.start_date desc, a.id desc`);
  const substitutes = await rows(sql`select id, name, coalesce(email, '') as email, coalesce(phone, '') as phone, paid, active
    from substitutes order by name`);
  const coverage = await rows(sql`select s.id, s.absence_id as "absenceId", s.substitute_id as "substituteId", u.name as "substituteName",
      u.paid as "isPayable", s.start_date::text as "startDate", s.end_date::text as "endDate", s.hours::float8 as hours,
      s.description, s.confirmed_by as "confirmedBy", s.paid_on::text as "paidOn"
    from substitute_assignments s join substitutes u on u.id = s.substitute_id
    where s.paid_on is null or s.start_date between ${year.startDate} and ${year.endDate}
    order by s.start_date desc, s.id desc`);
  const byId = new Map(balances.map((b) => [b.employeeId, b]));
  return json({
    years, year, types: await leaveTypes(), absences, substitutes, coverage,
    staff: staff.map((s) => ({ ...s, balance: byId.get(s.id) ?? null })),
  });
}

async function review(user: AuthUser, id: number, req: Request) {
  const { status } = await readBody(req);
  if (status !== "approved" && status !== "denied") throw new HttpError(400, "Choose approve or deny.");
  const done = await rows(sql`update absences set status = ${status}, approved_by = ${user.email}, approved_at = now()
    where id = ${id} returning id`);
  if (!done.length) throw new HttpError(404, "That request wasn't found.");
}

async function saveBalance(req: Request) {
  const body = await readBody(req);
  const adjustSick = number(body.sickAdjustment || 0, "Sick adjustment", -1000, 1000);
  const adjustPersonal = number(body.personalAdjustment || 0, "Personal adjustment", -1000, 1000);
  const reason = text(body.adjustmentReason);
  const approvedBy = text(body.approvedBy, 120);
  if ((adjustSick || adjustPersonal) && (!reason || !approvedBy)) throw new HttpError(400, "Give a reason and who approved the adjustment.");
  await db.execute(sql`insert into leave_balances (employee_id, school_year_id, leave_fte, months_worked, prior_sick_unused,
      sick_adjustment, personal_adjustment, adjustment_reason, approved_by)
    values (${text(body.employeeId, 100)}, ${number(body.yearId, "School year", 1, 1e9)}, ${Math.round(number(body.leaveFte, "FTE", 0, 1.5) * 100) / 100},
      ${number(body.monthsWorked, "Months worked", 0, 12)}, ${number(body.priorSickUnused || 0, "Last year's sick hours", -2000, 2000)},
      ${adjustSick}, ${adjustPersonal}, ${reason}, ${approvedBy})
    on conflict (employee_id, school_year_id) do update set leave_fte = excluded.leave_fte, months_worked = excluded.months_worked,
      prior_sick_unused = excluded.prior_sick_unused, sick_adjustment = excluded.sick_adjustment,
      personal_adjustment = excluded.personal_adjustment, adjustment_reason = excluded.adjustment_reason, approved_by = excluded.approved_by`);
}

async function saveSubstitute(req: Request, id?: number) {
  const body = await readBody(req);
  const name = text(body.name, 120);
  if (!name) throw new HttpError(400, "Enter the substitute's name.");
  const email = text(body.email, 254), phone = text(body.phone, 40);
  const paid = body.paid !== false, active = body.active !== false;
  if (id) await db.execute(sql`update substitutes set name = ${name}, email = ${email}, phone = ${phone}, paid = ${paid}, active = ${active} where id = ${id}`);
  else await db.execute(sql`insert into substitutes (name, email, phone, paid, active) values (${name}, ${email}, ${phone}, ${paid}, ${active})`);
}

async function addCoverage(req: Request) {
  const body = await readBody(req);
  const { start, end } = range(body);
  const substitute = number(body.substituteId, "Substitute", 1, 1e9);
  const absence = body.absenceId ? number(body.absenceId, "Absence", 1, 1e9) : null;
  await db.execute(sql`insert into substitute_assignments (absence_id, substitute_id, start_date, end_date, hours, description)
    values (${absence}, ${substitute}, ${start}, ${end}, ${number(body.hours, "Hours", 0, 2000)}, ${text(body.description)})`);
}

async function payCoverage(req: Request) {
  const body = await readBody(req);
  const paidOn = day(body.paidOn, "pay date");
  const ids: number[] = Array.isArray(body.ids) ? body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
  if (!ids.length) throw new HttpError(400, "There's nothing to mark paid.");
  await db.execute(sql`update substitute_assignments set paid_on = ${paidOn}
    where confirmed_at is not null and paid_on is null and id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
}

async function saveType(req: Request, code: string) {
  const body = await readBody(req);
  const name = text(body.name, 60), help = text(body.helpText);
  if (!name || !help) throw new HttpError(400, "Enter a name and help text.");
  const limit = body.limitAmount === null || body.limitAmount === "" ? null : number(body.limitAmount, "Limit", 0, 1000);
  await db.execute(sql`update leave_types set name = ${name}, help_text = ${help}, limit_amount = ${limit}, active = ${body.active !== false}
    where code = ${code}`);
}

async function saveYear(req: Request, id?: number) {
  const body = await readBody(req);
  const { start, end } = range(body);
  if (end === start) throw new HttpError(400, "A school year needs different start and end dates.");
  const name = text(body.name, 20);
  if (!name) throw new HttpError(400, "Name the school year, such as 2027-28.");
  const values = [
    number(body.hoursPerDay, "Hours per day", 1, 24), number(body.sickHours, "Sick hours", 0, 1000),
    number(body.personalHours, "Personal hours", 0, 1000), number(body.carryoverRate, "Carryover", 0, 1),
    number(body.sickRound, "Sick rounding", 0.01, 8), number(body.personalRound, "Personal rounding", 0.01, 8),
  ];
  const [clash] = await rows(sql`select name from school_years where id <> ${id ?? 0}
    and (name = ${name} or (start_date <= ${end} and end_date >= ${start})) limit 1`);
  if (clash) throw new HttpError(409, `This overlaps the ${clash.name} school year.`);
  const [a, b, c, d, e, f] = values;
  if (id) await db.execute(sql`update school_years set name = ${name}, start_date = ${start}, end_date = ${end}, hours_per_day = ${a},
      sick_hours = ${b}, personal_hours = ${c}, carryover_rate = ${d}, sick_round = ${e}, personal_round = ${f} where id = ${id}`);
  else await db.execute(sql`insert into school_years (name, start_date, end_date, hours_per_day, sick_hours, personal_hours, carryover_rate, sick_round, personal_round)
      values (${name}, ${start}, ${end}, ${a}, ${b}, ${c}, ${d}, ${e}, ${f})`);
}

/** Handles /api/leave… and /api/admin/leave…; returns null for anything else. */
export async function leaveRoutes(user: AuthUser, req: Request, url: URL, path: string) {
  const method = req.method;
  const ok = () => json({ ok: true });
  let m: RegExpExecArray | null;

  if (path === "/api/leave" && method === "GET") return myLeave(user, url);
  if (path === "/api/leave" && method === "POST") { await insertAbsence(user.id, await readBody(req), null); return ok(); }
  if ((m = /^\/api\/leave\/(\d{1,9})$/.exec(path)) && method === "DELETE") {
    const done = await rows(sql`delete from absences where id = ${Number(m[1])} and employee_id = ${user.id} and status = 'pending' returning id`);
    if (!done.length) throw new HttpError(409, "Only your own pending requests can be cancelled.");
    return ok();
  }

  if (path !== "/api/admin/leave" && !path.startsWith("/api/admin/leave/")) return null;
  requireAdmin(user);
  const sub = path.slice("/api/admin/leave".length);

  if (!sub && method === "GET") return overview(url);
  if (sub === "/absences" && method === "POST") {
    const body = await readBody(req);
    await insertAbsence(text(body.employeeId, 100), body, user.email);
  } else if ((m = /^\/absences\/(\d{1,9})$/.exec(sub)) && method === "PATCH") await review(user, Number(m[1]), req);
  else if (m && method === "DELETE") await db.execute(sql`delete from absences where id = ${Number(m[1])}`);
  else if (sub === "/balances" && method === "PUT") await saveBalance(req);
  else if (sub === "/substitutes" && method === "POST") await saveSubstitute(req);
  else if ((m = /^\/substitutes\/(\d{1,9})$/.exec(sub)) && method === "PATCH") await saveSubstitute(req, Number(m[1]));
  else if (sub === "/coverage" && method === "POST") await addCoverage(req);
  else if (sub === "/coverage/pay" && method === "POST") await payCoverage(req);
  else if ((m = /^\/coverage\/(\d{1,9})\/confirm$/.exec(sub)) && method === "POST") {
    await db.execute(sql`update substitute_assignments set confirmed_by = ${user.email}, confirmed_at = now() where id = ${Number(m[1])} and confirmed_at is null`);
  } else if ((m = /^\/coverage\/(\d{1,9})$/.exec(sub)) && method === "DELETE") {
    const done = await rows(sql`delete from substitute_assignments where id = ${Number(m[1])} and paid_on is null returning id`);
    if (!done.length) throw new HttpError(409, "Paid entries are locked.");
  } else if ((m = /^\/types\/([a-z_]{1,40})$/.exec(sub)) && method === "PATCH") await saveType(req, m[1]);
  else if (sub === "/years" && method === "POST") await saveYear(req);
  else if ((m = /^\/years\/(\d{1,9})$/.exec(sub)) && method === "PATCH") await saveYear(req, Number(m[1]));
  else return null;
  return ok();
}
