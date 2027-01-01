// Run with: npm test
import assert from 'node:assert/strict'
import test from 'node:test'
import { agreementValues, customizeTemplate, fillAgreement } from './agreement.js'
import { calculateContract, calculateFte, paycheckDiffersFromPayroll, renewContract, scaleSalary } from './contracts.js'
import { payrollTotals } from './pay.js'

// Made-up amounts, not the school's.
const rules = {
  fullTimeHours: 40, fullTimeHoursDay: 7, fullTimePeriods: 8, termDays: 180, baseSalary: 30001, maxSteps: 10,
  medicalAllowance: 2000, medicalMinFte: 0.5, annualRaise: 0.03, contractStart: '2030-08-01', contractEnd: '2031-07-31',
  lanes: [{ name: 'None', ratio: 0.9, step: 300, aideAddOn: 0 }, { name: 'Bachelor’s', ratio: 1, step: 500, aideAddOn: 700 }],
}
const contract = { fteMethod: 'full', lane: 'Bachelor’s', experienceYears: 0, agreedSalary: null, stipends: [], daysWorked: null, payCount: 24 }
const figures = (changes, r = rules) => calculateContract({ ...contract, ...changes }, r)
const periods = (...types) => types.map((type) => ({ type, description: '' }))

test('FTE by every method, never above full time', () => {
  const fte = (fteMethod, workload, p) => calculateFte({ fteMethod, workload, periods: p }, rules)
  assert.equal(fte('full'), 1)
  assert.equal(fte('periods', null, periods('Other', 'Instruction', 'Instruction', 'Planning', 'Instruction', 'Not assigned', 'Not assigned', 'Instruction')), 0.75)
  assert.equal(fte('periods', null, periods('Not assigned')), null)
  assert.equal(fte('day', 3.5), 0.5)
  assert.equal(fte('hours', 50), 1)
  assert.equal(fte('manual', '0.57'), 0.57)
  assert.equal(fte('hours', ''), null)
  assert.equal(fte('periods', null, periods('Other', 'Other', 'Other', 'Other', 'Other')), 0.63) // two decimal places
  assert.equal(calculateFte({ fteMethod: 'day', workload: 6, fullLoad: 8 }, rules), 0.75) // this position's own full day
})

test('the scale rounds up to $5 and stops at the maximum years', () => {
  assert.equal(scaleSalary(rules, rules.lanes[1], 0), 30005)
  assert.equal(scaleSalary(rules, rules.lanes[0], 2), 27605) // 27,000.90 rounds up to 27,005
  assert.equal(scaleSalary(rules, rules.lanes[1], 25), 35005)
  assert.equal(scaleSalary({ ...rules, baseSalary: 30000 }, rules.lanes[1], 0), 30000)
})

test('aides use the first level plus an amount for their degree, both by FTE', () => {
  assert.equal(figures({ aide: true, experienceYears: 2, fteMethod: 'manual', workload: 0.2 }).baseSalary, 5661)
})

test('additional pay, hourly duties and medical allowance use total FTE', () => {
  const f = figures({ fteMethod: 'manual', workload: 0.4, stipends: [{ name: 'Registrar', hours: 10, weeks: 40, rate: 20, fte: 0.2 }, { name: 'Mentor', amount: '500' }] })
  assert.equal(f.fte, 0.6)
  assert.equal(f.baseSalary, 12002)
  assert.equal(f.medical, 1200)
  assert.equal(f.additional, 8500)
  assert.equal(f.contractTotal, 21702)
  assert.equal(figures({ fteMethod: 'manual', workload: 0.49 }).medical, 0)
  assert.equal(figures({ medical: false }).medical, 0)
})

test('hourly staff are paid by the hour, plus any fixed pay', () => {
  const hourly = { payType: 'hourly', hourlyRate: 20, hoursPerWeek: 30, weeksPerYear: 40, fteMethod: 'hours', workload: 30, lane: '' }
  const f = figures(hourly)
  assert.deepEqual([f.fte, f.baseSalary, f.medical, f.contractTotal, f.fixedAnnual, f.perPaycheck, f.missing.length], [0.75, 24000, 1500, 25500, 1500, 62.5, 0])
  const pay = payrollTotals([45 * 60, 30 * 60], { annualSalary: 1560, fte: 0.75, hourlyRate: 20 })
  assert.deepEqual([pay.regularPay, pay.hourlyRate, pay.overtimePay], [1465, 21, 157.5])
  assert.equal(payrollTotals([600], { annualSalary: null, fte: 1, hourlyRate: 20 }).grossPay, 200)
  assert.equal(payrollTotals([600], {}).grossPay, null)
  assert.equal(renewContract({ ...contract, ...hourly }, f, rules).hourlyRate, 20.6)
  assert.equal(figures({ ...hourly, hourlyRate: '' }).missing.length, 1)
  const words = agreementValues({ ...contract, ...hourly }, f, { yearName: 'x', offeredOn: '2030-05-01' })
  assert.match(words.compensation, /^\$20\.00 per hour for hours worked, estimated at 30 hours per week for 40 weeks, plus \$1,500 medical allowance/)
  assert.match(words.classification, /Non-Exempt hourly\. Overtime/)
})

test('exempt pay under the federal weekly minimum is pointed out', () => {
  assert.equal(figures({ payType: 'exempt' }).belowExemptMinimum, true)
  assert.equal(figures({ payType: 'exempt', agreedSalary: 40000 }).belowExemptMinimum, false)
  assert.equal(figures({}).belowExemptMinimum, false)
})

test('a partial year reduces salary and medical, not additional pay', () => {
  const f = figures({ daysWorked: 90, stipends: [{ name: 'Drama', amount: 1000 }], payCount: 12 })
  assert.equal(f.contractTotal, 17002.5)
  assert.equal(f.perPaycheck, 1416.88)
  assert.equal(figures({ daysWorked: 200 }).missing.length, 1)
})

test('an agreed salary replaces the scale, with a reason', () => {
  assert.equal(figures({ agreedSalary: 31000 }).missing.length, 1)
  assert.deepEqual(figures({ agreedSalary: 31000, agreedReason: 'Board decision' }).missing, [])
  assert.deepEqual(figures({ agreedSalary: 31000, lane: '' }).missing, [])
})

test('nothing is guessed when the rules are blank', () => {
  const f = figures({}, { lanes: [] })
  assert.equal(f.contractTotal, null)
  assert.equal(f.missing.length, 1)
  assert.equal(figures({ lane: 'Removed' }).contractTotal, null)
})

test('renewal adds a year on the scale and the yearly increase to agreed pay', () => {
  const scale = renewContract({ ...contract, experienceYears: 4 }, figures({ experienceYears: 4 }), rules)
  assert.equal(scale.experienceYears, 5)
  assert.equal(scale.startDate, '2030-08-01')
  const old = { ...contract, lane: '', agreedSalary: 38000 }
  const next = renewContract(old, calculateContract(old, rules), { ...rules, medicalAllowance: 2400 })
  assert.equal(calculateContract(next, { ...rules, medicalAllowance: 2400 }).annualTotal, 41200) // 40,000 × 1.03
})

test('matches the payroll page for a full-year, 24-paycheck contract', () => {
  const f = figures({ fteMethod: 'day', workload: 5 })
  const pay = payrollTotals([0, 0], { annualSalary: f.annualTotal, fte: f.fte })
  assert.ok(Math.abs(pay.regularPay - f.perPaycheck) < 0.011)
  assert.equal(paycheckDiffersFromPayroll(f), false)
  assert.equal(paycheckDiffersFromPayroll(figures({ payCount: 18 })), true)
})

test('one-time payments stay out of paychecks, payroll and renewals', () => {
  const stipends = [{ name: 'moving', amount: 5000, oneTime: true }, { name: 'Dean', amount: 1000 }]
  const f = figures({ stipends })
  assert.equal(f.annualTotal, 33005)
  assert.equal(f.oneTime[0].amount, 5000)
  assert.equal(renewContract({ ...contract, stipends }, f, rules).stipends.length, 1)
})

test('one person’s wording replaces only its section', () => {
  const body = '# Title\nIntro\n## 3. Pay\n3.1 Shared\n## 4. Benefits\n4.1 Shared'
  assert.equal(customizeTemplate(body).body, body)
  assert.equal(customizeTemplate(body, { '3. Pay': '## 3. Pay\n3.1 Custom' }).body, body.replace('3.1 Shared', '3.1 Custom'))
  assert.equal(customizeTemplate(body, { '9. Gone': 'x' }).problems.length, 1)
})

test('agreement fields fill once and gaps block an offer', () => {
  const c = { ...contract, employeeName: 'A {{total}} [[x]] **B**', position: 'Teacher', startDate: '2030-08-01', endDate: '2031-07-31', signBy: '2030-06-01' }
  const values = agreementValues(c, figures({}), { yearName: '2030-31', offeredOn: '2030-05-01' })
  const good = fillAgreement('{{employee_name}} earns {{total}} ({{breakdown}}) by {{sign_by}}', values)
  assert.equal(good.text, 'A {{total}} x B earns $32,005 ($30,005 base salary, $2,000 medical allowance) by June 1, 2030')
  assert.deepEqual(good.problems, [])
  assert.equal(fillAgreement('{{nope}} [[missing page]]', values).problems.length, 2)
  assert.equal(fillAgreement('{{sign_by}}', { ...values, sign_by: '______' }).problems.length, 1)
})
