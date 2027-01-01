// Contracts, FTE, salary, PDF agreements and electronic signatures.
// The database connection bypasses row-level security, so every route here checks who is asking:
// administrators manage contracts; staff can only read and sign their own, once offered.
// Queries run one at a time on purpose (see netlify/functions/employees.ts).
import { sql, type SQL } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { agreementValues, customizeTemplate, fillAgreement } from "../../src/lib/agreement.js";
import { assignedPeriods, calculateContract, FTE_METHODS, PAY_TYPES, PERIOD_TYPES, renewContract } from "../../src/lib/contracts.js";
import { agreementPdf, signedPdf } from "../shared/agreement-pdf.ts";
import { type AuthUser, HttpError, json, readBody, requireAdmin } from "../shared/auth.ts";
import { day, number, pickYear, range, rows, text } from "./leave.ts";
import { fileResponse, longText, optional, optionalDay, optionalId, readFile, run, type Runner, storeFile, storeUpload, whole } from "./records.ts";

// Sent as text so the driver doesn't encode the JSON twice.
const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;
type Values = [string, SQL | number | string | boolean | null][];
const names = (values: Values) => sql.join(values.map(([n]) => sql.identifier(n)), sql`, `);
const params = (values: Values) => sql.join(values.map(([, v]) => sql`${v}`), sql`, `);
const assign = (values: Values) => sql.join(values.map(([n, v]) => sql`${sql.identifier(n)} = ${v}`), sql`, `);
const schoolDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

function list<T extends { name: string }>(value: unknown, label: string, shape: (item: any, name: string) => Omit<T, "name">) {
  const items = Array.isArray(value) ? value : [];
  if (items.length > 30) throw new HttpError(400, `Too many ${label} entries.`);
  const out = items.map((item: any) => {
    const name = text(item?.name, 80);
    if (!name) throw new HttpError(400, `Name each ${label}.`);
    return { name, ...shape(item, name) } as T;
  });
  if (new Set(out.map((o) => o.name.toLowerCase())).size !== out.length) throw new HttpError(400, `Each ${label} needs a different name.`);
  return out;
}
const flat = (item: any, name: string) => ({ amount: Math.round(number(item.amount, name, 0, 1_000_000) * 100) / 100 });
const payItem = (item: any, name: string) => {
  const fte = optional(item.fte, `${name} FTE`, 0, 1);
  const hourly = item.rate !== undefined && item.rate !== null && item.rate !== "";
  return {
    ...(hourly
      ? { hours: number(item.hours, `${name} hours per week`, 0.1, 80), weeks: number(item.weeks, `${name} weeks`, 1, 53), rate: number(item.rate, `${name} hourly rate`, 0, 1000) }
      : flat(item, name)),
    ...(fte ? { fte } : {}),
    ...(item.oneTime === true && !hourly ? { oneTime: true } : {}),
  };
};
function customSections(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const entries = Object.entries(value).filter(([, words]) => typeof words === "string" && words.trim());
  if (entries.length > 40) throw new HttpError(400, "Too many customized sections.");
  return Object.fromEntries(entries.map(([heading, words]) => [text(heading, 200), longText(words, 20_000, heading)]));
}
const lane = (item: any, name: string) => ({
  ratio: number(item.ratio, `${name} ratio`, 0.1, 5), step: number(item.step || 0, `${name} yearly step`, 0, 100_000),
  aideAddOn: number(item.aideAddOn || 0, `${name} aide amount`, 0, 100_000),
});

// ---- Salary rules ----------------------------------------------------------

const DEFAULT_RULES = {
  fullTimeHours: 40, fullTimeHoursDay: 7, fullTimePeriods: 8, termDays: null, baseSalary: null, maxSteps: null, lanes: [], addOns: [],
  medicalAllowance: 0, medicalMinFte: 0.5, annualRaise: 0,
};
type Year = { id: number; name: string; startDate: string; endDate: string };
async function rulesFor(on: Runner, year: Year) {
  const [found] = await run(on, sql`select full_time_hours::float8 as "fullTimeHours", full_time_hours_day::float8 as "fullTimeHoursDay",
    full_time_periods::float8 as "fullTimePeriods", term_days as "termDays", base_salary::float8 as "baseSalary", max_steps as "maxSteps", lanes,
    add_ons as "addOns", medical_allowance::float8 as "medicalAllowance", medical_min_fte::float8 as "medicalMinFte",
    annual_raise::float8 as "annualRaise", contract_start::text as "contractStart", contract_end::text as "contractEnd"
    from salary_rules where school_year_id = ${year.id}`);
  const rules = found ?? DEFAULT_RULES;
  return { ...rules, contractStart: rules.contractStart ?? year.startDate, contractEnd: rules.contractEnd ?? year.endDate };
}
async function yearById(on: Runner, id: number): Promise<Year> {
  const [year] = await run(on, sql`select id, name, start_date::text as "startDate", end_date::text as "endDate" from school_years where id = ${id}`);
  if (!year) throw new HttpError(404, "That school year wasn't found.");
  return year;
}

async function saveRules(user: AuthUser, req: Request) {
  const body = await readBody(req);
  const start = optionalDay(body.contractStart, "first day"), end = optionalDay(body.contractEnd, "last day");
  if (start && end && end <= start) throw new HttpError(400, "Contracts must end after they start.");
  const yearId = (await yearById(db, number(body.yearId, "School year", 1, 1e9))).id;
  const values: Values = [
    ["full_time_hours", number(body.fullTimeHours, "Full-time hours per week", 1, 80)],
    ["full_time_hours_day", number(body.fullTimeHoursDay, "Full-time hours per day", 1, 24)],
    ["full_time_periods", number(body.fullTimePeriods, "Full-time periods", 1, 20)],
    ["term_days", whole(optional(body.termDays, "Days in the term", 1, 366), "Days in the term")],
    ["base_salary", optional(body.baseSalary, "Starting salary", 0, 1_000_000)],
    ["max_steps", whole(optional(body.maxSteps, "Most years counted", 0, 60), "Most years counted")],
    ["lanes", jsonb(list(body.lanes, "education level", lane))], ["add_ons", jsonb(list(body.addOns, "add-on", flat))],
    ["medical_allowance", number(body.medicalAllowance || 0, "Medical allowance", 0, 100_000)],
    ["medical_min_fte", number(body.medicalMinFte || 0, "FTE needed for the medical allowance", 0, 1)],
    ["annual_raise", number(body.annualRaise || 0, "Yearly increase", 0, 0.5)],
    ["contract_start", start], ["contract_end", end], ["updated_by", user.email],
  ];
  await db.execute(sql`insert into salary_rules (school_year_id, ${names(values)}) values (${yearId}, ${params(values)})
    on conflict (school_year_id) do update set ${sql.join(values.map(([n]) => sql`${sql.identifier(n)} = excluded.${sql.identifier(n)}`), sql`, `)}, updated_at = now()`);
}

// ---- Contracts -------------------------------------------------------------

const columns = sql`c.id, c.employee_id as "employeeId", coalesce(e.full_name, e.email) as "employeeName", e.non_exempt as "nonExempt",
  c.school_year_id as "yearId", c.position, c.start_date::text as "startDate", c.end_date::text as "endDate",
  c.fte_method as "fteMethod", c.workload::float8 as workload, c.periods, c.lane, c.aide, c.experience_years as "experienceYears",
  c.agreed_salary::float8 as "agreedSalary", c.agreed_reason as "agreedReason", c.medical, c.stipends, c.days_worked as "daysWorked",
  c.pay_count as "payCount", c.note, c.status, c.figures, c.signed_on::text as "signedOn", c.applied_at as "appliedAt",
  c.pay_type as "payType", c.hourly_rate::float8 as "hourlyRate", c.hours_per_week::float8 as "hoursPerWeek",
  c.weeks_per_year as "weeksPerYear", c.full_load::float8 as "fullLoad",
  c.sign_by::text as "signBy", c.custom_sections as "customSections", c.template_id as "templateId", c.job_description_id as "jobDescriptionId",
  c.document_id as "documentId", c.signed_file_id as "signedFileId", (select sha256 from files where id = c.document_id) as sha256`;
const from = sql`from contracts c join employees e on e.id = c.employee_id`;
const signatureColumns = sql`contract_id as "contractId", party, name, title, email, signed_at as "signedAt"`;

async function lockContract(on: Runner, id: number) {
  const [contract] = await run(on, sql`select ${columns} ${from} where c.id = ${id} for update of c`);
  if (!contract) throw new HttpError(404, "That contract wasn't found.");
  return contract;
}

async function overview(url: URL) {
  const { years, year } = await pickYear(url);
  const rules = await rulesFor(db, year);
  const staff = await rows(sql`select e.id, coalesce(e.full_name, e.email) as name, coalesce(p.position, '') as position, coalesce(p.lane, '') as lane,
    coalesce(p.experience_years, 0) as "experienceYears", coalesce(p.aide, false) as aide, coalesce(p.medical, true) as medical,
    case when not e.non_exempt then 'exempt' when e.hourly_rate is not null then 'hourly' else 'salary' end as "payType", e.hourly_rate::float8 as "hourlyRate", p.job_description_id as "jobDescriptionId"
    from employees e left join employee_profiles p on p.employee_id = e.id where e.active order by 2`);
  const contracts = await rows(sql`select ${columns} ${from} where c.school_year_id = ${year.id} order by (c.status = 'ended'), 3, c.id desc`);
  const signatures = await rows(sql`select ${signatureColumns} from contract_signatures
    where contract_id in (select id from contracts where school_year_id = ${year.id})`);
  const templates = await rows(sql`select id, name, body from agreement_templates where active order by name`);
  const jobs = await rows(sql`select id, title, salary_low::float8 as "salaryLow", salary_high::float8 as "salaryHigh" from job_descriptions where active order by title`);
  return json({
    years, year, rules, staff, templates, jobs,
    // Drafts follow the current rules; offered and signed contracts keep their frozen figures.
    contracts: contracts.map((c) => ({
      ...c, figures: c.figures ?? calculateContract(c, rules), signatures: signatures.filter((s) => s.contractId === c.id),
    })),
  });
}

async function saveContract(user: AuthUser, req: Request, id?: number) {
  const body = await readBody(req);
  const { start, end } = range(body);
  const position = text(body.position, 120);
  if (!position) throw new HttpError(400, "Enter the position.");
  const method = text(body.fteMethod, 10);
  if (!Object.hasOwn(FTE_METHODS, method)) throw new HttpError(400, "Choose how to work out FTE.");
  const periods = (method === "periods" && Array.isArray(body.periods) ? body.periods.slice(0, 20) : []).map((p: any) => ({
    type: PERIOD_TYPES.includes(p?.type) ? p.type : "Not assigned", description: text(p?.description, 80),
  }));
  if (method === "periods" && !assignedPeriods(periods)) throw new HttpError(400, "Assign at least one period.");
  const typed = () => number(body.workload, method === "manual" ? "FTE" : "Hours", 0.01, method === "manual" ? 1.5 : method === "day" ? 24 : 80);
  const workload = method === "full" ? 1 : method === "periods" ? assignedPeriods(periods) : Math.round(typed() * 100) / 100;
  const payType = text(body.payType, 10);
  if (!Object.hasOwn(PAY_TYPES, payType)) throw new HttpError(400, "Choose how this person is paid.");
  const hourly = payType === "hourly";
  const values: Values = [
    ["position", position], ["start_date", start], ["end_date", end], ["fte_method", method], ["workload", workload], ["periods", jsonb(periods)],
    ["lane", text(body.lane, 80)], ["aide", body.aide === true],
    ["experience_years", whole(number(body.experienceYears || 0, "Years of service", 0, 60), "Years of service")],
    ["pay_type", payType],
    ["hourly_rate", hourly ? optional(body.hourlyRate, "Hourly rate", 0.01, 1000) : null],
    ["hours_per_week", hourly ? optional(body.hoursPerWeek, "Hours per week", 0.01, 80) : null],
    ["weeks_per_year", hourly ? whole(optional(body.weeksPerYear, "Weeks per year", 1, 53), "Weeks per year") : null],
    ["full_load", ["periods", "day", "hours"].includes(method) ? optional(body.fullLoad, "Full-time load", 0.01, 80) : null],
    ["agreed_salary", hourly ? null : optional(body.agreedSalary, "Agreed salary", 0, 1_000_000)], ["agreed_reason", hourly ? "" : text(body.agreedReason)],
    ["medical", body.medical !== false], ["stipends", jsonb(list(body.stipends, "additional pay item", payItem))],
    ["days_worked", whole(optional(body.daysWorked, "Days on duty", 1, 366), "Days on duty")],
    ["pay_count", whole(number(body.payCount, "Number of paychecks", 1, 26), "Number of paychecks")],
    ["sign_by", optionalDay(body.signBy, "sign-by date")], ["template_id", optionalId(body.templateId, "Agreement")],
    ["job_description_id", optionalId(body.jobDescriptionId, "Job description")],
    ["custom_sections", jsonb(customSections(body.customSections))],
    ["note", text(body.note, 1000)], ["updated_by", user.email],
  ];
  if (id) {
    const done = await rows(sql`update contracts set ${assign(values)}, updated_at = now() where id = ${id} and status = 'draft' returning id`);
    if (!done.length) throw new HttpError(409, "Only a draft can be edited. Return the contract to draft first.");
    return;
  }
  const employeeId = text(body.employeeId, 100);
  const year = await yearById(db, number(body.yearId, "School year", 1, 1e9));
  const [person] = await rows(sql`select id from employees where id = ${employeeId} and active`);
  if (!person) throw new HttpError(400, "Choose an employee.");
  const done = await rows(sql`insert into contracts (employee_id, school_year_id, ${names(values)}) values (${employeeId}, ${year.id}, ${params(values)})
    on conflict (employee_id, school_year_id) where status <> 'ended' do nothing returning id`);
  if (!done.length) throw new HttpError(409, "This person already has a contract for this year. Edit it, or end it before adding another.");
}

/** Copies signed contracts into the next school year as drafts. */
async function renew(user: AuthUser, req: Request) {
  const body = await readBody(req);
  const ids: number[] = Array.isArray(body.ids) ? body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 500) : [];
  if (!ids.length) throw new HttpError(400, "Choose at least one signed contract.");
  return db.transaction(async (tx) => {
    const old = await run(tx, sql`select ${columns} ${from} where c.status = 'signed' and e.active and c.id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
    if (!old.length) throw new HttpError(409, "Only signed contracts for active employees can be renewed.");
    if (new Set(old.map((c) => c.yearId)).size > 1) throw new HttpError(400, "Renew one school year at a time.");
    const current = await yearById(tx, old[0].yearId);
    const [next] = await run(tx, sql`select id, name, start_date::text as "startDate", end_date::text as "endDate" from school_years
      where start_date > ${current.endDate} order by start_date limit 1`);
    if (!next) throw new HttpError(409, `Add the school year after ${current.name} first, under Leave, then Rules.`);
    const rules = await rulesFor(tx, next);
    let added = 0;
    for (const contract of old) {
      const c = renewContract(contract, contract.figures, rules);
      const values: Values = [
        ["employee_id", c.employeeId], ["school_year_id", next.id], ["position", c.position], ["start_date", c.startDate], ["end_date", c.endDate],
        ["fte_method", c.fteMethod], ["workload", c.workload], ["periods", jsonb(c.periods)], ["lane", c.lane], ["aide", c.aide],
        ["pay_type", c.payType], ["hourly_rate", c.hourlyRate], ["hours_per_week", c.hoursPerWeek], ["weeks_per_year", c.weeksPerYear], ["full_load", c.fullLoad],
        ["experience_years", c.experienceYears], ["agreed_salary", c.agreedSalary], ["agreed_reason", c.agreedReason], ["medical", c.medical],
        ["stipends", jsonb(c.stipends)], ["pay_count", c.payCount], ["template_id", c.templateId], ["job_description_id", c.jobDescriptionId],
        ["custom_sections", jsonb(c.customSections)], ["renewed_from", contract.id], ["updated_by", user.email],
      ];
      added += (await run(tx, sql`insert into contracts (${names(values)}) values (${params(values)})
        on conflict (employee_id, school_year_id) where status <> 'ended' do nothing returning id`)).length;
    }
    return json({ added, skipped: ids.length - added, yearId: next.id, yearName: next.name });
  });
}

// ---- Agreements and signatures ---------------------------------------------

const titleFor = (year: Year) => `${year.name} Employment Agreement`;
const fileName = (contract: any, year: Year, suffix = "") => `${contract.employeeName} ${titleFor(year)}${suffix}.pdf`;

/** Builds the agreement PDF, or explains what is stopping it. Drafts are marked as drafts. */
async function buildAgreement(on: Runner, contract: any, draft: boolean) {
  const year = await yearById(on, contract.yearId);
  const figures = calculateContract(contract, await rulesFor(on, year));
  const [template] = contract.templateId ? await run(on, sql`select body from agreement_templates where id = ${contract.templateId}`) : [];
  if (!template) throw new HttpError(400, "Choose an agreement on this contract first.");
  const [job] = contract.jobDescriptionId ? await run(on, sql`select title, body from job_descriptions where id = ${contract.jobDescriptionId}`) : [];
  const custom = customizeTemplate(template.body, contract.customSections);
  const { text: words, problems } = fillAgreement(custom.body, agreementValues(contract, figures, { yearName: year.name, offeredOn: schoolDay() }));
  if (!draft) {
    const all = [...figures.missing, ...custom.problems, ...problems];
    if (contract.signBy && contract.signBy < schoolDay()) all.push("The sign-by date has passed");
    if (all.length) throw new HttpError(400, `${all.join(". ")}.`);
  }
  const data = await agreementPdf({ text: words, title: titleFor(year), draft, employeeName: contract.employeeName, jobTitle: job?.title, jobText: job?.body });
  return { figures, data, year };
}

/** Which statuses each step can start from. */
const STEPS: Record<string, string[]> = { draft: ["offered"], offered: ["draft"], signed: ["draft", "offered"], ended: ["offered", "signed"] };

async function setStatus(user: AuthUser, req: Request, id: number) {
  const body = await readBody(req);
  const status = text(body.status, 10);
  if (!Object.hasOwn(STEPS, status)) throw new HttpError(400, "Choose a valid step.");
  await db.transaction(async (tx) => {
    const contract = await lockContract(tx, id);
    if (!STEPS[status].includes(contract.status)) throw new HttpError(409, `A contract that is ${contract.status} can't be marked ${status}.`);
    const signatures = await run(tx, sql`select party from contract_signatures where contract_id = ${id}`);
    if (signatures.length && (status === "draft" || status === "signed")) {
      throw new HttpError(409, status === "draft"
        ? "The staff member has already signed. End this contract and copy it to a new draft to make changes."
        : "The staff member signed electronically. Sign for the school to finish.");
    }
    const set: Values = [["status", status], ["updated_by", user.email]];
    if (status === "draft") set.push(["figures", null], ["document_id", null]);
    if (status === "offered") {
      const { figures, data, year } = await buildAgreement(tx, contract, false);
      const file = await storeFile(tx, fileName(contract, year), "application/pdf", data, user);
      set.push(["figures", jsonb(figures)], ["document_id", file.id]);
    }
    if (status === "signed") {
      // Signed on paper. The signed copy can be attached now or later.
      set.push(["signed_on", day(body.signedOn, "signature date")], ["signed_file_id", await storeUpload(tx, body.upload, user, "pdf")]);
      if (!contract.figures) {
        const figures = calculateContract(contract, await rulesFor(tx, await yearById(tx, contract.yearId)));
        if (figures.missing.length) throw new HttpError(400, `${figures.missing.join(". ")}.`);
        set.push(["figures", jsonb(figures)]);
      }
    }
    await tx.execute(sql`update contracts set ${assign(set)}, updated_at = now() where id = ${id}`);
  });
}

async function attachSigned(user: AuthUser, req: Request, id: number) {
  const body = await readBody(req);
  await db.transaction(async (tx) => {
    const contract = await lockContract(tx, id);
    const signatures = await run(tx, sql`select party from contract_signatures where contract_id = ${id}`);
    if (contract.status !== "signed" || signatures.length) throw new HttpError(409, "A signed copy can only be attached to a contract signed on paper.");
    const file = await storeUpload(tx, body.upload, user, "pdf");
    if (!file) throw new HttpError(400, "Choose a PDF file.");
    await tx.execute(sql`update contracts set signed_file_id = ${file}, updated_by = ${user.email}, updated_at = now() where id = ${id}`);
  });
}

async function sign(user: AuthUser, req: Request, id: number, party: "staff" | "school") {
  const body = await readBody(req);
  const name = text(body.name, 120), title = text(body.title, 120);
  if (name.length < 3) throw new HttpError(400, "Type your full name to sign.");
  if (party === "school" && !title) throw new HttpError(400, "Enter your title.");
  if (body.read !== true || body.consent !== true) throw new HttpError(400, "Check both boxes to sign.");
  await db.transaction(async (tx) => {
    const contract = await lockContract(tx, id);
    // Someone else's contract looks the same as one that doesn't exist.
    if (party === "staff" && (contract.employeeId !== user.id || contract.status === "draft")) throw new HttpError(404, "That contract wasn't found.");
    if (party === "school" && contract.employeeId === user.id) throw new HttpError(403, "Another administrator has to sign your own contract for the school.");
    if (contract.status !== "offered" || !contract.documentId) throw new HttpError(409, "This contract isn't open for signing.");
    const before = await run(tx, sql`select party, name, title, email, signed_at as "signedAt", ip, user_agent as "userAgent" from contract_signatures where contract_id = ${id}`);
    if (before.some((s) => s.party === party)) throw new HttpError(409, "This is already signed.");
    if (party === "school" && !before.length) throw new HttpError(409, "The staff member signs first.");
    if (party === "staff" && contract.signBy && contract.signBy < schoolDay()) throw new HttpError(409, "The sign-by date has passed. Contact the school office.");
    const file = await readFile(tx, contract.documentId);
    if (body.sha256 !== file.sha256) throw new HttpError(409, "The agreement changed since you opened it. Reload the page and read it again.");
    const ip = text(req.headers.get("x-nf-client-connection-ip"), 64), userAgent = text(req.headers.get("user-agent"), 300);
    const [signed] = await run(tx, sql`insert into contract_signatures (contract_id, party, name, title, user_id, email, ip, user_agent, document_sha256)
      values (${id}, ${party}, ${name}, ${title}, ${user.id}, ${user.email}, ${ip}, ${userAgent}, ${file.sha256}) returning signed_at as "signedAt"`);
    if (party === "staff") return;
    const year = await yearById(tx, contract.yearId);
    const all = [...before, { party, name, title, email: user.email, signedAt: signed.signedAt, ip, userAgent }]
      .map((s) => ({ ...s, signedAt: new Date(s.signedAt) })) as any[];
    const final = await signedPdf(file.data, file.sha256, `${titleFor(year)}, ${contract.employeeName}`, all);
    const stored = await storeFile(tx, fileName(contract, year, " (signed)"), "application/pdf", final, user);
    await tx.execute(sql`update contracts set status = 'signed', signed_on = ${schoolDay()}, signed_file_id = ${stored.id},
      updated_by = ${user.email}, updated_at = now() where id = ${id}`);
  });
}

/** The signed copy if there is one, then the offered agreement, then a draft preview. */
async function pdf(contract: any) {
  const stored = contract.signedFileId ?? contract.documentId;
  if (stored) {
    const file = await readFile(db, stored);
    return fileResponse(file.data, file.name, file.mime);
  }
  if (contract.status !== "draft") throw new HttpError(404, "No agreement is saved with this contract.");
  const { data, year } = await buildAgreement(db, contract, true);
  return fileResponse(data, fileName(contract, year, " (draft)"));
}

/** Copies a signed contract's pay, FTE and exempt status to the employee record that payroll reads. */
async function applyToPayroll(user: AuthUser, id: number) {
  await db.transaction(async (tx) => {
    const contract = await lockContract(tx, id);
    if (contract.status !== "signed") throw new HttpError(409, "The contract must be signed before it's used for payroll.");
    await tx.execute(sql`update employees set annual_salary = ${contract.figures.fixedAnnual || null}, hourly_rate = ${contract.figures.rate},
      fte = ${contract.figures.fte}, non_exempt = ${contract.figures.payType !== "exempt"} where id = ${contract.employeeId}`);
    await tx.execute(sql`update contracts set applied_at = now(), applied_by = ${user.email} where id = ${id}`);
  });
}

// ---- Staff -----------------------------------------------------------------

// What staff may see: never drafts, or offers that were withdrawn before signing.
const visible = sql`c.status in ('offered', 'signed') or (c.status = 'ended' and c.signed_on is not null)`;

async function myContracts(user: AuthUser) {
  const found = await rows(sql`select c.id, c.position, c.status, c.start_date::text as "startDate", c.end_date::text as "endDate",
      c.sign_by::text as "signBy", c.signed_on::text as "signedOn", y.name as "yearName", f.sha256,
      (c.sign_by < ${schoolDay()}::date) as expired, (c.document_id is not null or c.signed_file_id is not null) as "hasFile",
      c.pay_count as "payCount", (c.figures->>'fte')::float8 as fte, (c.figures->>'contractTotal')::float8 as total, (c.figures->>'perPaycheck')::float8 as paycheck,
      c.pay_type as "payType", c.hourly_rate::float8 as "hourlyRate"
    from contracts c join school_years y on y.id = c.school_year_id left join files f on f.id = c.document_id
    where c.employee_id = ${user.id} and (${visible}) order by c.start_date desc, c.id desc`);
  const signatures = await rows(sql`select ${signatureColumns} from contract_signatures
    where contract_id in (select id from contracts where employee_id = ${user.id})`);
  return json(found.map((c) => ({ ...c, signatures: signatures.filter((s) => s.contractId === c.id) })));
}

/** Handles /api/contracts… and /api/admin/contracts…; returns null for anything else. */
export async function contractRoutes(user: AuthUser, req: Request, url: URL, path: string) {
  const method = req.method;
  const mine = /^\/api\/contracts(?:\/(\d{1,9})\/(pdf|sign))?$/.exec(path);
  if (mine) {
    const id = Number(mine[1]);
    if (!mine[1] && method === "GET") return myContracts(user);
    if (mine[2] === "pdf" && method === "GET") {
      const [contract] = await rows(sql`select ${columns} ${from} where c.id = ${id} and c.employee_id = ${user.id} and (${visible})`);
      if (!contract) throw new HttpError(404, "That contract wasn't found.");
      return pdf(contract);
    }
    if (mine[2] === "sign" && method === "POST") { await sign(user, req, id, "staff"); return json({ ok: true }); }
    return null;
  }

  const base = "/api/admin/contracts";
  if (path !== base && !path.startsWith(`${base}/`)) return null;
  requireAdmin(user);
  const sub = path.slice(base.length);
  const match = /^\/(\d{1,9})(?:\/(status|apply|pdf|sign|signed-copy))?$/.exec(sub);
  const id = match ? Number(match[1]) : 0, action = match?.[2];

  if (!sub && method === "GET") return overview(url);
  if (sub === "/renew" && method === "POST") return renew(user, req);
  if (action === "pdf" && method === "GET") {
    const [contract] = await rows(sql`select ${columns} ${from} where c.id = ${id}`);
    if (!contract) throw new HttpError(404, "That contract wasn't found.");
    return pdf(contract);
  }
  if (!sub && method === "POST") await saveContract(user, req);
  else if (sub === "/rules" && method === "PUT") await saveRules(user, req);
  else if (match && !action && method === "PUT") await saveContract(user, req, id);
  else if (match && !action && method === "DELETE") {
    const done = await rows(sql`delete from contracts where id = ${id} and status = 'draft' returning id`);
    if (!done.length) throw new HttpError(409, "Only drafts can be deleted. End the contract instead.");
  } else if (action === "status" && method === "POST") await setStatus(user, req, id);
  else if (action === "sign" && method === "POST") await sign(user, req, id, "school");
  else if (action === "signed-copy" && method === "POST") await attachSigned(user, req, id);
  else if (action === "apply" && method === "POST") await applyToPayroll(user, id);
  else return null;
  return json({ ok: true });
}
