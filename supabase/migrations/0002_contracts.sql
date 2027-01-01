-- Contracts, FTE and salary calculation. The arithmetic lives in src/lib/contracts.js.
create table public.salary_rules (
  school_year_id int primary key references public.school_years(id),
  full_time_hours numeric(5,2) not null default 40 check (full_time_hours > 0),
  full_time_periods numeric(5,2) check (full_time_periods > 0),
  term_days int check (term_days > 0),
  base_salary numeric(12,2) check (base_salary >= 0),
  step_amount numeric(12,2) not null default 0 check (step_amount >= 0),
  max_steps int check (max_steps >= 0),
  lanes jsonb not null default '[]' check (jsonb_typeof(lanes) = 'array'),
  updated_by text, updated_at timestamptz not null default now()
);

create table public.contracts (
  id serial primary key,
  employee_id text not null references public.employees(id),
  school_year_id int not null references public.school_years(id),
  position text not null,
  start_date date not null, end_date date not null,
  fte_method text not null check (fte_method in ('hours','periods','manual')),
  workload numeric(7,4) not null check (workload > 0),
  lane text not null default '',
  experience_years int not null default 0 check (experience_years >= 0),
  agreed_salary numeric(12,2) check (agreed_salary >= 0),
  agreed_reason text not null default '',
  stipends jsonb not null default '[]' check (jsonb_typeof(stipends) = 'array'),
  days_worked int check (days_worked > 0),
  pay_count int not null default 24 check (pay_count between 1 and 26),
  note text not null default '',
  status text not null default 'draft' check (status in ('draft','offered','signed','ended')),
  -- The calculated figures, frozen when the contract is offered or signed.
  figures jsonb,
  signed_on date, applied_at timestamptz, applied_by text,
  updated_by text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (end_date >= start_date),
  check (status not in ('offered','signed') or figures is not null),
  check (status <> 'signed' or signed_on is not null)
);
-- One current contract per person per year. End one before writing its replacement.
create unique index contracts_current_idx on public.contracts(employee_id, school_year_id) where status <> 'ended';
create index contracts_year_idx on public.contracts(school_year_id);

-- Administrators only: staff have no read policy on either table.
do $$ declare t text; begin
  foreach t in array array['salary_rules','contracts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy admin_all on public.%I for all to authenticated using ((select private.is_admin())) with check ((select private.is_admin()))', t);
  end loop;
end $$;
revoke all on sequence public.contracts_id_seq from anon;
grant usage, select on sequence public.contracts_id_seq to authenticated;
