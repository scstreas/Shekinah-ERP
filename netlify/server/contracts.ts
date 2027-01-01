// Contracts, FTE and salary. Administrators only. Tables are in supabase/migrations/0002_contracts.sql.
// The database connection bypasses row-level security, so requireAdmin below is the permission check.
// Queries run one at a time on purpose (see netlify/functions/employees.ts).
import { sql, type SQL } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { calculateContract, FTE_METHODS } from "../../src/lib/contracts.js";
import { type AuthUser, HttpError, json, readBody, requireAdmin } from "../shared/auth.ts";
import { day, number, pickYear, range, rows, text } from "./leave.ts";

const optional = (value: unknown, label: string, min: number, max: number) =>
  value === "" || value === null || value === undefined ? null : number(value, label, min, max);
const whole = (value: number | null, label: string) => {
  if (value !== null && !Number.isInteger(value)) throw new HttpError(400, `${label} must be a whole number.`);
  return value;
};
// Sent as text so the driver doesn't encode the JSON twice.
const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;

function amounts(value: unknown, label: string) {
  const list = Array.isArray(value) ? value : [];
  if (list.length > 30) throw new HttpError(400, `Too many ${label} entries.`);
  const out = list.map((item: any) => {
    const name = text(item?.name, 80);
    if (!name) throw new HttpError(400, `Name each ${label}.`);
    return { name, amount: Math.round(number(item?.amount, name, 0, 1_000_000) * 100) / 100 };
  });
  if (new Set(out.map((o) => o.name.toLowerCase())).size !== out.length) throw new HttpError(400, `Each ${label} needs a different name.`);
  return out;
}

const DEFAULT_RULES = { fullTimeHours: 40, fullTimePeriods: null, termDays: null, baseSalary: null, stepAmount: 0, maxSteps: null, lanes: [] };
async function rulesFor(yearId: number) {
  const [found] = await rows(sql`select full_time_hours::float8 as "fullTimeHours", full_time_periods::float8 as "fullTimePeriods",
    term_days as "termDays", base_salary::float8 as "baseSalary", step_amount::float8 as "stepAmount", max_steps as "maxSteps", lanes
    from salary_rules where school_year_id = ${yearId}`);
  return found ?? DEFAULT_RULES;
}

const columns = sql`c.id, c.employee_id as "employeeId", coalesce(e.full_name, e.email) as "employeeName", e.non_exempt as "nonExempt",
  c.school_year_id as "yearId", c.position, c.start_date::text as "startDate", c.end_date::text as "endDate",
  c.fte_method as "fteMethod", c.workload::float8 as workload, c.lane, c.experience_years as "experienceYears",
  c.agreed_salary::float8 as "agreedSalary", c.agreed_reason as "agreedReason", c.stipends, c.days_worked as "daysWorked",
  c.pay_count as "payCount", c.note, c.status, c.figures, c.signed_on::text as "signedOn", c.applied_at as "appliedAt"`;

async function overview(url: URL) {
  const { years, year } = await pickYear(url);
  const rules = await rulesFor(year.id);
  const staff = await rows(sql`select id, coalesce(full_name, email) as name from employees where active order by 2`);
  const contracts = await rows(sql`select ${columns} from contracts c join employees e on e.id = c.employee_id
    where c.school_year_id = ${year.id} order by (c.status = 'ended'), 3, c.id desc`);
  return json({
    years, year, rules, staff,
    // Drafts follow the current rules; offered and signed contracts keep their frozen figures.
    contracts: contracts.map((c) => ({ ...c, figures: c.figures ?? calculateContract(c, rules) })),
  });
}

async function saveRules(user: AuthUser, req: Request) {
  const body = await readBody(req);
  const values: [string, SQL | number | string | null][] = [
    ["full_time_hours", number(body.fullTimeHours, "Full-time hours", 1, 80)],
    ["full_time_periods", optional(body.fullTimePeriods, "Full teaching load", 0.25, 100)],
    ["term_days", whole(optional(body.termDays, "Days in the term", 1, 366), "Days in the term")],
    ["base_salary", optional(body.baseSalary, "Base salary", 0, 1_000_000)],
    ["step_amount", number(body.stepAmount || 0, "Step amount", 0, 100_000)],
    ["max_steps", whole(optional(body.maxSteps, "Maximum years", 0, 60), "Maximum years")],
    ["lanes", jsonb(amounts(body.lanes, "education level"))],
    ["updated_by", user.email],
  ];
  const names = values.map(([name]) => sql.identifier(name));
  await db.execute(sql`insert into salary_rules (school_year_id, ${sql.join(names, sql`, `)})
    values (${whole(number(body.yearId, "School year", 1, 1e9), "School year")}, ${sql.join(values.map(([, v]) => sql`${v}`), sql`, `)})
    on conflict (school_year_id) do update set ${sql.join(names.map((n) => sql`${n} = excluded.${n}`), sql`, `)}, updated_at = now()`);
}

async function saveContract(user: AuthUser, req: Request, id?: number) {
  const body = await readBody(req);
  const { start, end } = range(body);
  const position = text(body.position, 120);
  if (!position) throw new HttpError(400, "Enter the position.");
  const method = text(body.fteMethod, 10);
  if (!Object.hasOwn(FTE_METHODS, method)) throw new HttpError(400, "Choose how to work out FTE.");
  const values: [string, SQL | number | string | null][] = [
    ["position", position], ["start_date", start], ["end_date", end], ["fte_method", method],
    ["workload", number(body.workload, method === "manual" ? "FTE" : "Workload", 0.01, method === "manual" ? 1.5 : 100)],
    ["lane", text(body.lane, 80)],
    ["experience_years", whole(number(body.experienceYears || 0, "Years of experience", 0, 60), "Years of experience")],
    ["agreed_salary", optional(body.agreedSalary, "Agreed salary", 0, 1_000_000)],
    ["agreed_reason", text(body.agreedReason)],
    ["stipends", jsonb(amounts(body.stipends, "stipend"))],
    ["days_worked", whole(optional(body.daysWorked, "Days on duty", 1, 366), "Days on duty")],
    ["pay_count", whole(number(body.payCount, "Number of paychecks", 1, 26), "Number of paychecks")],
    ["note", text(body.note, 1000)], ["updated_by", user.email],
  ];
  if (id) {
    const done = await rows(sql`update contracts set ${sql.join(values.map(([n, v]) => sql`${sql.identifier(n)} = ${v}`), sql`, `)}, updated_at = now()
      where id = ${id} and status = 'draft' returning id`);
    if (!done.length) throw new HttpError(409, "Only a draft can be edited. Return the contract to draft first.");
    return;
  }
  const employeeId = text(body.employeeId, 100);
  const yearId = whole(number(body.yearId, "School year", 1, 1e9), "School year");
  const [person] = await rows(sql`select id from employees where id = ${employeeId} and active`);
  if (!person) throw new HttpError(400, "Choose an employee.");
  const done = await rows(sql`insert into contracts (employee_id, school_year_id, ${sql.join(values.map(([n]) => sql.identifier(n)), sql`, `)})
    values (${employeeId}, ${yearId}, ${sql.join(values.map(([, v]) => sql`${v}`), sql`, `)})
    on conflict (employee_id, school_year_id) where status <> 'ended' do nothing returning id`);
  if (!done.length) throw new HttpError(409, "This person already has a contract for this year. Edit it, or end it before adding another.");
}

/** Which statuses each step can start from. */
const STEPS: Record<string, string[]> = { draft: ["offered"], offered: ["draft"], signed: ["draft", "offered"], ended: ["offered", "signed"] };

async function setStatus(user: AuthUser, req: Request, id: number) {
  const body = await readBody(req);
  const status = text(body.status, 10);
  if (!Object.hasOwn(STEPS, status)) throw new HttpError(400, "Choose a valid step.");
  const signedOn = status === "signed" ? day(body.signedOn, "signature date") : null;
  await db.transaction(async (tx) => {
    const [contract] = Array.from((await tx.execute(sql`select ${columns} from contracts c join employees e on e.id = c.employee_id
      where c.id = ${id} for update of c`)) as any) as any[];
    if (!contract) throw new HttpError(404, "That contract wasn't found.");
    if (!STEPS[status].includes(contract.status)) throw new HttpError(409, `A contract that is ${contract.status} can't be marked ${status}.`);
    let figures = contract.figures;
    if (status === "draft") figures = null;
    else if (contract.status === "draft") {
      figures = calculateContract(contract, await rulesFor(contract.yearId));
      if (figures.missing.length) throw new HttpError(400, `${figures.missing.join(". ")}.`);
    }
    await tx.execute(sql`update contracts set status = ${status}, figures = ${figures ? jsonb(figures) : null},
      signed_on = ${status === "ended" ? contract.signedOn : signedOn}, updated_by = ${user.email}, updated_at = now() where id = ${id}`);
  });
}

/** Copies a signed contract's salary (with stipends) and FTE to the employee record that payroll reads. */
async function applyToPayroll(user: AuthUser, id: number) {
  await db.transaction(async (tx) => {
    const [contract] = Array.from((await tx.execute(sql`select employee_id as "employeeId", status, figures from contracts where id = ${id} for update`)) as any) as any[];
    if (!contract) throw new HttpError(404, "That contract wasn't found.");
    if (contract.status !== "signed") throw new HttpError(409, "Record the signature before using a contract for payroll.");
    await tx.execute(sql`update employees set annual_salary = ${contract.figures.annualTotal}, fte = ${contract.figures.fte} where id = ${contract.employeeId}`);
    await tx.execute(sql`update contracts set applied_at = now(), applied_by = ${user.email} where id = ${id}`);
  });
}

/** Handles /api/admin/contracts…; returns null for anything else. */
export async function contractRoutes(user: AuthUser, req: Request, url: URL, path: string) {
  const base = "/api/admin/contracts";
  if (path !== base && !path.startsWith(`${base}/`)) return null;
  requireAdmin(user);
  const method = req.method, sub = path.slice(base.length);
  const match = /^\/(\d{1,9})(\/status|\/apply)?$/.exec(sub);
  const id = match ? Number(match[1]) : 0, action = match?.[2];

  if (!sub && method === "GET") return overview(url);
  if (!sub && method === "POST") await saveContract(user, req);
  else if (sub === "/rules" && method === "PUT") await saveRules(user, req);
  else if (match && !action && method === "PUT") await saveContract(user, req, id);
  else if (match && !action && method === "DELETE") {
    const done = await rows(sql`delete from contracts where id = ${id} and status = 'draft' returning id`);
    if (!done.length) throw new HttpError(409, "Only drafts can be deleted. End the contract instead.");
  } else if (action === "/status" && method === "POST") await setStatus(user, req, id);
  else if (action === "/apply" && method === "POST") await applyToPayroll(user, id);
  else return null;
  return json({ ok: true });
}
