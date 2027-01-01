-- Exempt salary, non-exempt salary and non-exempt hourly pay; a full-time load per position;
-- medical allowance set per employee; FTE kept to two decimal places.

-- For hourly staff, annual_salary holds only fixed yearly pay on top of wages, such as a medical allowance.
alter table public.employees
  add column hourly_rate numeric(8,2) check (hourly_rate > 0),
  add constraint employees_hourly_is_non_exempt check (hourly_rate is null or non_exempt),
  add constraint employees_fte_two_places check (fte = round(fte, 2));
alter table public.leave_balances add constraint leave_fte_two_places check (leave_fte = round(leave_fte, 2));
alter table public.employee_profiles add column medical boolean not null default true;
alter table public.contracts
  add column pay_type text not null default 'salary' check (pay_type in ('exempt','salary','hourly')),
  add column hourly_rate numeric(8,2) check (hourly_rate > 0),
  add column hours_per_week numeric(5,2) check (hours_per_week > 0 and hours_per_week <= 80),
  add column weeks_per_year int check (weeks_per_year between 1 and 53),
  -- Full-time periods, hours per day or hours per week for this position; null follows the year's rule.
  add column full_load numeric(5,2) check (full_load > 0);
