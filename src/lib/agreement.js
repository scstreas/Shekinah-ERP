// Agreement templates: plain text with {{fields}} filled in from the contract.
//   "# Title"   centered title        "## 3. Heading"  section heading
//   "3.1 Text"  indented clause       "a. Text"  lettered item    "> Text"  indented paragraph
//   **bold**                         [[gap]] something the office still has to supply
import { PAY_TYPES, payItemAmount } from './contracts.js'

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const amount = (value) => (value === null || value === undefined ? '______' : money.format(value).replace(/\.00$/, ''))
const longDate = (value) =>
  value ? new Date(`${value}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' }) : '______'

export const FIELDS = {
  employee_name: 'Employee’s name', position: 'Position', school_year: 'School year', offer_date: 'Date offered',
  sign_by: 'Sign-by date', start_date: 'First day', end_date: 'Last day', fte: 'FTE', total: 'Contract total', compensation: 'Pay, installments and pay dates', classification: 'Exempt or Non-Exempt, and overtime',
  breakdown: 'What the total is made of', base_salary: 'Base salary', medical_allowance: 'Medical allowance',
  additional_pay: 'Additional pay', one_time: 'Sentence about one-time payments, if any', paychecks: 'Number of paychecks', paycheck: 'Amount of each paycheck',
}

export function agreementValues(contract, figures, { yearName, offeredOn }) {
  const describe = (list) => list.map((s) => `${amount(payItemAmount(s))} for ${s.name}`)
  const items = describe((contract.stipends ?? []).filter((s) => !s.oneTime))
  const oneTime = describe((contract.stipends ?? []).filter((s) => s.oneTime))
  const reduced = figures.proration !== 1 ? ', with base salary and medical allowance reduced for a partial year' : ''
  const overtime = 'Overtime is paid for all hours physically worked over 40 in a workweek, at one and one-half times the regular hourly rate.'
  const installments = `in ${contract.payCount ?? '______'} installments of ${amount(figures.perPaycheck)} on the 15th and 30th of each month`
  const extras = [...(figures.medical ? [`${amount(figures.medical)} medical allowance`] : []), ...items].join(', ')
  const breakdown = [`${amount(figures.baseSalary)} ${figures.payType === 'hourly' ? 'estimated wages' : 'base salary'}`, ...(extras ? [extras] : [])].join(', ') + reduced
  const compensation = figures.payType === 'hourly'
    ? `${figures.rate === null ? '______' : money.format(figures.rate)} per hour for hours worked, estimated at ${contract.hoursPerWeek || '______'} hours per week for ${contract.weeksPerYear || '______'} weeks${extras ? `, plus ${extras}${reduced}, payable ${installments}, with hourly wages paid on the same dates` : ', payable on the 15th and 30th of each month'}`
    : `${amount(figures.contractTotal)} (${breakdown}), payable ${installments}`
  return {
    compensation,
    classification: `This position is classified as ${PAY_TYPES[figures.payType]}. ${figures.payType === 'exempt' ? 'Exempt employees do not receive overtime pay.' : overtime}`,
    employee_name: contract.employeeName, position: contract.position, school_year: yearName,
    offer_date: longDate(offeredOn), sign_by: longDate(contract.signBy), start_date: longDate(contract.startDate), end_date: longDate(contract.endDate),
    fte: figures.fte === null ? '______' : `${Number((figures.fte * 100).toFixed(2))}%`,
    total: amount(figures.contractTotal), base_salary: amount(figures.baseSalary), medical_allowance: amount(figures.medical),
    additional_pay: items.join(', ') || 'none',
    one_time: oneTime.length ? `In addition, Shekinah will make a one-time payment of ${oneTime.join(' and ')}.` : '',
    breakdown,
    paychecks: String(contract.payCount ?? '______'), paycheck: amount(figures.perPaycheck),
  }
}

/** Splits a template into its opening and its "## " sections, in order. The opening has no heading. */
export function splitSections(body) {
  return body.split(/^(?=## )/m).filter((part) => part.trim()).map((part) => {
    const text = part.trim()
    return { heading: text.startsWith('## ') ? text.split('\n')[0].slice(3).trim() : '', text }
  })
}
export const OPENING = 'Opening'

/** Puts one person's reworded sections in place of the template's. */
export function customizeTemplate(body, custom = {}) {
  const sections = splitSections(body)
  const keys = sections.map((s) => s.heading || OPENING)
  return {
    body: sections.map((s) => custom[s.heading || OPENING]?.trim() || s.text).join('\n'),
    problems: Object.keys(custom).filter((key) => !keys.includes(key))
      .map((key) => `This contract has its own wording for “${key}”, which is no longer a section of the agreement. Edit or reset it`),
  }
}

/** Fills in the template. `problems` must be empty before an agreement can be offered. */
export function fillAgreement(template, values) {
  const unknown = new Set()
  const text = template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (whole, key) => {
    if (!Object.hasOwn(values, key)) { unknown.add(key); return whole }
    // Names and positions are typed in by people: keep them from being read as template markup.
    return String(values[key]).replace(/\s+/g, ' ').replace(/\*\*|\[\[|\]\]/g, '').trim()
  })
  const gaps = text.match(/\[\[[\s\S]*?\]\]/g) ?? []
  return {
    text,
    problems: [
      ...[...unknown].map((key) => `The template uses an unknown field, {{${key}}}`),
      ...(gaps.length ? [`The template still has ${gaps.length === 1 ? 'a gap' : `${gaps.length} gaps`} marked [[ ]]`] : []),
      ...(text.includes('______') ? ['Some details in the agreement are blank. Check the sign-by date'] : []),
    ],
  }
}
