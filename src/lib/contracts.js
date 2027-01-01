// FTE and salary rules for contracts. Used by the screen (live preview) and the server (the saved figures).
//
//   FTE             = weekly hours / full-time hours, or class periods / full teaching load, or typed in
//   Full-time salary = base + step amount × years of experience (up to the maximum) + education level
//   Annual salary   = full-time salary × FTE, or the agreed amount
//   Annual total    = annual salary + stipends
//   Contract total  = annual total × days on duty / days in the term (partial year only)
//   Each paycheck   = contract total / number of paychecks
import { FULL_TIME_HOURS_PER_YEAR, PAYROLLS_PER_YEAR } from './pay.js'

export const FTE_METHODS = { hours: 'Weekly hours', periods: 'Class periods', manual: 'Enter FTE by hand' }
export const MAX_FTE = 1.5

const blank = (value) => value === null || value === undefined || value === ''
const num = (value) => (blank(value) || !Number.isFinite(Number(value)) ? null : Number(value))
const round = (value, places) => {
  const scale = 10 ** places
  return Math.round(Number((value * scale).toPrecision(12))) / scale
}
const cents = (value) => round(value, 2)

export function calculateFte(method, workload, rules) {
  const amount = num(workload)
  if (amount === null || amount <= 0) return null
  const full = method === 'hours' ? num(rules?.fullTimeHours) : method === 'periods' ? num(rules?.fullTimePeriods) : 1
  return full ? round(amount / full, 4) : null
}

/** Works out every figure on a contract. `missing` lists what still has to be entered; figures are null until then. */
export function calculateContract(contract, rules) {
  const missing = []
  const fte = calculateFte(contract.fteMethod, contract.workload, rules)
  if (fte === null) {
    missing.push(contract.fteMethod === 'periods' && !num(rules?.fullTimePeriods) ? 'Set a full teaching load under Salary rules' : 'Enter the workload')
  } else if (fte > MAX_FTE) missing.push(`FTE can’t be more than ${MAX_FTE * 100}%`)

  const base = num(rules?.baseSalary)
  const years = num(contract.experienceYears) ?? 0
  const steps = blank(rules?.maxSteps) ? years : Math.min(years, Number(rules.maxSteps))
  const lane = contract.lane ? rules?.lanes?.find((l) => l.name === contract.lane) : null
  if (contract.lane && !lane) missing.push(`“${contract.lane}” isn’t an education level under Salary rules`)
  const experiencePay = cents(steps * (num(rules?.stepAmount) ?? 0))
  const lanePay = num(lane?.amount) ?? 0
  const fullTimeSalary = base === null ? null : cents(base + experiencePay + lanePay)
  const scaleSalary = fullTimeSalary === null || fte === null ? null : cents(fullTimeSalary * fte)

  const agreed = num(contract.agreedSalary)
  const annualSalary = agreed ?? scaleSalary
  if (agreed === null && base === null) missing.push('Enter an agreed salary, or set a base salary under Salary rules')
  if (agreed !== null && scaleSalary !== null && agreed !== scaleSalary && !contract.agreedReason?.trim()) {
    missing.push('Give a reason for a salary that differs from the salary rules')
  }

  const stipendTotal = cents((contract.stipends ?? []).reduce((sum, s) => sum + (num(s.amount) ?? 0), 0))
  const termDays = num(rules?.termDays)
  const daysWorked = num(contract.daysWorked)
  if (daysWorked !== null && !termDays) missing.push('Set the days in the term under Salary rules')
  else if (daysWorked !== null && daysWorked > termDays) missing.push(`Days on duty can’t be more than the ${termDays} days in the term`)
  const proration = daysWorked !== null && termDays ? daysWorked / termDays : 1
  const payCount = num(contract.payCount)
  if (!payCount) missing.push('Enter the number of paychecks')

  const annualTotal = annualSalary === null ? null : cents(annualSalary + stipendTotal)
  const contractTotal = annualTotal === null ? null : cents(annualTotal * proration)
  const perPaycheck = contractTotal === null || !payCount ? null : cents(contractTotal / payCount)
  return {
    fte, base, steps, experiencePay, lanePay, fullTimeSalary, scaleSalary, annualSalary, stipendTotal,
    annualTotal, proration, contractTotal, payCount, perPaycheck,
    hourlyRate: annualTotal === null || !fte ? null : cents(annualTotal / (FULL_TIME_HOURS_PER_YEAR * fte)),
    missing,
  }
}

/** True when the payroll page (annual salary ÷ 24, every payroll) would pay something other than the contract's paycheck. */
export function paycheckDiffersFromPayroll(figures) {
  if (!figures || figures.annualTotal === null || figures.perPaycheck === null) return false
  return Math.abs(figures.annualTotal / PAYROLLS_PER_YEAR - figures.perPaycheck) > 0.011
}
