// FTE and salary rules for contracts, taken from the school's salary workbook. Used by the screen
// (live preview) and the server (the saved figures).
//
//   Position FTE    = full day, assigned periods / 8, hours per day / 7, hours per week / 40, or typed in
//   Salary scale    = (starting salary × education ratio, rounded up to $5) + yearly step × years of service
//   Base salary     = scale × position FTE, or the agreed amount. Aides use the first level's scale
//                     plus a flat amount for their own degree.
//   Medical         = allowance × total FTE, when total FTE reaches the minimum
//   Annual total    = base salary + medical + additional pay (one-time payments are kept apart)
//   Contract total  = (base + medical) × days on duty / days in the term + additional pay
//   Each paycheck   = contract total / number of paychecks
import { FULL_TIME_HOURS_PER_YEAR, PAYROLLS_PER_YEAR } from './pay.js'

export const FTE_METHODS = { full: 'Full-day assignment', periods: 'Secondary periods', day: 'Hours per day', hours: 'Hours per week', manual: 'Enter FTE by hand' }
export const PERIOD_TYPES = ['Instruction', 'Planning', 'Other', 'Not assigned']
export const MAX_FTE = 1.5

const blank = (value) => value === null || value === undefined || value === ''
const num = (value) => (blank(value) || !Number.isFinite(Number(value)) ? null : Number(value))
const clean = (value) => Number(value.toPrecision(12)) // drops floating-point dust before rounding
const round = (value, places) => Math.round(clean(value * 10 ** places)) / 10 ** places
const cents = (value) => round(value, 2)
const upToFive = (value) => Math.ceil(clean(value / 5)) * 5

export const assignedPeriods = (periods) => (periods ?? []).filter((p) => p.type && p.type !== 'Not assigned').length

export function calculateFte({ fteMethod, workload, periods }, rules) {
  if (fteMethod === 'full') return 1
  const amount = fteMethod === 'periods' ? assignedPeriods(periods) : num(workload)
  if (!amount || amount < 0) return null
  if (fteMethod === 'manual') return round(amount, 4)
  const full = num({ periods: rules?.fullTimePeriods, day: rules?.fullTimeHoursDay, hours: rules?.fullTimeHours }[fteMethod])
  // Work beyond a full assignment is paid separately, so it doesn't raise FTE above 1.
  return full ? Math.min(1, round(amount / full, 4)) : null
}

/** Full-time salary for an education level and years of service; null until the scale is set up. */
export function scaleSalary(rules, lane, years) {
  const start = num(rules?.baseSalary)
  if (start === null || !lane) return null
  const counted = blank(rules.maxSteps) ? years : Math.min(years, Number(rules.maxSteps))
  return cents(upToFive(start * (num(lane.ratio) ?? 0)) + counted * (num(lane.step) ?? 0))
}

/** Additional pay: a flat amount, or hours per week × weeks × hourly rate. */
export function payItemAmount(item) {
  if (blank(item.rate)) return num(item.amount) ?? 0
  return cents((num(item.hours) ?? 0) * (num(item.weeks) ?? 0) * num(item.rate))
}

/** Works out every figure on a contract. `missing` lists what still has to be entered; figures are null until then. */
export function calculateContract(contract, rules) {
  const missing = []
  const all = (contract.stipends ?? []).map((s) => ({ name: s.name, amount: payItemAmount(s), fte: num(s.fte) ?? 0, oneTime: s.oneTime === true }))
  const items = all.filter((i) => !i.oneTime)
  const oneTime = all.filter((i) => i.oneTime)
  const positionFte = calculateFte(contract, rules)
  if (positionFte === null) missing.push(contract.fteMethod === 'periods' ? 'Assign at least one period' : 'Enter the workload')
  const fte = positionFte === null ? null : round(items.reduce((sum, i) => sum + i.fte, positionFte), 4)
  if (fte > MAX_FTE) missing.push(`FTE can’t be more than ${MAX_FTE * 100}%`)

  const agreed = num(contract.agreedSalary)
  const lanes = rules?.lanes ?? []
  const lane = lanes.find((l) => l.name === contract.lane) ?? null
  const fullTimeSalary = scaleSalary(rules, contract.aide ? lanes[0] : lane, num(contract.experienceYears) ?? 0)
  const aideAddOn = contract.aide ? num(lane?.aideAddOn) ?? 0 : 0
  const ruleSalary = fullTimeSalary === null || positionFte === null || !lane ? null : cents(fullTimeSalary * positionFte + aideAddOn)
  if (agreed === null && ruleSalary === null && positionFte !== null) {
    missing.push(num(rules?.baseSalary) === null || !lanes.length ? 'Enter an agreed salary, or set up the salary scale' : 'Choose an education level, or enter an agreed salary')
  }
  if (agreed !== null && ruleSalary !== null && agreed !== ruleSalary && !contract.agreedReason?.trim()) {
    missing.push('Give a reason for a salary that differs from the scale')
  }

  const baseSalary = agreed ?? ruleSalary
  const getsMedical = contract.medical !== false && fte !== null && fte >= (num(rules?.medicalMinFte) ?? 0)
  const medical = getsMedical ? cents((num(rules?.medicalAllowance) ?? 0) * Math.min(1, fte)) : 0
  const additional = cents(items.reduce((sum, i) => sum + i.amount, 0))

  const termDays = num(rules?.termDays)
  const daysWorked = num(contract.daysWorked)
  if (daysWorked !== null && !termDays) missing.push('Set the days in the term under Salary rules')
  else if (daysWorked !== null && daysWorked > termDays) missing.push(`Days on duty can’t be more than the ${termDays} days in the term`)
  const proration = daysWorked !== null && termDays ? daysWorked / termDays : 1
  const payCount = num(contract.payCount)
  if (!payCount) missing.push('Enter the number of paychecks')

  const annualTotal = baseSalary === null ? null : cents(baseSalary + medical + additional)
  const contractTotal = baseSalary === null ? null : cents((baseSalary + medical) * proration + additional)
  return {
    positionFte, fte, fullTimeSalary, aideAddOn, ruleSalary, isAgreed: agreed !== null, baseSalary, medical, items, additional, oneTime,
    annualTotal, proration, contractTotal, payCount,
    perPaycheck: contractTotal === null || !payCount ? null : cents(contractTotal / payCount),
    hourlyRate: annualTotal === null || !fte ? null : cents(annualTotal / (FULL_TIME_HOURS_PER_YEAR * fte)),
    missing,
  }
}

/** True when the payroll page (annual salary ÷ 24, every payroll) would pay something other than the contract's paycheck. */
export function paycheckDiffersFromPayroll(figures) {
  if (!figures || figures.annualTotal === null || figures.perPaycheck === null) return false
  return Math.abs(figures.annualTotal / PAYROLLS_PER_YEAR - figures.perPaycheck) > 0.011
}

/**
 * Next year's version of a contract, as a draft. Scale salaries move up a year of service; agreed
 * salaries (office staff) rise by the yearly increase, counting the medical allowance as part of pay.
 */
export function renewContract(old, oldFigures, rules) {
  const next = {
    ...old, experienceYears: Math.min(60, old.experienceYears + 1), daysWorked: null, note: '',
    startDate: rules.contractStart, endDate: rules.contractEnd, stipends: (old.stipends ?? []).filter((s) => !s.oneTime),
  }
  if (blank(old.agreedSalary)) return next
  const raise = num(rules.annualRaise) ?? 0
  const { medical } = calculateContract(next, rules)
  next.agreedSalary = Math.max(0, cents((oldFigures.baseSalary + oldFigures.medical) * (1 + raise) - medical))
  next.agreedReason = `Renewed with a ${round(raise * 100, 2)}% increase`
  return next
}
