import { useState } from 'react'
import { api, download, readUpload } from '../lib/api.js'
import { OPENING, splitSections } from '../lib/agreement.js'
import { calculateContract, FTE_METHODS, PAY_TYPES, paycheckDiffersFromPayroll, payItemAmount, PERIOD_TYPES, scaleSalary } from '../lib/contracts.js'
import { formatFte, formatMoney, formatRange, formatShortDate } from '../lib/format.js'
import { AgreementTemplates, JobDescriptions } from './ContractLibrary.jsx'
import { Check, Field, FileField, Select, useRecords } from './fields.jsx'
import { ErrorBanner, today } from './ui.jsx'

const SECTIONS = [['contracts', 'Contracts'], ['rules', 'Salary rules'], ['jobs', 'Job descriptions'], ['templates', 'Agreement wording']]
const PILL = { draft: ['open', 'Draft'], offered: ['submitted', 'Offered'], signed: ['approved', 'Signed'], ended: ['returned', 'Ended'] }
const FULL_LOAD = { periods: ['fullTimePeriods', 'Full-time periods'], day: ['fullTimeHoursDay', 'Full-time hours per day'], hours: ['fullTimeHours', 'Full-time hours per week'] }
const WORKLOAD = { day: 'Hours per day', hours: 'Hours per week', manual: 'FTE (1 = full time)' }
const range = (low, high) => (low !== null && high !== null ? `${formatMoney(low)} to ${formatMoney(high)}` : formatMoney(low ?? high))

/** Additional pay: flat amounts, or hours × weeks × rate. */
function AdditionalPay({ items, onChange, addOns }) {
  const set = (i, changes) => onChange(items.map((item, j) => (i === j ? { ...item, ...changes } : item)))
  const unused = addOns.filter((a) => !items.some((i) => i.name === a.name))
  const isHourly = (item) => item.rate !== undefined
  return (
    <>
      {items.map((item, i) => (
        <div className="holiday-form contract-amount" key={i}>
          <label className="stack-field grow"><span>Additional pay for</span><input type="text" required maxLength={80} placeholder="Dean of Students" value={item.name} onChange={(e) => set(i, { name: e.target.value })} /></label>
          {(isHourly(item) ? [['hours', 'Hours per week', '0.25'], ['weeks', 'Weeks', '1'], ['rate', 'Hourly rate', '0.01']] : [['amount', 'Amount per year', '0.01']]).map(([key, label, step]) => (
            <label className={`stack-field ${isHourly(item) ? 'short' : ''}`} key={key}><span>{label}</span><input type="number" required min="0" step={step} value={item[key] ?? ''} onChange={(e) => set(i, { [key]: e.target.value })} /></label>
          ))}
          {!isHourly(item) && <label className="check-field"><input type="checkbox" checked={item.oneTime === true} onChange={(e) => set(i, { oneTime: e.target.checked, fte: '' })} /><span>One time</span></label>}
          <label className="stack-field short"><span>Adds FTE</span><input type="number" min="0" max="1" step="0.01" placeholder="0" value={item.fte ?? ''} onChange={(e) => set(i, { fte: e.target.value })} /></label>
          <span className="contract-item-total">{formatMoney(payItemAmount(item))}</span>
          <button type="button" className="text-button" aria-label={`Remove ${item.name || 'item'}`} onClick={() => onChange(items.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <div className="contract-buttons">
        {unused.map((a) => <button key={a.name} type="button" className="text-button" onClick={() => onChange([...items, { name: a.name, amount: a.amount }])}>+ {a.name}</button>)}
        <button type="button" className="text-button" onClick={() => onChange([...items, { name: '', amount: '' }])}>+ Other amount</button>
        <button type="button" className="text-button" onClick={() => onChange([...items, { name: '', hours: '', weeks: '', rate: '' }])}>+ Hourly duty</button>
      </div>
    </>
  )
}

function Periods({ periods, onChange }) {
  const set = (i, changes) => onChange(periods.map((p, j) => (i === j ? { ...p, ...changes } : p)))
  return (
    <div className="contract-periods">
      {periods.map((p, i) => (
        <div key={i}>
          <strong>{i + 1}</strong>
          <select aria-label={`Period ${i + 1} type`} value={p.type} onChange={(e) => set(i, { type: e.target.value })}>{PERIOD_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
          <input type="text" aria-label={`Period ${i + 1} description`} placeholder={p.type === 'Instruction' ? 'Class' : ''} maxLength={80} value={p.description} onChange={(e) => set(i, { description: e.target.value })} />
        </div>
      ))}
    </div>
  )
}

/** Lets the office reword any section for this person. Untouched sections keep following the shared wording. */
function Wording({ template, custom, onChange }) {
  const [open, setOpen] = useState('')
  const sections = splitSections(template.body).map((s) => ({ ...s, key: s.heading || OPENING }))
  const orphans = Object.keys(custom).filter((key) => !sections.some((s) => s.key === key))
  const reset = (key) => { const { [key]: _removed, ...rest } = custom; onChange(rest); setOpen('') }
  return (
    <div className="contract-wording">
      <p className="muted-note">Open a section to reword it for this person only, such as salary or benefits. Fields like {'{{total}}'} still fill in from this contract. Custom wording carries over when you renew.</p>
      {[...sections, ...orphans.map((key) => ({ key, text: custom[key], orphan: true }))].map((s) => {
        const changed = Object.hasOwn(custom, s.key)
        return (
          <div key={s.key}>
            <button type="button" className="text-button" aria-expanded={open === s.key} onClick={() => setOpen(open === s.key ? '' : s.key)}>{s.key}</button>
            {changed && <small className="role-chip small">{s.orphan ? 'No longer in the agreement' : 'Customized'}</small>}
            {open === s.key && (
              <>
                <textarea aria-label={`${s.key} wording`} rows={Math.min(22, 4 + Math.ceil((custom[s.key] ?? s.text).length / 90))} maxLength={20000} value={custom[s.key] ?? s.text} onChange={(e) => onChange({ ...custom, [s.key]: e.target.value })} />
                {changed && <button type="button" className="text-button" onClick={() => reset(s.key)}>Use the shared wording</button>}
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

function Figures({ figures: f }) {
  const line = (label, value, strong) => <div key={label} className={strong ? 'is-total' : ''}><dt>{label}</dt><dd>{value}</dd></div>
  return (
    <div className="contract-figures">
      <dl>
        {line(f.fte !== f.positionFte ? 'FTE, with additional duties' : 'FTE', f.fte === null ? '—' : formatFte(f.fte))}
        {f.fullTimeSalary !== null && line('Full-time salary on the scale', formatMoney(f.fullTimeSalary))}
        {f.aideAddOn > 0 && line('Aide amount for degree', formatMoney(f.aideAddOn))}
        {f.isAgreed && f.ruleSalary !== null && line('Scale salary at this FTE', formatMoney(f.ruleSalary))}
        {line(f.payType === 'hourly' ? 'Estimated wages' : f.isAgreed ? 'Base salary (agreed)' : 'Base salary', formatMoney(f.baseSalary))}
        {f.medical > 0 && line('Medical allowance', formatMoney(f.medical))}
        {f.items.map((i) => line(i.name || 'Additional pay', formatMoney(i.amount)))}
        {f.oneTime?.map((i) => line(`${i.name || 'Payment'} (one time, paid separately)`, formatMoney(i.amount)))}
        {f.proration !== 1 && line('Full-year total', formatMoney(f.annualTotal))}
        {line(f.proration === 1 ? 'Contract total' : `Contract total (${(f.proration * 100).toFixed(1)}% of the year)`, formatMoney(f.contractTotal), true)}
        {line('Pay type', PAY_TYPES[f.payType])}
        {line(f.payType === 'hourly' ? `Fixed pay in each of ${f.payCount ?? '—'} paychecks` : `Each of ${f.payCount ?? '—'} paychecks, before taxes`, formatMoney(f.perPaycheck), true)}
      </dl>
      {f.missing.length > 0 && <ul className="contract-missing">{f.missing.map((m) => <li key={m}>{m}</li>)}</ul>}
      {f.belowExemptMinimum && <p className="leave-warning">This is under the $684 a week that federal law requires for most exempt positions. Teachers are not subject to that minimum.</p>}
      {f.payType !== 'exempt' && paycheckDiffersFromPayroll(f) && (
        <p className="muted-note">The Payroll tab pays the full-year total ÷ 24 every payroll, so it won’t match this contract’s paycheck.</p>
      )}
    </div>
  )
}

function ContractForm({ initial, data, run, busy, onClose }) {
  const { rules, staff, year, contracts, templates, jobs } = data
  const [form, setForm] = useState(initial)
  const f = { form, setForm }
  const taken = new Set(contracts.filter((c) => c.status !== 'ended').map((c) => c.employeeId))
  const lanes = rules.lanes.map((l) => l.name)
  const hourly = form.payType === 'hourly'
  const template = templates.find((t) => String(t.id) === String(form.templateId))
  const job = jobs.find((j) => String(j.id) === String(form.jobDescriptionId))
  function pickEmployee(next) {
    const person = staff.find((s) => s.id === next.employeeId)
    setForm(person ? { ...next, position: person.position || next.position, lane: person.lane, experienceYears: person.experienceYears, aide: person.aide, medical: person.medical, payType: person.payType, hourlyRate: person.hourlyRate ?? '', jobDescriptionId: person.jobDescriptionId ?? '' } : next)
  }
  function pickMethod(next) {
    const periods = next.periods?.length ? next.periods : Array.from({ length: Math.round(rules.fullTimePeriods) }, () => ({ type: 'Not assigned', description: '' }))
    setForm({ ...next, periods, workload: '', fullLoad: '' })
  }
  async function save(e) {
    e.preventDefault()
    if (await run(() => api(form.id ? 'PUT' : 'POST', `/api/admin/contracts${form.id ? `/${form.id}` : ''}`, { ...form, yearId: year.id }))) onClose()
  }
  return (
    <form className="leave-editor" onSubmit={save}>
      <h3 className="editor-title">{form.id ? form.employeeName : 'New contract'} · {year.name}</h3>
      <div className="contract-editor">
        <div>
          <div className="holiday-form">
            {!form.id && (
              <Select form={form} setForm={pickEmployee} name="employeeId" label="Employee" required>
                <option value="">Choose…</option>
                {staff.filter((s) => !taken.has(s.id)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            )}
            <Field {...f} name="position" label="Position" type="text" maxLength={120} required grow />
            <Field {...f} name="startDate" label="Starts" type="date" required />
            <Field {...f} name="endDate" label="Ends" type="date" min={form.startDate} required />
          </div>
          <h4 className="eyebrow">FTE</h4>
          <div className="holiday-form">
            <Select form={form} setForm={pickMethod} name="fteMethod" label="Work out from">
              {Object.entries(FTE_METHODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </Select>
            {WORKLOAD[form.fteMethod] && <Field {...f} name="workload" label={WORKLOAD[form.fteMethod]} type="number" min="0.01" max={{ manual: 1.5, day: 24, hours: 80 }[form.fteMethod]} step="0.01" required />}
            {FULL_LOAD[form.fteMethod] && <Field {...f} name="fullLoad" label={FULL_LOAD[form.fteMethod][1]} type="number" min="0.01" max="80" step="0.01" placeholder={String(rules[FULL_LOAD[form.fteMethod][0]])} />}
          </div>
          {form.fteMethod === 'periods' && <Periods periods={form.periods} onChange={(periods) => setForm({ ...form, periods })} />}
          <h4 className="eyebrow leave-heading">Pay</h4>
          <div className="holiday-form">
            <Select {...f} name="payType" label="Pay type">{Object.entries(PAY_TYPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select>
            {hourly && <>
              <Field {...f} name="hourlyRate" label="Hourly rate" type="number" min="0.01" max="1000" step="0.01" required />
              <Field {...f} name="hoursPerWeek" label="Hours per week" type="number" min="0.01" max="80" step="0.01" required />
              <Field {...f} name="weeksPerYear" label="Weeks per year" type="number" min="1" max="53" step="1" required />
            </>}
            <Select {...f} name="lane" label="Education level">
              <option value="">{lanes.length ? 'Not on the scale' : 'None'}</option>
              {form.lane && !lanes.includes(form.lane) && <option value={form.lane}>{form.lane} (not on this year’s scale)</option>}
              {lanes.map((name) => <option key={name} value={name}>{name}</option>)}
            </Select>
            <Field {...f} name="experienceYears" label="Years of service" type="number" min="0" max="60" step="1" />
            <Check {...f} name="aide" label="Aide" />
            <Check {...f} name="medical" label="Medical allowance" />
          </div>
          {!hourly && <><div className="holiday-form">
            <Field {...f} name="agreedSalary" label="Agreed base salary" type="number" min="0" step="0.01" placeholder="Use the scale" />
            <Field {...f} name="agreedReason" label="Reason, if it differs from the scale" type="text" maxLength={500} grow />
          </div>
          <p className="muted-note">Enter an agreed salary for office positions. Use the amount for this person’s FTE, before the medical allowance and additional pay.</p></>}
          <AdditionalPay items={form.stipends} onChange={(stipends) => setForm({ ...form, stipends })} addOns={rules.addOns} />
          <h4 className="eyebrow leave-heading">Paychecks</h4>
          <div className="holiday-form">
            <Field {...f} name="payCount" label="Number of paychecks" type="number" min="1" max="26" step="1" required />
            <Field {...f} name="daysWorked" label={`Days on duty${rules.termDays ? ` of ${rules.termDays}` : ''}, if a partial year`} type="number" min="1" max="366" step="1" grow />
          </div>
          <h4 className="eyebrow leave-heading">Agreement</h4>
          <div className="holiday-form">
            <Select {...f} name="templateId" label="Wording"><option value="">Choose…</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select>
            <Select {...f} name="jobDescriptionId" label="Job description"><option value="">None</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</Select>
            <Field {...f} name="signBy" label="Sign by" type="date" />
            <Field {...f} name="note" label="Note (office only)" type="text" maxLength={1000} grow />
          </div>
          {template && <Wording key={template.id} template={template} custom={form.customSections ?? {}} onChange={(customSections) => setForm({ ...form, customSections })} />}
          {job && (job.salaryLow !== null || job.salaryHigh !== null) && <p className="muted-note">Suggested full-time salary for {job.title}: {range(job.salaryLow, job.salaryHigh)}</p>}
        </div>
        <Figures figures={calculateContract(form, rules)} />
      </div>
      <div className="contract-buttons">
        <button type="submit" className="secondary-button" disabled={busy}>Save draft</button>
        <button type="button" className="text-button" onClick={onClose}>Cancel</button>
      </div>
    </form>
  )
}

function SchoolSignature({ contract, post, busy }) {
  const [form, setForm] = useState({ name: '', title: '', read: false, consent: false })
  const f = { form, setForm }
  return (
    <form className="leave-editor" onSubmit={(e) => { e.preventDefault(); post('sign', { ...form, sha256: contract.sha256 }) }}>
      <h4 className="editor-title">Sign for the school</h4>
      <div className="holiday-form">
        <Field {...f} name="name" label="Type your full name" type="text" minLength={3} maxLength={120} required grow />
        <Field {...f} name="title" label="Your title" type="text" maxLength={120} required />
      </div>
      <Check {...f} name="read" label="I have read this agreement and can sign it for the school." />
      <Check {...f} name="consent" label="I agree to sign electronically." />
      <div className="contract-buttons"><button type="submit" className="secondary-button" disabled={busy || !form.read || !form.consent}>Sign</button></div>
    </form>
  )
}

function PaperSignature({ busy, post, setError }) {
  const [signedOn, setSignedOn] = useState(today())
  const [file, setFile] = useState(null)
  async function save() {
    try { post('status', { status: 'signed', signedOn, upload: await readUpload(file) }) } catch (err) { setError(err.message) }
  }
  return (
    <details className="leave-details">
      <summary>Signed on paper instead</summary>
      <div className="holiday-form">
        <label className="stack-field"><span>Date signed</span><input type="date" value={signedOn} onChange={(e) => setSignedOn(e.target.value)} /></label>
        <FileField label="Signed copy, PDF (optional)" accept=".pdf" onChange={setFile} />
        <button type="button" className="secondary-button" disabled={busy || !signedOn} onClick={save}>Record signature</button>
      </div>
    </details>
  )
}

function ContractRow({ contract: c, run, busy, setError, onEdit, onCopy, onRenew }) {
  const [open, setOpen] = useState(false)
  const f = c.figures
  const post = (path, body) => run(() => api('POST', `/api/admin/contracts/${c.id}/${path}`, body ?? {}))
  const button = (label, onClick, disabled) => <button type="button" className="text-button" disabled={busy || disabled} onClick={onClick}>{label}</button>
  const getPdf = () => run(() => download(`/api/admin/contracts/${c.id}/pdf`, `${c.employeeName} agreement${c.status === 'draft' ? ' (draft)' : ''}.pdf`))
  const staffSigned = c.signatures.some((s) => s.party === 'staff')
  const hasPdf = c.signedFileId || c.documentId || (c.status === 'draft' && c.templateId)
  async function attach(file) {
    try { const upload = await readUpload(file); if (upload) post('signed-copy', { upload }) } catch (err) { setError(err.message) }
  }
  return (
    <>
      <tr>
        <td><button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>{c.employeeName}</button><small>{c.position}</small></td>
        <td>{formatRange(c.startDate, c.endDate)}</td>
        <td className="num">{f.fte === null ? '—' : formatFte(f.fte)}</td>
        <td className="num strong">{formatMoney(f.contractTotal)}</td>
        <td className="num">{f.payType === 'hourly' ? <>{formatMoney(f.rate)}<small>an hour{f.perPaycheck ? `, plus ${formatMoney(f.perPaycheck)}` : ''}</small></> : <>{formatMoney(f.perPaycheck)}<small>× {c.payCount}</small></>}</td>
        <td>
          <span className={`status-pill status-${PILL[c.status][0]}`}>{PILL[c.status][1]}</span>
          {c.status === 'offered' && <small className={staffSigned ? 'leave-warning' : ''}>{staffSigned ? 'Ready for the school to sign' : c.signBy ? `Sign by ${formatShortDate(c.signBy)}` : 'Waiting for staff member'}</small>}
          {c.signedOn && <small>Signed {formatShortDate(c.signedOn)}</small>}
          {c.appliedAt && <small>Used for payroll</small>}
          {c.status === 'draft' && f.missing.length > 0 && <small className="leave-warning">Needs details</small>}
        </td>
      </tr>
      {open && (
        <tr className="contract-open"><td colSpan={6}>
          <Figures figures={f} />
          {c.agreedReason && <p className="muted-note">Reason for the agreed salary: {c.agreedReason}</p>}
          {c.periods.length > 0 && <p className="muted-note">Periods: {c.periods.map((p, i) => `${i + 1} ${p.type === 'Not assigned' ? '–' : p.description || p.type}`).join(', ')}</p>}
          {Object.keys(c.customSections).length > 0 && <p className="muted-note">Custom wording: {Object.keys(c.customSections).join(', ')}</p>}
          {c.note && <p className="muted-note">{c.note}</p>}
          {c.signatures.map((s) => <p key={s.party} className="muted-note">{s.party === 'staff' ? 'Staff member' : 'School'}: {s.name}{s.title && `, ${s.title}`}, {new Date(s.signedAt).toLocaleString()}</p>)}
          <div className="contract-buttons">
            {hasPdf && button(c.status === 'draft' ? 'Preview PDF' : c.signedFileId ? 'Download signed PDF' : 'Download PDF', getPdf)}
            {c.status === 'draft' && <>
              {button('Edit', onEdit)}
              {button('Offer for signature', () => window.confirm(`Offer this contract to ${c.employeeName}? It will appear in their staff portal to read and sign.`) && post('status', { status: 'offered' }), f.missing.length > 0 || !c.templateId)}
              {button('Delete', () => window.confirm(`Delete this draft for ${c.employeeName}?`) && run(() => api('DELETE', `/api/admin/contracts/${c.id}`)))}
            </>}
            {c.status === 'offered' && !staffSigned && button('Return to draft', () => post('status', { status: 'draft' }))}
            {c.status === 'signed' && button('Renew for next year', onRenew)}
            {c.status === 'signed' && !c.appliedAt && button('Use for payroll', () => window.confirm(`Set ${c.employeeName} to ${PAY_TYPES[f.payType]}, ${f.payType === 'hourly' ? `${formatMoney(f.rate)} an hour${f.fixedAnnual ? ` plus ${formatMoney(f.fixedAnnual)} a year` : ''}` : `${formatMoney(f.annualTotal)} a year`}, ${formatFte(f.fte)} FTE on the Payroll and Employees tabs? This takes effect right away.`) && post('apply'))}
            {(c.status === 'signed' || c.status === 'offered') && button('End contract', () => window.confirm(`End this contract for ${c.employeeName}? You can then add a new one. This doesn’t change payroll.`) && post('status', { status: 'ended' }))}
            {c.status === 'ended' && button('Copy to a new draft', onCopy)}
          </div>
          {c.status === 'offered' && staffSigned && <SchoolSignature contract={c} post={post} busy={busy} />}
          {(c.status === 'draft' || c.status === 'offered') && !staffSigned && f.missing.length === 0 && <PaperSignature busy={busy} post={post} setError={setError} />}
          {c.status === 'signed' && !c.signatures.length && !c.signedFileId && <FileField label="Attach the signed copy (PDF)" accept=".pdf" onChange={attach} />}
        </td></tr>
      )}
    </>
  )
}

function ContractList({ data, run, busy, setError, showYear }) {
  const { contracts, rules, year, templates, years } = data
  const [form, setForm] = useState(null)
  const [notice, setNotice] = useState('')
  const signed = contracts.filter((c) => c.status === 'signed')
  const blank = {
    employeeId: '', position: '', startDate: rules.contractStart, endDate: rules.contractEnd, fteMethod: 'full', workload: '', periods: [],
    lane: '', experienceYears: 0, aide: false, medical: true, payType: 'salary', hourlyRate: '', hoursPerWeek: '', weeksPerYear: '', fullLoad: '', agreedSalary: '', agreedReason: '', stipends: [], daysWorked: '', payCount: 24,
    templateId: templates.length === 1 ? templates[0].id : '', jobDescriptionId: '', customSections: {}, signBy: '', note: '',
  }
  async function renew(list) {
    const result = await run(() => api('POST', '/api/admin/contracts/renew', { ids: list.map((c) => c.id) }))
    if (!result) return
    setNotice(`${result.added} ${result.added === 1 ? 'draft' : 'drafts'} added for ${result.yearName}.${result.skipped ? ` ${result.skipped} skipped: inactive, or already has a contract that year.` : ''}`)
  }
  const nextYear = years.filter((y) => y.startDate > year.endDate).at(-1)
  return (
    <>
      {form
        ? <ContractForm key={form.id ?? 'new'} initial={form} data={data} run={run} busy={busy} onClose={() => setForm(null)} />
        : (
          <div className="contract-buttons">
            <button type="button" className="secondary-button" onClick={() => setForm(blank)}>New contract</button>
            {signed.length > 0 && <button type="button" className="text-button" disabled={busy} onClick={() => window.confirm(`Copy all ${signed.length} signed contracts into next year as drafts? Nothing is offered until you review each one.`) && renew(signed)}>Renew all signed for next year</button>}
          </div>
        )}
      {notice && <p className="muted-note" role="status">{notice} {nextYear && <button type="button" className="text-button" onClick={() => showYear(nextYear.id)}>Show {nextYear.name}</button>}</p>}
      {(rules.baseSalary === null || !rules.lanes.length) && <p className="muted-note">The salary scale isn’t set up for {year.name}. Set it up under Salary rules, or enter an agreed salary on each contract.</p>}
      {contracts.length === 0 ? <p className="muted-line">No contracts for {year.name} yet.</p> : (
        <div className="payroll-table-wrap">
          <table className="payroll-table leave-table contract-table">
            <thead><tr><th>Employee</th><th>Dates</th><th className="num">FTE</th><th className="num">Contract total</th><th className="num">Paycheck</th><th>Status</th></tr></thead>
            <tbody>
              {contracts.map((c) => (
                <ContractRow
                  key={c.id} contract={c} run={run} busy={busy} setError={setError} onEdit={() => setForm(c)} onRenew={() => renew([c])}
                  onCopy={() => setForm({ ...c, id: undefined, signBy: '', employeeId: contracts.some((x) => x.employeeId === c.employeeId && x.status !== 'ended') ? '' : c.employeeId })}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

function Rows({ items, onChange, fields, blank, noun }) {
  const set = (i, changes) => onChange(items.map((item, j) => (i === j ? { ...item, ...changes } : item)))
  return (
    <>
      {items.map((item, i) => (
        <div className="holiday-form contract-amount" key={i}>
          <label className="stack-field grow"><span>{noun}</span><input type="text" required maxLength={80} value={item.name} onChange={(e) => set(i, { name: e.target.value })} /></label>
          {fields.map(([key, label, step]) => <label className="stack-field" key={key}><span>{label}</span><input type="number" required min="0" step={step} value={item[key] ?? ''} onChange={(e) => set(i, { [key]: e.target.value })} /></label>)}
          <button type="button" className="text-button" aria-label={`Remove ${item.name || noun}`} onClick={() => onChange(items.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="text-button" onClick={() => onChange([...items, blank])}>+ Add {noun.toLowerCase()}</button>
    </>
  )
}

function Scale({ rules }) {
  const lanes = rules.lanes.filter((l) => l.name && l.ratio)
  if (!lanes.length || !rules.baseSalary) return null
  const years = Math.min(60, Number(rules.maxSteps) || 20)
  return (
    <details className="leave-details">
      <summary>Show the full scale</summary>
      <div className="payroll-table-wrap">
        <table className="payroll-table leave-table">
          <thead><tr><th>Years of service</th>{lanes.map((l) => <th key={l.name} className="num">{l.name}</th>)}</tr></thead>
          <tbody>
            {Array.from({ length: years + 1 }, (_, y) => (
              <tr key={y}><td>{y}{y === years && rules.maxSteps ? ' or more' : ''}</td>{lanes.map((l) => <td key={l.name} className="num">{formatMoney(scaleSalary(rules, l, y))}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function Rules({ data, run, busy }) {
  const { rules, year } = data
  const [form, setForm] = useState(rules)
  const [saved, setSaved] = useState(false)
  const change = (next) => { setSaved(false); setForm(next) }
  const f = { form, setForm: change }
  async function save(e) {
    e.preventDefault()
    setSaved(Boolean(await run(() => api('PUT', '/api/admin/contracts/rules', { ...form, yearId: year.id }))))
  }
  return (
    <form onSubmit={save}>
      <p className="muted-note">These apply to {year.name}. Changes update drafts only. Offered and signed contracts keep their figures.</p>
      <h3 className="eyebrow leave-heading">Contract year and FTE</h3>
      <div className="holiday-form">
        <Field {...f} name="contractStart" label="Contracts start" type="date" />
        <Field {...f} name="contractEnd" label="Contracts end" type="date" />
        <Field {...f} name="termDays" label="Days in the term" type="number" min="1" max="366" step="1" />
        <Field {...f} name="fullTimePeriods" label="Full-time periods" type="number" min="1" max="20" step="1" required />
        <Field {...f} name="fullTimeHoursDay" label="Full-time hours per day" type="number" min="1" max="24" step="0.25" required />
        <Field {...f} name="fullTimeHours" label="Full-time hours per week" type="number" min="1" max="80" step="0.25" required />
      </div>
      <h3 className="eyebrow leave-heading">Salary scale</h3>
      <div className="holiday-form">
        <Field {...f} name="baseSalary" label="Starting salary" type="number" min="0" step="0.01" />
        <Field {...f} name="maxSteps" label="Most years counted" type="number" min="0" max="60" step="1" placeholder="No limit" />
      </div>
      <p className="muted-note">Each level starts at the starting salary × its ratio, rounded up to $5, then adds its yearly step. Aides use the first level’s scale plus the aide amount for their own degree, both × FTE.</p>
      <Rows items={form.lanes} onChange={(lanes) => change({ ...form, lanes })} noun="Education level" blank={{ name: '', ratio: 1, step: '', aideAddOn: 0 }}
        fields={[['ratio', 'Ratio', '0.0001'], ['step', 'Added per year', '0.01'], ['aideAddOn', 'Aide amount', '0.01']]} />
      <Scale rules={form} />
      <h3 className="eyebrow leave-heading">Medical allowance and yearly increase</h3>
      <div className="holiday-form">
        <Field {...f} name="medicalAllowance" label="Full-time medical allowance" type="number" min="0" step="0.01" />
        <Field {...f} name="medicalMinFte" label="Least FTE to receive it" type="number" min="0" max="1" step="0.01" />
        <Field {...f} name="annualRaise" label="Agreed salaries rise by (0.03 = 3%)" type="number" min="0" max="0.5" step="0.0001" />
      </div>
      <h3 className="eyebrow leave-heading">Standard additional pay</h3>
      <Rows items={form.addOns} onChange={(addOns) => change({ ...form, addOns })} noun="Item" blank={{ name: '', amount: '' }} fields={[['amount', 'Amount per year', '0.01']]} />
      <div className="contract-buttons">
        <button type="submit" className="secondary-button" disabled={busy}>Save rules</button>
        {saved && <span className="muted-note" role="status">Saved.</span>}
      </div>
    </form>
  )
}

export default function Contracts() {
  const [yearId, setYearId] = useState('')
  const [section, setSection] = useState('contracts')
  const { data, error, setError, busy, run } = useRecords(`/api/admin/contracts${yearId ? `?year=${yearId}` : ''}`)

  if (!data) return <section className="panel"><ErrorBanner message={error} />{!error && <p className="muted-line">Loading contracts…</p>}</section>
  const byYear = section === 'contracts' || section === 'rules'
  const props = { data, run, busy, setError, showYear: setYearId }
  return (
    <section className="panel">
      <div className="panel-heading">
        <div><h2 className="panel-title">Contracts and salaries</h2>{byYear && <p className="panel-subtitle">School year {data.year.name}</p>}</div>
        {byYear && (
          <select aria-label="School year" value={data.year.id} onChange={(e) => setYearId(e.target.value)}>
            {data.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
          </select>
        )}
      </div>
      <div className="filter-row leave-sections" role="group" aria-label="Contract sections">
        {SECTIONS.map(([key, label]) => (
          <button key={key} type="button" className={`filter-chip ${section === key ? 'is-active' : ''}`} aria-pressed={section === key} onClick={() => { setSection(key); run(async () => {}) }}>{label}</button>
        ))}
      </div>
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      {section === 'contracts' && <ContractList key={data.year.id} {...props} />}
      {section === 'rules' && <Rules key={data.year.id} {...props} />}
      {section === 'jobs' && <JobDescriptions />}
      {section === 'templates' && <AgreementTemplates />}
    </section>
  )
}
