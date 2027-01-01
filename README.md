# Shekinah Christian School – Employee Timecards

A mobile-friendly timecard portal for Shekinah Christian School staff, built with React + Vite and running entirely on Netlify:

- **Sign-in:** Supabase Auth (invite only). Admins have `app_metadata.role = "admin"`.
- **Data:** Supabase Postgres via Drizzle ORM; schema in `supabase/migrations/`.
- **Settings:** `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_URL`, and the secrets `SUPABASE_SECRET_KEY` and `DATABASE_URL` (transaction pooler).
- **API:** Netlify Server (`netlify/server/index.ts`, serves `/api/*`), plus a Netlify Function for employee management and invitations (`netlify/functions/employees.ts`). Account setup and email changes need the Identity operator token, which only Functions receive.

## What it does

The app replaces the per-employee Excel timecards used for non-exempt staff, and follows the same layout and rules.

**Staff**
- Fill in a **weekly timecard (Sunday–Saturday)** laid out like the spreadsheet: one column per day, three In/Out rows per day, and a Totals row. Daily, weekly, regular and overtime hours update as you type.
- Type times as `7:45 AM`, or use shortcuts like `7:45a`, `345p`, `15:45` or `1545`. Without AM/PM, 6:00–11:59 is read as morning and 1:00–5:59 as afternoon, and an Out time moves to PM if it would otherwise come before its In. Tab, Enter and the arrow keys move **down** the day's column (In 1, Out 1, In 2 …) and then to the next day.
- Optionally clock in and out with one tap; the time lands in the next In/Out row for today.
- See the payroll summary for the payroll the week belongs to: hours per week, overtime per week, total regular hours, overtime hours @ 1.5, and (once the office sets it) annual salary, hourly rate, regular pay, overtime pay and total gross.
- Submit each week for approval. A submitted week can be withdrawn to make changes until it's approved.

**Phone app** (`/app`)
- A phone-first version of the staff timecard, using the same sign-in, API and database as the full portal. Staff who sign in on a phone are taken there automatically. "Open the full timecard" in its menu switches back (and is remembered), and the full portal's header has a **Phone app** button on small screens.
- **Today:** a big Clock in / Clock out button with a live timer, today's In/Out times, and today's, this week's and overtime hours.
- **My week:** the Sunday–Saturday week as one card per day, with the phone's own time pickers for each In/Out (up to six per day), a sticky Save bar, and Submit / Withdraw. Holidays are shown in red, and returned weeks show the office's note.
- **Pay:** the same payroll summary as the full timecard.
- It can be added to the home screen (iPhone: Share → Add to Home Screen; Android: Install app), where it opens full-screen with the school crest as its icon.

**Administrators** (users with the `admin` role) also get:
- **Payroll**: every staff member's hours, overtime and gross pay for a payroll date, with the status of each week. Open a staff member to set their annual salary and FTE, edit their times, and approve or return each week. Export the payroll as a CSV.
- **Employees**: add staff with their name, email, annual salary and FTE; email them an invitation (now or later) and resend it; change their email address (this also changes the address they sign in with); and mark people inactive when they leave. Inactive staff are hidden from payroll and can't sign in. Administrators can **enter time for non-exempt staff before inviting them** ("Enter time" on the Employees tab) and approve those weeks without a submission; the hours move to the person's account when they're invited or first sign in.
- **Contracts**: one current contract per person per school year. Works out FTE (full day, secondary periods, hours, or by hand), salary (education level and years of service on the scale, or an agreed amount), medical allowance, additional pay, partial years and the paycheck. Pay is Exempt salary, Non-Exempt salary or Non-Exempt hourly, and FTE is kept to two decimal places. The arithmetic is in `src/lib/contracts.js` (`npm test`); amounts are set per year under **Salary rules**.
- **Agreements**: PDFs are built from shared wording (`src/lib/agreement.js` explains the markup), and any section can be reworded for one person. Offering a contract freezes its figures and PDF. Staff sign first under **My contract**, then an administrator signs for the school; each signature records the time, account, address and the document's fingerprint. Paper signatures can be recorded with a scan. Signed contracts can be renewed into the next school year.
- **Records**: a job description library, and each employee's position, scale placement, credentials and licenses. Files are stored in the database.
- The wording of agreements and the school's salary amounts live only in the database. Keep them out of this repository.
- **Holidays**: school holidays and days off, shown in red on everyone's timecard. Add them one at a time or **import an Excel (.xlsx) file**: a column for the name, a column for the date, and an "X" for regular holidays, like the holidays sheet in the old timecard workbook. The import shows a preview first.

## Pay rules (from the spreadsheet)

- Overtime = hours physically worked over 40 in a Sunday–Saturday week.
- Hourly rate = annual salary ÷ (2080 × FTE).
- Regular pay = annual salary ÷ 24 (the set salary, every payroll).
- Overtime pay = overtime hours × hourly rate × 1.5. Total gross = regular pay + overtime pay.

**Payroll dates** are the 15th and the 30th (the last day of February), moved to the Friday before when they fall on a weekend. Each payroll pays the whole weeks whose Friday falls after the previous payroll's cutoff and on or before its own cutoff, two working days before the payroll date. That's two weeks per payroll, sometimes three, matching the 2026–27 workbook. The rules live in `src/lib/calendar.js` and `src/lib/pay.js`.

## Setting up accounts

1. In Supabase Authentication, turn off new user sign-ups and set the Site URL.
2. Create your own user, then set its role: `update auth.users set raw_app_meta_data = raw_app_meta_data || '{"role":"admin"}' where email = 'you@example.org';`
3. Add everyone else on the **Employees** tab and select **Write invite**. Review or edit the subject and the how-to message before sending. The app sends it from `noreply@shekinahchristian.org` and adds a one-time link to choose a password. The link expires after seven days; sending a new invitation replaces the previous app link.

To change the shared default, open **Employees → Edit invitation template** and select **Save template**. Use `{{name}}` to personalize the subject or message and `{{timecard_instructions}}` to include the optional instructions for non-exempt staff. Changes to an individual invitation do not update the shared template.

For extra safety, the API rejects any account that wasn't created from an invitation (unless it has the `admin` role).

### Microsoft 365 invitation delivery

Invitations sent from the Employees tab use Microsoft Graph. Supabase Auth handles sign-in and password recovery. Give the Microsoft Entra application send access to `noreply@shekinahchristian.org` with the `Application Mail.Send` role scoped to that mailbox in Exchange Online. Do not also grant unscoped `Mail.Send`, which would expand the app's access. The sender address must be the Graph mailbox's user principal name.



The Netlify Function reads `M365_TENANT_ID`, `M365_CLIENT_ID`, and `M365_CLIENT_SECRET`. Keep the secret in the server-side environment, never in the browser or repository. Previews without these settings can show and edit the template but won't send email. To verify production delivery, send an invitation to a test mailbox, check the sender and message in the inbox, and follow the setup link.

## Local development

```sh
npm ci
netlify dev
```

## Database changes

Add a SQL file to `supabase/migrations/` (with row-level security for any new table), apply it in Supabase, and update `db/schema.ts`.
