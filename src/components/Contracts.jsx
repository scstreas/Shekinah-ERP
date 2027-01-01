import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { calculateContract, FTE_METHODS, paycheckDiffersFromPayroll } from '../lib/contracts.js'
import { formatFte, formatMoney, formatRange, formatShortDate } from '../lib/format.js'
import { ErrorBanner, today } from './ui.jsx'

const SECTIONS = [['contracts', 'Contracts'], ['rules', 'Salary rules']]
const PILL = { draft: ['open', 'Draft'], offered: ['submitted', 'Offered'], signed: ['approved', 'Signed'], ended: ['returned', 'Ended'] }
const WORKLOAD = { hours: 'Hours per week', periods: 'Class periods', manual: 'FTE (1 = full time)' }

function Field({ label, form, setForm, name, grow, ...input }) {
  return (
    <label className={`stack-field ${grow ? 'grow' : ''}`}>
      <span>{label}</span>
      <input {...input} value={form[name] ?? ''} onChange={(e) => setForm({ ...form, [name]: e.target.value })} />
    </label>
  )
}

function Select({ label, value, onChange, children, ...rest }) {
  return <label className="stack-field"><span>{label}</span><select {...rest} value={value} onChange={(e) => onChange(e.target.value)}>{children}</select></label>
}

/** Rows of name + amount, for stipends and education levels. */
function Amounts({ items, onChange, noun, placeholder }) {
  const set = (i, changes) => onChange(items.map((item, j) => (i === j ? { ...item, ...changes } : item)))
  return (
    <>
      {items.map((item, i) => (
        <div className="holiday-form contract-amount" key={i}>
          <label className="stack-field grow"><span>{noun}</span><input type="text" required maxLength={80} placeholder={placeholder} value={item.name} onChange={(e) => set(i, { name: e.target.value })} /></label>
          <label className="stack-field"><span>Amount per year</span><input type="number" required min="0" step="0.01" value={item.amount} onChange={(e) => set(i, { amount: e.target.value })} /></label>
          <button type="button" className="text-button" aria-label={`Remove ${item.name || noun.toLowerCase()}`} onClick={() => onChange(items.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button type="button" className="text-button" onClick={() => onChange([...items, { name: '', amount: '' }])}>+ Add {noun.toLowerCase()}</button>
    </>
  )
}

function Figures({ figures: f, nonExempt }) {
  const line = (label, value, strong) => <div className={strong ? 'is-total' : ''}><dt>{label}</dt><dd>{value}</dd></div>
  return (
    <div className="contract-figures">
      <dl>
        {line('FTE', f.fte === null ? '—' : formatFte(f.fte))}
        {f.fullTimeSalary !== null && line('Full-time salary under the rules', formatMoney(f.fullTimeSalary))}
        {f.scaleSalary !== null && f.scaleSalary !== f.annualSalary && line('Salary under the rules at this FTE', formatMoney(f.scaleSalary))}
        {line(f.scaleSalary === f.annualSalary ? 'Annual salary' : 'Annual salary (agreed)', formatMoney(f.annualSalary))}
        {f.stipendTotal > 0 && line('Stipends', formatMoney(f.stipendTotal))}
        {f.proration !== 1 && line('Full-year total', formatMoney(f.annualTotal))}
        {line(f.proration === 1 ? 'Contract total' : `Contract total (${(f.proration * 100).toFixed(1)}% of the year)`, formatMoney(f.contractTotal), true)}
        {line(`Each of ${f.payCount ?? '—'} paychecks, before taxes`, formatMoney(f.perPaycheck), true)}
      </dl>
      {f.missing.length > 0 && <ul className="contract-missing">{f.missing.map((m) => <li key={m}>{m}</li>)}</ul>}
      {nonExempt !== false && paycheckDiffersFromPayroll(f) && (
        <p className="muted-note">The Payroll tab pays the full-year total ÷ 24 every payroll, so it won’t match this contract’s paycheck.</p>
      )}
    </div>
  )
}

function ContractForm({ initial, data, run, busy, onClose }) {
  const { rules, staff, year, contracts } = data
  const [form, setForm] = useState(initial)
  const f = { form, setForm }
  const taken = new Set(contracts.filter((c) => c.status !== 'ended').map((c) => c.employeeId))
  const lanes = rules.lanes.map((l) => l.name)
  async function save(e) {
    e.preventDefault()
    const body = { ...form, yearId: year.id }
    if (await run(() => api(form.id ? 'PUT' : 'POST', `/api/admin/contracts${form.id ? `/${form.id}` : ''}`, body))) onClose()
  }
  return (
    <form className="leave-editor" onSubmit={save}>
      <h3 className="editor-title">{form.id ? form.employeeName : 'New contract'} · {year.name}</h3>
      <div className="contract-editor">
        <div>
          <div className="holiday-form">
            {!form.id && (
              <Select label="Employee" required value={form.employeeId} onChange={(employeeId) => setForm({ ...form, employeeId })}>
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
            <Select label="Work out from" value={form.fteMethod} onChange={(fteMethod) => setForm({ ...form, fteMethod, workload: '' })}>
              {Object.entries(FTE_METHODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </Select>
            <Field {...f} name="workload" label={WORKLOAD[form.fteMethod]} type="number" min="0.01" max={form.fteMethod === 'manual' ? 1.5 : 100} step={form.fteMethod === 'manual' ? '0.0001' : '0.01'} required />
          </div>
          <h4 className="eyebrow">Salary</h4>
          <div className="holiday-form">
            <Select label="Education level" value={form.lane} onChange={(lane) => setForm({ ...form, lane })}>
              <option value="">None</option>
              {form.lane && !lanes.includes(form.lane) && <option value={form.lane}>{form.lane} (removed)</option>}
              {lanes.map((name) => <option key={name} value={name}>{name}</option>)}
            </Select>
            <Field {...f} name="experienceYears" label="Years of experience" type="number" min="0" max="60" step="1" />
            <Field {...f} name="agreedSalary" label="Agreed annual salary (optional)" type="number" min="0" step="0.01" />
            <Field {...f} name="agreedReason" label="Reason, if it differs from the rules" type="text" maxLength={500} grow />
          </div>
          <p className="muted-note">An agreed salary replaces the calculated one. Enter the amount for this person’s FTE, without stipends.</p>
          <Amounts items={form.stipends} onChange={(stipends) => setForm({ ...form, stipends })} noun="Stipend" placeholder="Coaching" />
          <h4 className="eyebrow leave-heading">Paychecks</h4>
          <div className="holiday-form">
            <Field {...f} name="payCount" label="Number of paychecks" type="number" min="1" max="26" step="1" required />
            <Field {...f} name="daysWorked" label="Days on duty (partial year only)" type="number" min="1" max="366" step="1" />
            <Field {...f} name="note" label="Note (office only)" type="text" maxLength={1000} grow />
          </div>
        </div>
        <Figures figures={calculateContract(form, rules)} nonExempt={form.nonExempt} />
      </div>
      <div className="contract-buttons">
        <button type="submit" className="secondary-button" disabled={busy}>Save draft</button>
        <button type="button" className="text-button" onClick={onClose}>Cancel</button>
      </div>
    </form>
  )
}

function ContractRow({ contract: c, run, busy, onEdit, onCopy }) {
  const [open, setOpen] = useState(false)
  const [signedOn, setSignedOn] = useState(today())
  const f = c.figures
  const post = (path, body) => run(() => api('POST', `/api/admin/contracts/${c.id}/${path}`, body))
  const button = (label, onClick, disabled) => <button type="button" className="text-button" disabled={busy || disabled} onClick={onClick}>{label}</button>
  const sign = (
    <span className="contract-sign">
      <input type="date" aria-label="Date signed" value={signedOn} onChange={(e) => setSignedOn(e.target.value)} />
      {button('Record signature', () => post('status', { status: 'signed', signedOn }), !signedOn || f.missing.length > 0)}
    </span>
  )
  return (
    <>
      <tr>
        <td><button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>{c.employeeName}</button><small>{c.position}</small></td>
        <td>{formatRange(c.startDate, c.endDate)}</td>
        <td className="num">{f.fte === null ? '—' : formatFte(f.fte)}</td>
        <td className="num strong">{formatMoney(f.contractTotal)}</td>
        <td className="num">{formatMoney(f.perPaycheck)}<small>× {c.payCount}</small></td>
        <td>
          <span className={`status-pill status-${PILL[c.status][0]}`}>{PILL[c.status][1]}</span>
          {c.signedOn && <small>Signed {formatShortDate(c.signedOn)}</small>}
          {c.appliedAt && <small>Used for payroll</small>}
          {c.status === 'draft' && f.missing.length > 0 && <small className="leave-warning">Needs details</small>}
        </td>
      </tr>
      {open && (
        <tr className="contract-open"><td colSpan={6}>
          <Figures figures={f} nonExempt={c.nonExempt} />
          {c.agreedReason && <p className="muted-note">Reason for the agreed salary: {c.agreedReason}</p>}
          {c.stipends.length > 0 && <p className="muted-note">Stipends: {c.stipends.map((s) => `${s.name} ${formatMoney(s.amount)}`).join(', ')}</p>}
          {c.note && <p className="muted-note">{c.note}</p>}
          <div className="contract-buttons">
            {c.status === 'draft' && <>
              {button('Edit', onEdit)}
              {button('Mark offered', () => post('status', { status: 'offered' }), f.missing.length > 0)}
              {sign}
              {button('Delete', () => window.confirm(`Delete this draft for ${c.employeeName}?`) && run(() => api('DELETE', `/api/admin/contracts/${c.id}`)))}
            </>}
            {c.status === 'offered' && <>{sign}{button('Return to draft', () => post('status', { status: 'draft' }))}</>}
            {c.status === 'signed' && !c.appliedAt && button('Use for payroll', () => window.confirm(`Set ${c.employeeName}’s annual salary to ${formatMoney(f.annualTotal)} and FTE to ${formatFte(f.fte)} on the Payroll and Employees tabs? This takes effect right away.`) && post('apply'))}
            {(c.status === 'signed' || c.status === 'offered') && button('End contract', () => window.confirm(`End this contract for ${c.employeeName}? You can then add a new one. This doesn’t change payroll.`) && post('status', { status: 'ended' }))}
            {c.status === 'ended' && button('Copy to a new draft', onCopy)}
          </div>
        </td></tr>
      )}
    </>
  )
}

function ContractList({ data, run, busy }) {
  const { contracts, rules, year } = data
  const [form, setForm] = useState(null)
  const blank = {
    employeeId: '', position: '', startDate: year.startDate, endDate: year.endDate, fteMethod: 'hours', workload: rules.fullTimeHours,
    lane: '', experienceYears: 0, agreedSalary: '', agreedReason: '', stipends: [], daysWorked: '', payCount: 24, note: '',
  }
  return (
    <>
      {form
        ? <ContractForm key={form.id ?? 'new'} initial={form} data={data} run={run} busy={busy} onClose={() => setForm(null)} />
        : <div className="contract-buttons"><button type="button" className="secondary-button" onClick={() => setForm(blank)}>New contract</button></div>}
      {rules.baseSalary === null && <p className="muted-note">No base salary is set for {year.name} yet. Until you add one under Salary rules, enter an agreed salary on each contract.</p>}
      {contracts.length === 0 ? <p className="muted-line">No contracts for {year.name} yet.</p> : (
        <div className="payroll-table-wrap">
          <table className="payroll-table leave-table contract-table">
            <thead><tr><th>Employee</th><th>Dates</th><th className="num">FTE</th><th className="num">Contract total</th><th className="num">Paycheck</th><th>Status</th></tr></thead>
            <tbody>
              {contracts.map((c) => (
                <ContractRow
                  key={c.id} contract={c} run={run} busy={busy} onEdit={() => setForm(c)}
                  onCopy={() => setForm({ ...c, id: undefined, employeeId: contracts.some((x) => x.employeeId === c.employeeId && x.status !== 'ended') ? '' : c.employeeId })}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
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
    setSaved(await run(() => api('PUT', '/api/admin/contracts/rules', { ...form, yearId: year.id })))
  }
  return (
    <form onSubmit={save}>
      <p className="muted-note">These apply to {year.name}. Changes update drafts only. Offered and signed contracts keep their figures.</p>
      <h3 className="eyebrow leave-heading">FTE</h3>
      <div className="holiday-form">
        <Field {...f} name="fullTimeHours" label="Full-time hours per week" type="number" min="1" max="80" step="0.25" required />
        <Field {...f} name="fullTimePeriods" label="Full teaching load (periods)" type="number" min="0.25" max="100" step="0.25" />
        <Field {...f} name="termDays" label="Days in the contract term" type="number" min="1" max="366" step="1" />
      </div>
      <h3 className="eyebrow leave-heading">Full-time salary</h3>
      <div className="holiday-form">
        <Field {...f} name="baseSalary" label="Base salary" type="number" min="0" step="0.01" />
        <Field {...f} name="stepAmount" label="Added per year of experience" type="number" min="0" step="0.01" />
        <Field {...f} name="maxSteps" label="Most years counted" type="number" min="0" max="60" step="1" placeholder="No limit" />
      </div>
      <h3 className="eyebrow leave-heading">Education levels</h3>
      <Amounts items={form.lanes} onChange={(lanes) => change({ ...form, lanes })} noun="Education level" placeholder="Master’s degree" />
      <div className="contract-buttons">
        <button type="submit" className="secondary-button" disabled={busy}>Save rules</button>
        {saved && <span className="muted-note" role="status">Saved.</span>}
      </div>
    </form>
  )
}

export default function Contracts() {
  const [data, setData] = useState(null)
  const [yearId, setYearId] = useState('')
  const [section, setSection] = useState('contracts')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setData(await api('GET', `/api/admin/contracts${yearId ? `?year=${yearId}` : ''}`)) } catch (err) { setError(err.message) }
  }, [yearId])
  useEffect(() => { load() }, [load])

  async function run(action) {
    setBusy(true); setError('')
    try { await action(); await load(); return true } catch (err) { setError(err.message); return false } finally { setBusy(false) }
  }

  if (!data) return <section className="panel"><ErrorBanner message={error} />{!error && <p className="muted-line">Loading contracts…</p>}</section>
  const Section = section === 'rules' ? Rules : ContractList
  return (
    <section className="panel">
      <div className="panel-heading">
        <div><h2 className="panel-title">Contracts and salaries</h2><p className="panel-subtitle">School year {data.year.name}</p></div>
        <select aria-label="School year" value={data.year.id} onChange={(e) => setYearId(e.target.value)}>
          {data.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
        </select>
      </div>
      <div className="filter-row leave-sections" role="group" aria-label="Contract sections">
        {SECTIONS.map(([key, label]) => (
          <button key={key} type="button" className={`filter-chip ${section === key ? 'is-active' : ''}`} aria-pressed={section === key} onClick={() => setSection(key)}>{label}</button>
        ))}
      </div>
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      <Section key={data.year.id} data={data} run={run} busy={busy} />
    </section>
  )
}
