// Overtime and pay rules, taken straight from the school's Excel timecard:
//
//   Overtime is hours physically worked over 40 in a (Sunday–Saturday) week.
//   Hourly rate   = Annual salary / (2080 × FTE)
//   Regular pay   = Annual salary / 24            (the set salary, every payroll)
//   Overtime pay  = Overtime hours × hourly rate × 1.5
//   Total gross   = Regular pay + Overtime pay
//
// Hourly staff: regular pay = hours up to 40 a week × hourly rate + any fixed yearly pay / 24, and the
// fixed pay counts toward the overtime rate the same way a salary does.

export const WEEKLY_OVERTIME_THRESHOLD = 40
export const OVERTIME_MULTIPLIER = 1.5
export const PAYROLLS_PER_YEAR = 24
export const FULL_TIME_HOURS_PER_YEAR = 2080

export const weekOvertime = (hours) => (hours > WEEKLY_OVERTIME_THRESHOLD ? hours - WEEKLY_OVERTIME_THRESHOLD : 0)

/**
 * Payroll totals for one employee.
 * @param {number[]} weekMinutes worked minutes for each week in the payroll
 * @param {{ annualSalary?: number | null, fte?: number | null, hourlyRate?: number | null }} employee
 */
export function payrollTotals(weekMinutes, { annualSalary, fte, hourlyRate: wage } = {}) {
  const weekHours = weekMinutes.map((m) => m / 60)
  const overtimeByWeek = weekHours.map(weekOvertime)
  const totalHours = weekHours.reduce((a, b) => a + b, 0)
  const overtimeHours = overtimeByWeek.reduce((a, b) => a + b, 0)
  const salary = Number(annualSalary) || 0
  const ratio = Number(fte ?? 1)
  const rate = Number(wage) || 0
  const isHourly = rate > 0
  const hasSalary = (isHourly || salary > 0) && Number.isFinite(ratio) && ratio > 0

  const hourlyRate = hasSalary ? rate + salary / (FULL_TIME_HOURS_PER_YEAR * ratio) : null
  const regularPay = hasSalary ? (totalHours - overtimeHours) * rate + salary / PAYROLLS_PER_YEAR : null
  const overtimePay = hasSalary ? overtimeHours * hourlyRate * OVERTIME_MULTIPLIER : null

  return {
    weekHours,
    overtimeByWeek,
    totalHours,
    overtimeHours,
    regularHours: totalHours - overtimeHours,
    hasSalary,
    isHourly,
    annualSalary: hasSalary && salary > 0 ? salary : null,
    fte: ratio,
    hourlyRate,
    regularPay,
    overtimePay,
    grossPay: hasSalary ? regularPay + overtimePay : null,
  }
}
