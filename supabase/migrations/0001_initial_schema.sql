-- Existing timecard tables (same names and columns as db/schema.ts)
create table public.employees (
  id text primary key, email text not null, full_name text,
  created_at timestamptz not null default now(), last_seen_at timestamptz not null default now(),
  annual_salary numeric(12,2), fte numeric(5,4) not null default 1,
  active boolean not null default true, non_exempt boolean not null default true,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  start_date date
);
create table public.employee_invitations (
  employee_id text primary key references public.employees(id) on delete cascade,
  email text not null, token_hash text not null unique,
  sent_at timestamptz not null, expires_at timestamptz not null
);
create table public.invitation_templates (
  id integer primary key, subject text not null, message text not null, timecard_instructions text not null
);
create table public.time_entries (
  id serial primary key, employee_id text not null references public.employees(id),
  work_date date not null, clock_in timestamptz not null, clock_out timestamptz,
  break_minutes integer not null default 0, note text not null default '', source text not null default 'clock',
  edited_by text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index time_entries_employee_date_idx on public.time_entries(employee_id, work_date);
create table public.timecards (
  id serial primary key, employee_id text not null references public.employees(id),
  period_start date not null, status text not null default 'submitted',
  submitted_at timestamptz not null default now(), reviewed_at timestamptz, reviewed_by text,
  review_note text not null default ''
);
create unique index timecards_employee_period_idx on public.timecards(employee_id, period_start);
create table public.weekly_timecards (
  id serial primary key, employee_id text not null references public.employees(id),
  week_start date not null, status text not null default 'submitted',
  submitted_at timestamptz not null default now(), reviewed_at timestamptz, reviewed_by text,
  review_note text not null default ''
);
create unique index weekly_timecards_employee_week_idx on public.weekly_timecards(employee_id, week_start);
create index weekly_timecards_week_idx on public.weekly_timecards(week_start);
create table public.holidays (
  id serial primary key, day date not null unique, name text not null,
  regular integer not null default 0, created_at timestamptz not null default now()
);

-- Leave and substitutes
create table public.school_years (
  id serial primary key, name text not null unique, start_date date not null, end_date date not null,
  hours_per_day numeric not null default 8, sick_hours numeric not null default 80,
  personal_hours numeric not null default 16, carryover_rate numeric not null default 0.25,
  sick_round numeric not null default 0.5 check (sick_round > 0),
  personal_round numeric not null default 0.25 check (personal_round > 0),
  check (end_date > start_date)
);
create table public.leave_types (
  code text primary key, name text not null, help_text text not null, paid boolean not null,
  balance text check (balance in ('sick','personal')),
  limit_amount numeric, limit_unit text, limit_period text,
  active boolean not null default true, sort_order int not null
);
create table public.leave_balances (
  employee_id text not null references public.employees(id),
  school_year_id int not null references public.school_years(id),
  leave_fte numeric(5,4) not null default 1,
  months_worked numeric not null default 12 check (months_worked between 0 and 12),
  prior_sick_unused numeric not null default 0,
  sick_adjustment numeric not null default 0, personal_adjustment numeric not null default 0,
  adjustment_reason text, approved_by text,
  primary key (employee_id, school_year_id)
);
create table public.absences (
  id serial primary key, employee_id text not null references public.employees(id),
  leave_type_code text not null references public.leave_types(code),
  start_date date not null, end_date date not null, hours numeric(6,2) not null check (hours > 0),
  status text not null default 'pending' check (status in ('pending','approved','denied')),
  note text not null default '', approved_by text, approved_at timestamptz,
  created_at timestamptz not null default now(), check (end_date >= start_date)
);
create index absences_employee_idx on public.absences(employee_id, start_date);
create table public.substitutes (
  id serial primary key, name text not null, email text, phone text,
  employee_id text references public.employees(id), paid boolean not null default true,
  active boolean not null default true
);
create table public.substitute_assignments (
  id serial primary key, absence_id int references public.absences(id) on delete set null,
  substitute_id int not null references public.substitutes(id),
  start_date date not null, end_date date not null, hours numeric(6,2) not null check (hours >= 0),
  description text not null default '', confirmed_by text, confirmed_at timestamptz, paid_on date,
  check (end_date >= start_date), check (paid_on is null or confirmed_at is not null)
);

insert into public.school_years(name,start_date,end_date) values ('2026-27','2026-07-01','2027-06-30');
insert into public.leave_types(code,name,help_text,paid,balance,limit_amount,limit_unit,limit_period,sort_order) values
('sick','Sick','Your own illness or injury, or that of a child, parent or spouse.',true,'sick',null,null,null,1),
('personal','Personal Day','Time for rest, renewal and family. Needs head of school approval.',true,'personal',null,null,null,2),
('pd','Professional Development','Training, conferences or courses that build job skills.',true,null,null,null,null,3),
('school_business','School Business','Away from regular duties for school work, such as testing or event setup.',true,null,null,null,null,4),
('bereavement','Bereavement','Time off after the death of a family member or loved one.',true,null,5,'days','per occurrence',5),
('fmla','FMLA','Job-protected leave for qualifying family or medical reasons. Eligibility rules apply. Accrued paid leave is generally used first.',false,null,12,'weeks','rolling 12 months',6),
('civic','Civic Leave','Jury duty or testifying as a witness. Attach your summons or subpoena. Paid limits vary.',true,null,null,null,null,7),
('loa','Leave of Absence','Approved unpaid time for personal obligations, after 180 days of service.',false,null,10,'calendar days','2 years',8),
('unpaid','Unpaid','Time off without pay, once sick and personal hours are used up.',false,null,null,null,null,9);

-- Access control
create schema private;
create function private.is_admin() returns boolean language sql stable set search_path = '' as
$$ select coalesce(auth.jwt() -> 'app_metadata' ->> 'role' = 'admin', false) $$;
create function private.my_employee_id() returns text language sql stable security definer set search_path = '' as
$$ select id from public.employees where auth_user_id = (select auth.uid()) and active $$;
revoke all on all functions in schema private from public;
grant usage on schema private to authenticated;
grant execute on all functions in schema private to authenticated;

do $$ declare t text; begin
  foreach t in array array['employees','employee_invitations','invitation_templates','time_entries','timecards','weekly_timecards','holidays','school_years','leave_types','leave_balances','absences','substitutes','substitute_assignments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy admin_all on public.%I for all to authenticated using ((select private.is_admin())) with check ((select private.is_admin()))', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to authenticated;

create policy own_read on public.employees for select to authenticated using (id = (select private.my_employee_id()));
create policy own_read on public.time_entries for select to authenticated using (employee_id = (select private.my_employee_id()));
create policy own_read on public.weekly_timecards for select to authenticated using (employee_id = (select private.my_employee_id()));
create policy own_read on public.leave_balances for select to authenticated using (employee_id = (select private.my_employee_id()));
create policy own_read on public.absences for select to authenticated using (employee_id = (select private.my_employee_id()));
create policy own_request on public.absences for insert to authenticated
  with check (employee_id = (select private.my_employee_id()) and status = 'pending' and approved_by is null and approved_at is null);
create policy own_cancel on public.absences for delete to authenticated
  using (employee_id = (select private.my_employee_id()) and status = 'pending');
create policy read_all on public.holidays for select to authenticated using (true);
create policy read_all on public.school_years for select to authenticated using (true);
create policy read_all on public.leave_types for select to authenticated using (true);

-- Balances, calculated the same way as the spreadsheet
create view public.leave_balance_summary with (security_invoker = true) as
with a as (
  select b.employee_id, b.school_year_id, y.start_date, y.end_date,
    ceil(y.sick_hours * b.leave_fte / y.sick_round) * y.sick_round * b.months_worked / 12 + b.sick_adjustment as sick_allowed,
    ceil((y.personal_hours * b.leave_fte + b.prior_sick_unused * y.carryover_rate) / y.personal_round) * y.personal_round * b.months_worked / 12 + b.personal_adjustment as personal_allowed
  from public.leave_balances b join public.school_years y on y.id = b.school_year_id
)
select a.employee_id, a.school_year_id, round(a.sick_allowed,2) sick_allowed, round(a.personal_allowed,2) personal_allowed,
  coalesce(sum(x.hours) filter (where t.balance='sick' and x.status='approved'),0) sick_used,
  coalesce(sum(x.hours) filter (where t.balance='personal' and x.status='approved'),0) personal_used,
  round(a.sick_allowed - coalesce(sum(x.hours) filter (where t.balance='sick' and x.status='approved'),0),2) sick_balance,
  round(a.personal_allowed - coalesce(sum(x.hours) filter (where t.balance='personal' and x.status='approved'),0),2) personal_balance
from a
left join public.absences x on x.employee_id = a.employee_id and x.start_date between a.start_date and a.end_date
left join public.leave_types t on t.code = x.leave_type_code
group by a.employee_id, a.school_year_id, a.sick_allowed, a.personal_allowed;
revoke all on public.leave_balance_summary from anon, authenticated;
grant select on public.leave_balance_summary to authenticated;
