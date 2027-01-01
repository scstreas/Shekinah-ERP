import { pgTable, serial, text, timestamp, integer, date, numeric, boolean, uniqueIndex, index, uuid } from "drizzle-orm/pg-core";

// One row per staff member, keyed by their Netlify Identity user ID.
// Created when an administrator adds or invites them, or automatically the first time they sign in.
// Employees added but not yet invited have a temporary ID of the form "pending:<uuid>", which is
// replaced by their Identity user ID when they accept an invitation (or first sign in).
export const employees = pgTable("employees", {
  id: text().primaryKey(),
  email: text().notNull(),
  fullName: text("full_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
  // Pay setup, entered by an administrator. Matches the "Annual salary" and "FTE" cells of the
  // old Excel timecards: hourly rate = annual salary / (2080 × FTE), regular pay = annual salary / 24.
  annualSalary: numeric("annual_salary", { precision: 12, scale: 2, mode: "number" }),
  fte: numeric({ precision: 5, scale: 4, mode: "number" }).notNull().default(1),
  // Paid by the hour when set. annualSalary is then only fixed yearly pay on top, such as a medical allowance.
  hourlyRate: numeric("hourly_rate", { precision: 8, scale: 2, mode: "number" }),
  // Inactive staff (e.g. no longer at the school) are hidden from payroll and can't sign in.
  active: boolean().notNull().default(true),
  // Non-exempt (hourly / overtime-eligible) staff enter weekly timecards and appear on the payroll
  // page. Exempt staff, such as the administrator, don't track hours and are left off payroll.
  nonExempt: boolean("non_exempt").notNull().default(true),
  authUserId: uuid("auth_user_id").unique(),
  startDate: date("start_date", { mode: "string" }),
});

// Leave and contract tables are defined in supabase/migrations; only the columns the app uses so far are listed.
export const leaveBalances = pgTable("leave_balances", { employeeId: text("employee_id").notNull() });
export const absences = pgTable("absences", { employeeId: text("employee_id").notNull() });
export const contracts = pgTable("contracts", { employeeId: text("employee_id").notNull() });
export const substitutes = pgTable("substitutes", { employeeId: text("employee_id") });

export const employeeInvitations = pgTable("employee_invitations", {
  employeeId: text("employee_id").primaryKey().references(() => employees.id, { onDelete: "cascade" }),
  email: text().notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const invitationTemplates = pgTable("invitation_templates", {
  id: integer().primaryKey(),
  subject: text().notNull(),
  message: text().notNull(),
  timecardInstructions: text("timecard_instructions").notNull(),
});

// A single block of worked time. `clockOut` is null while the employee is clocked in.
export const timeEntries = pgTable(
  "time_entries",
  {
    id: serial().primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id),
    workDate: date("work_date", { mode: "string" }).notNull(),
    clockIn: timestamp("clock_in", { withTimezone: true }).notNull(),
    clockOut: timestamp("clock_out", { withTimezone: true }),
    breakMinutes: integer("break_minutes").notNull().default(0),
    note: text().notNull().default(""),
    source: text().notNull().default("clock"), // "clock" | "manual"
    editedBy: text("edited_by"), // email of an administrator who last changed this entry, if any
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("time_entries_employee_date_idx").on(t.employeeId, t.workDate)],
);

// LEGACY: semi-monthly submission state from the first version of the app. No longer read or
// written (timecards are now weekly, see `weeklyTimecards`); kept so existing rows aren't dropped.
export const timecards = pgTable(
  "timecards",
  {
    id: serial().primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    status: text().notNull().default("submitted"), // "submitted" | "approved" | "returned"
    submittedAt: timestamp("submitted_at", { withTimezone: true }).defaultNow().notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedBy: text("reviewed_by"),
    reviewNote: text("review_note").notNull().default(""),
  },
  (t) => [uniqueIndex("timecards_employee_period_idx").on(t.employeeId, t.periodStart)],
);

// Submission/approval state for one employee's weekly timecard (Sunday–Saturday).
// `weekStart` is always a Sunday.
export const weeklyTimecards = pgTable(
  "weekly_timecards",
  {
    id: serial().primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id),
    weekStart: date("week_start", { mode: "string" }).notNull(),
    status: text().notNull().default("submitted"), // "submitted" | "approved" | "returned"
    submittedAt: timestamp("submitted_at", { withTimezone: true }).defaultNow().notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedBy: text("reviewed_by"),
    reviewNote: text("review_note").notNull().default(""),
  },
  (t) => [
    uniqueIndex("weekly_timecards_employee_week_idx").on(t.employeeId, t.weekStart),
    index("weekly_timecards_week_idx").on(t.weekStart),
  ],
);

// School holidays and days off, highlighted in red on the timecard (like the old "holidays" sheet).
// `regular` = a regular paid holiday (the "X" column in the spreadsheet); otherwise an extra day off.
export const holidays = pgTable("holidays", {
  id: serial().primaryKey(),
  day: date({ mode: "string" }).notNull().unique(),
  name: text().notNull(),
  regular: integer().notNull().default(0), // 1 = regular holiday, 0 = extra day off
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
