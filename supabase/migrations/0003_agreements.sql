-- Salary scale by education level, employee credentials, job descriptions, agreement templates,
-- PDF agreements and electronic signatures. Arithmetic is in src/lib/contracts.js.

-- Files are kept in the database so a signed agreement and its record are saved together.
create table public.files (
  id serial primary key, name text not null, mime text not null, data bytea not null,
  sha256 text not null, created_by text, created_at timestamptz not null default now()
);
create table public.job_descriptions (
  id serial primary key, title text not null, category text not null default '', body text not null default '',
  salary_low numeric(12,2), salary_high numeric(12,2), salary_note text not null default '',
  file_id int references public.files(id), active boolean not null default true,
  updated_by text, updated_at timestamptz not null default now(),
  check (salary_high >= salary_low)
);
create table public.agreement_templates (
  id serial primary key, name text not null, body text not null, active boolean not null default true,
  updated_by text, updated_at timestamptz not null default now()
);
create table public.employee_profiles (
  employee_id text primary key references public.employees(id) on delete cascade,
  position text not null default '', lane text not null default '',
  experience_years int not null default 0 check (experience_years between 0 and 60),
  aide boolean not null default false,
  job_description_id int references public.job_descriptions(id),
  updated_by text, updated_at timestamptz not null default now()
);
create table public.credentials (
  id serial primary key, employee_id text not null references public.employees(id) on delete cascade,
  kind text not null, name text not null, issuer text not null default '', number text not null default '',
  issued_on date, expires_on date, file_id int references public.files(id), note text not null default '',
  updated_by text, updated_at timestamptz not null default now(),
  check (expires_on >= issued_on)
);
create index credentials_employee_idx on public.credentials(employee_id);

-- base_salary is the starting salary the scale is built on. Each education level is a multiple of it.
alter table public.salary_rules
  drop column step_amount,
  alter column full_time_periods set default 8,
  add column full_time_hours_day numeric(4,2) not null default 7 check (full_time_hours_day > 0),
  add column medical_allowance numeric(12,2) not null default 0 check (medical_allowance >= 0),
  add column medical_min_fte numeric(4,3) not null default 0.5 check (medical_min_fte >= 0),
  add column annual_raise numeric(5,4) not null default 0 check (annual_raise >= 0),
  add column add_ons jsonb not null default '[]' check (jsonb_typeof(add_ons) = 'array'),
  add column contract_start date, add column contract_end date,
  add check (contract_end > contract_start);

alter table public.contracts
  drop constraint contracts_fte_method_check,
  add check (fte_method in ('full','periods','day','hours','manual')),
  add column periods jsonb not null default '[]' check (jsonb_typeof(periods) = 'array'),
  add column aide boolean not null default false,
  add column medical boolean not null default true,
  add column job_description_id int references public.job_descriptions(id),
  add column template_id int references public.agreement_templates(id),
  add column sign_by date,
  -- Sections reworded for this person only: { "heading": "text" }. Everything else follows the template.
  add column custom_sections jsonb not null default '{}' check (jsonb_typeof(custom_sections) = 'object'),
  add column renewed_from int references public.contracts(id) on delete set null,
  add column document_id int references public.files(id),       -- as offered
  add column signed_file_id int references public.files(id);    -- with signatures, or a scan

create table public.contract_signatures (
  contract_id int not null references public.contracts(id),
  party text not null check (party in ('staff','school')),
  name text not null, title text not null default '',
  user_id text not null, email text not null,
  signed_at timestamptz not null default now(), ip text not null default '', user_agent text not null default '',
  document_sha256 text not null,
  primary key (contract_id, party)
);

-- Administrators only. Staff reach their own agreements through the app's server, never directly.
do $$ declare t text; begin
  foreach t in array array['files','job_descriptions','agreement_templates','employee_profiles','credentials','contract_signatures'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy admin_all on public.%I for all to authenticated using ((select private.is_admin())) with check ((select private.is_admin()))', t);
  end loop;
end $$;
-- Signatures and stored files can't be changed or removed, even by an administrator's own session.
revoke update, delete on public.contract_signatures, public.files from authenticated;
revoke insert on public.contract_signatures from authenticated;
revoke all on sequence public.files_id_seq, public.job_descriptions_id_seq, public.agreement_templates_id_seq, public.credentials_id_seq from anon;
grant usage, select on sequence public.files_id_seq, public.job_descriptions_id_seq, public.agreement_templates_id_seq, public.credentials_id_seq to authenticated;
