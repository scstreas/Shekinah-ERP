// Run with: npm test
import assert from 'node:assert/strict'
import test from 'node:test'
import { calculateContract, calculateFte, paycheckDiffersFromPayroll } from './contracts.js'
import { payrollTotals } from './pay.js'

// Made-up amounts, not the school's.
const rules = {
  fullTimeHours: 40, fullTimePeriods: 7, termDays: 180, baseSalary: 30000, stepAmount: 500, maxSteps: 10,
  lanes: [{ name: 'Master’s', amount: 2000 }],
}
const contract = { fteMethod: 'hours', workload: 40, lane: '', experienceYears: 0, agreedSalary: null, stipends: [], daysWorked: null, payCount: 24 }
const figures = (changes, r = rules) => calculateContract({ ...contract, ...changes }, r)

test('FTE by hours, periods and by hand', () => {
  assert.equal(calculateFte('hours', 30, rules), 0.75)
  assert.equal(calculateFte('periods', 5, rules), 0.7143)
  assert.equal(calculateFte('manual', '0.6', rules), 0.6)
  assert.equal(calculateFte('hours', '', rules), null)
  assert.equal(calculateFte('periods', 5, { ...rules, fullTimePeriods: null }), null)
})

test('full-time salary from base, steps and education', () => {
  const f = figures({ experienceYears: 4, lane: 'Master’s' })
  assert.equal(f.fullTimeSalary, 34000)
  assert.equal(f.annualSalary, 34000)
  assert.equal(f.perPaycheck, 1416.67)
  assert.deepEqual(f.missing, [])
})

test('experience stops at the maximum, and blank means no maximum', () => {
  assert.equal(figures({ experienceYears: 25 }).fullTimeSalary, 35000)
  assert.equal(figures({ experienceYears: 25 }, { ...rules, maxSteps: '' }).fullTimeSalary, 42500)
  assert.equal(figures({ experienceYears: 25 }, { ...rules, maxSteps: 0 }).fullTimeSalary, 30000)
})

test('part time, stipends and a partial year', () => {
  const f = figures({ workload: 20, stipends: [{ name: 'Coaching', amount: '1200' }], daysWorked: 90, payCount: 12 })
  assert.equal(f.annualSalary, 15000)
  assert.equal(f.annualTotal, 16200) // stipends aren't reduced by FTE
  assert.equal(f.contractTotal, 8100)
  assert.equal(f.perPaycheck, 675)
})

test('an agreed salary replaces the rules, with a reason', () => {
  assert.equal(figures({ agreedSalary: 31000 }).missing.length, 1)
  const f = figures({ agreedSalary: 31000, agreedReason: 'Board decision' })
  assert.equal(f.annualSalary, 31000)
  assert.deepEqual(f.missing, [])
  assert.deepEqual(figures({ agreedSalary: 31000 }, { fullTimeHours: 40, lanes: [] }).missing, [])
})

test('nothing is guessed when the rules are blank', () => {
  const f = figures({}, { fullTimeHours: 40, lanes: [] })
  assert.equal(f.annualSalary, null)
  assert.equal(f.perPaycheck, null)
  assert.equal(f.missing.length, 1)
  assert.equal(figures({ daysWorked: 90 }, { ...rules, termDays: null }).missing.length, 1)
  assert.equal(figures({ daysWorked: 200 }).missing.length, 1)
  assert.equal(figures({ lane: 'Removed' }).missing.length, 1)
})

test('matches the payroll page for a full-year, 24-paycheck contract', () => {
  const f = figures({ workload: 30, experienceYears: 3 })
  const pay = payrollTotals([0, 0], { annualSalary: f.annualTotal, fte: f.fte })
  assert.ok(Math.abs(pay.regularPay - f.perPaycheck) < 0.011)
  assert.ok(Math.abs(pay.hourlyRate - f.hourlyRate) < 0.011)
  assert.equal(paycheckDiffersFromPayroll(f), false)
  assert.equal(paycheckDiffersFromPayroll(figures({ payCount: 18 })), true)
})
