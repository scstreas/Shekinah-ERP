// Employee profiles and credentials, job descriptions, agreement templates and stored files.
// Administrators only: requireAdmin below is the permission check. Tables are in 0003_agreements.sql.
// Queries run one at a time on purpose (see netlify/functions/employees.ts).
import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { type AuthUser, HttpError, json, readBody, requireAdmin } from "../shared/auth.ts";
import { day, number, rows, text } from "./leave.ts";

export type Runner = { execute: (query: SQL) => any };
export const run = async <T = any>(on: Runner, query: SQL) => Array.from((await on.execute(query)) as any) as T[];

export const optional = (value: unknown, label: string, min: number, max: number) =>
  value === "" || value === null || value === undefined ? null : number(value, label, min, max);
export const optionalDay = (value: unknown, label: string) => (value ? day(value, label) : null);
export function whole(value: number | null, label: string) {
  if (value !== null && !Number.isInteger(value)) throw new HttpError(400, `${label} must be a whole number.`);
  return value;
}
export const optionalId = (value: unknown, label: string) => whole(optional(value, label, 1, 1e9), label);
/** Long text that keeps its line breaks. */
export const longText = (value: unknown, max: number, label: string) => {
  const out = typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
  if (out.length > max) throw new HttpError(400, `${label} is too long.`);
  return out;
};

// ---- Files -----------------------------------------------------------------

const TYPES: Record<string, string> = {
  pdf: "application/pdf", doc: "application/msword", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const MAX_FILE_BYTES = 4_000_000; // Netlify accepts requests up to 6 MB, and base64 adds a third.

export async function storeFile(on: Runner, name: string, mime: string, data: Buffer, user: AuthUser) {
  const sha256 = createHash("sha256").update(data).digest("hex");
  const [file] = await run(on, sql`insert into files (name, mime, data, sha256, created_by)
    values (${name}, ${mime}, decode(${data.toString("base64")}, 'base64'), ${sha256}, ${user.email}) returning id`);
  return { id: file.id as number, sha256 };
}

/** Saves an upload of the form { name, base64 }; returns null when nothing was attached. */
export async function storeUpload(on: Runner, upload: any, user: AuthUser, only?: string) {
  if (!upload) return null;
  const name = text(upload.name, 200).replace(/[^\p{L}\p{N} ._()-]/gu, "_");
  const extension = name.split(".").pop()!.toLowerCase();
  const mime = Object.hasOwn(TYPES, extension) ? TYPES[extension] : null;
  if (!mime || (only && extension !== only)) throw new HttpError(400, only ? `Choose a ${only.toUpperCase()} file.` : "Choose a PDF, Word, PNG or JPEG file.");
  const data = Buffer.from(typeof upload.base64 === "string" ? upload.base64 : "", "base64");
  if (!data.length) throw new HttpError(400, "That file is empty.");
  if (data.length > MAX_FILE_BYTES) throw new HttpError(400, "Files can be up to 4 MB.");
  return (await storeFile(on, name, mime, data, user)).id;
}

export async function readFile(on: Runner, id: number) {
  const [file] = await run(on, sql`select name, mime, sha256, encode(data, 'base64') as data from files where id = ${id}`);
  if (!file) throw new HttpError(404, "That file wasn't found.");
  return { name: file.name as string, mime: file.mime as string, sha256: file.sha256 as string, data: Buffer.from(file.data, "base64") };
}

export function fileResponse(data: Buffer, name: string, mime = "application/pdf") {
  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
    },
  });
}

// ---- Profiles and credentials ----------------------------------------------

const credentialColumns = sql`c.id, c.employee_id as "employeeId", coalesce(e.full_name, e.email) as "employeeName", c.kind, c.name,
  c.issuer, c.number, c.issued_on::text as "issuedOn", c.expires_on::text as "expiresOn", c.note, c.file_id as "fileId"`;

async function getProfile(employeeId: string) {
  const [profile] = await rows(sql`select position, lane, experience_years as "experienceYears", aide, medical, job_description_id as "jobDescriptionId"
    from employee_profiles where employee_id = ${employeeId}`);
  const credentials = await rows(sql`select ${credentialColumns} from credentials c join employees e on e.id = c.employee_id
    where c.employee_id = ${employeeId} order by c.expires_on nulls last, c.name`);
  const jobs = await rows(sql`select id, title from job_descriptions where active order by title`);
  // Education levels come from the salary scales, so the profile always matches a level that can be used.
  const lanes = await rows(sql`select lane->>'name' as name from salary_rules r join school_years y on y.id = r.school_year_id,
    jsonb_array_elements(r.lanes) with ordinality as l(lane, n) group by 1 order by min(l.n)`);
  return json({
    profile: profile ?? { position: "", lane: "", experienceYears: 0, aide: false, medical: true, jobDescriptionId: null },
    credentials, jobs, lanes: lanes.map((l) => l.name),
  });
}

async function saveProfile(user: AuthUser, req: Request, employeeId: string) {
  const body = await readBody(req);
  const [person] = await rows(sql`select id from employees where id = ${employeeId}`);
  if (!person) throw new HttpError(404, "That employee wasn't found.");
  await db.execute(sql`insert into employee_profiles (employee_id, position, lane, experience_years, aide, medical, job_description_id, updated_by)
    values (${employeeId}, ${text(body.position, 120)}, ${text(body.lane, 80)},
      ${whole(number(body.experienceYears || 0, "Years of service", 0, 60), "Years of service")}, ${body.aide === true}, ${body.medical !== false},
      ${optionalId(body.jobDescriptionId, "Job description")}, ${user.email})
    on conflict (employee_id) do update set position = excluded.position, lane = excluded.lane, experience_years = excluded.experience_years,
      aide = excluded.aide, medical = excluded.medical, job_description_id = excluded.job_description_id, updated_by = excluded.updated_by, updated_at = now()`);
}

async function saveCredential(user: AuthUser, req: Request, employeeId: string | null, id?: number) {
  const body = await readBody(req);
  const kind = text(body.kind, 60), name = text(body.name, 160);
  if (!kind || !name) throw new HttpError(400, "Enter the type and name.");
  const issued = optionalDay(body.issuedOn, "issue date"), expires = optionalDay(body.expiresOn, "expiration date");
  if (issued && expires && expires < issued) throw new HttpError(400, "The expiration date is before the issue date.");
  await db.transaction(async (tx) => {
    const file = await storeUpload(tx, body.upload, user);
    if (id) {
      await tx.execute(sql`update credentials set kind = ${kind}, name = ${name}, issuer = ${text(body.issuer, 120)}, number = ${text(body.number, 80)},
        issued_on = ${issued}, expires_on = ${expires}, note = ${text(body.note)}, file_id = coalesce(${file}::int, file_id),
        updated_by = ${user.email}, updated_at = now() where id = ${id}`);
    } else {
      const [person] = await run(tx, sql`select id from employees where id = ${employeeId}`);
      if (!person) throw new HttpError(404, "That employee wasn't found.");
      await tx.execute(sql`insert into credentials (employee_id, kind, name, issuer, number, issued_on, expires_on, note, file_id, updated_by)
        values (${employeeId}, ${kind}, ${name}, ${text(body.issuer, 120)}, ${text(body.number, 80)}, ${issued}, ${expires}, ${text(body.note)}, ${file}, ${user.email})`);
    }
  });
}

// ---- Job descriptions and agreement templates ------------------------------

const listJobs = () => rows(sql`select j.id, j.title, j.category, j.body, j.salary_low::float8 as "salaryLow", j.salary_high::float8 as "salaryHigh",
  j.salary_note as "salaryNote", j.active, j.file_id as "fileId", f.name as "fileName", j.updated_at as "updatedAt"
  from job_descriptions j left join files f on f.id = j.file_id order by j.active desc, j.category, j.title`);

async function saveJob(user: AuthUser, req: Request, id?: number) {
  const body = await readBody(req);
  const title = text(body.title, 120);
  if (!title) throw new HttpError(400, "Enter a job title.");
  const low = optional(body.salaryLow, "Low salary", 0, 1_000_000), high = optional(body.salaryHigh, "High salary", 0, 1_000_000);
  if (low !== null && high !== null && high < low) throw new HttpError(400, "The high salary is below the low salary.");
  const words = longText(body.body, 30_000, "The description");
  await db.transaction(async (tx) => {
    const file = await storeUpload(tx, body.upload, user);
    if (id) {
      await tx.execute(sql`update job_descriptions set title = ${title}, category = ${text(body.category, 60)}, body = ${words}, salary_low = ${low}, salary_high = ${high},
        salary_note = ${text(body.salaryNote, 1000)}, active = ${body.active !== false}, file_id = coalesce(${file}::int, file_id),
        updated_by = ${user.email}, updated_at = now() where id = ${id}`);
    } else {
      await tx.execute(sql`insert into job_descriptions (title, category, body, salary_low, salary_high, salary_note, file_id, updated_by)
        values (${title}, ${text(body.category, 60)}, ${words}, ${low}, ${high}, ${text(body.salaryNote, 1000)}, ${file}, ${user.email})`);
    }
  });
}

async function saveTemplate(user: AuthUser, req: Request, id?: number) {
  const body = await readBody(req);
  const name = text(body.name, 80), words = longText(body.body, 60_000, "The agreement");
  if (!name || !words) throw new HttpError(400, "Enter a name and the agreement's text.");
  if (id) await db.execute(sql`update agreement_templates set name = ${name}, body = ${words}, active = ${body.active !== false}, updated_by = ${user.email}, updated_at = now() where id = ${id}`);
  else await db.execute(sql`insert into agreement_templates (name, body, updated_by) values (${name}, ${words}, ${user.email})`);
}

/** Handles /api/admin/records…; returns null for anything else. */
export async function recordRoutes(user: AuthUser, req: Request, url: URL, path: string) {
  const base = "/api/admin/records/";
  if (!path.startsWith(base)) return null;
  requireAdmin(user);
  const method = req.method;
  const [kind, rawId, extra, ...rest] = path.slice(base.length).split("/").map(decodeURIComponent);
  if (rest.length) return null;
  const id = /^\d{1,9}$/.test(rawId ?? "") ? Number(rawId) : 0;

  if (kind === "files" && id && method === "GET") {
    const file = await readFile(db, id);
    return fileResponse(file.data, file.name, file.mime);
  }
  if (kind === "employees" && rawId && !extra && method === "GET") return getProfile(rawId);
  if (kind === "expiring" && !rawId && method === "GET") {
    return json(await rows(sql`select ${credentialColumns} from credentials c join employees e on e.id = c.employee_id
      where e.active and c.expires_on <= current_date + 90 order by c.expires_on`));
  }
  if (kind === "jobs" && !rawId && method === "GET") return json(await listJobs());
  if (kind === "templates" && !rawId && method === "GET") {
    return json(await rows(sql`select id, name, body, active, updated_at as "updatedAt" from agreement_templates order by active desc, name`));
  }

  if (kind === "employees" && rawId && !extra && method === "PUT") await saveProfile(user, req, rawId);
  else if (kind === "employees" && rawId && extra === "credentials" && method === "POST") await saveCredential(user, req, rawId);
  else if (kind === "credentials" && id && method === "PUT") await saveCredential(user, req, null, id);
  else if (kind === "credentials" && id && method === "DELETE") await db.execute(sql`delete from credentials where id = ${id}`);
  else if (kind === "jobs" && method === "POST" && !rawId) await saveJob(user, req);
  else if (kind === "jobs" && method === "PUT" && id) await saveJob(user, req, id);
  else if (kind === "templates" && method === "POST" && !rawId) await saveTemplate(user, req);
  else if (kind === "templates" && method === "PUT" && id) await saveTemplate(user, req, id);
  else return null;
  return json({ ok: true });
}
