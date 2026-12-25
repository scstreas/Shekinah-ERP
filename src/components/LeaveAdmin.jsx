import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { dates, hoursText, warnings } from '../lib/leave.js'
import { formatShortDate } from '../lib/format.js'
import { AbsenceForm, LeavePill } from './Leave.jsx'
import { ErrorBanner, today } from './ui.jsx'

const SECTIONS = [['requests', 'Absences'], ['balances', 'Allowances'], ['subs', 'Substitutes'], ['rules', 'Rules']]

/** A labelled input bound to one key of a form object. */
function Field({ label, form, setForm, name, grow, ...input }) {
  return (
    <label className={`stack-field ${grow ? 'grow' : ''}`}>
      <span>{label}</span>
      <input {...input} value={form[name] ?? ''} onChange={(e) => setForm({ ...form, [name]: e.target.value })} />
    </label>
  )
}

function Table({ head, empty, children }) {
  if (!children.length) return <p className="muted-line">{empty}</p>
  return (
    <div className="payroll-table-wrap">
      <table className="payroll-table leave-table">
        <thead><tr>{head.map((h, i) => <th key={i} className={h.num ? 'num' : ''}>{h.label ?? h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function Absences({ data, run, busy }) {
  const { absences, staff, types, year } = data
  const [person, setPerson] = useState('')
  const pending = absences.filter((a) => a.status === 'pending')
  const rest = absences.filter((a) => a.status !== 'pending')
  const flags = (a) => {
    // Balances are for the year on screen, so don't judge a request from another year against them.
    if (a.startDate < year.startDate || a.startDate > year.endDate) return []
    return warnings(a, { types, year, balance: staff.find((s) => s.id === a.employeeId)?.balance })
  }
  const row = (a) => (
    <tr key={a.id}>
      <td>{a.employeeName}</td>
      <td>{dates(a)}{a.note && <small>{a.note}</small>}</td>
      <td>{a.typeName}{a.status !== 'denied' && flags(a).map((w) => <small key={w} className="leave-warning">{w}</small>)}</td>
      <td className="num">{hoursText(a.hours)}</td>
      <td><LeavePill status={a.status} />{a.reviewedBy && <small>{a.reviewedBy}</small>}</td>
      <td className="num leave-actions">
        {a.status !== 'approved' && <button type="button" className="text-button" disabled={busy} onClick={() => run(() => api('PATCH', `/api/admin/leave/absences/${a.id}`, { status: 'approved' }))}>Approve</button>}
        {a.status !== 'denied' && <button type="button" className="text-button" disabled={busy} onClick={() => run(() => api('PATCH', `/api/admin/leave/absences/${a.id}`, { status: 'denied' }))}>Deny</button>}
        <button type="button" className="text-button" disabled={busy} onClick={() => window.confirm('Delete this absence?') && run(() => api('DELETE', `/api/admin/leave/absences/${a.id}`))}>Delete</button>
      </td>
    </tr>
  )
  const head = ['Employee', 'Dates', 'Type', { label: 'Hours', num: true }, 'Status', '']
  return (
    <>
      <h3 className="eyebrow leave-heading">Waiting for approval</h3>
      <Table head={head} empty="Nothing is waiting.">{pending.map(row)}</Table>
      <h3 className="eyebrow leave-heading">Record an absence (saved as approved)</h3>
      <AbsenceForm types={types} busy={busy} submitLabel="Record absence" onSubmit={(form) => run(() => api('POST', '/api/admin/leave/absences', { ...form, employeeId: person }))}>
        <label className="stack-field">
          <span>Employee</span>
          <select value={person} onChange={(e) => setPerson(e.target.value)} required>
            <option value="">Choose…</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      </AbsenceForm>
      <h3 className="eyebrow leave-heading">Reviewed this year</h3>
      <Table head={head} empty="No absences recorded yet.">{rest.map(row)}</Table>
    </>
  )
}

function Allowances({ data, run, busy }) {
  const { staff, year } = data
  const [form, setForm] = useState(null)
  const edit = (s) => setForm({ ...s, employeeId: s.id })
  async function save(e) {
    e.preventDefault()
    if (await run(() => api('PUT', '/api/admin/leave/balances', { ...form, yearId: year.id }))) setForm(null)
  }
  const cell = (s, k) => (s.balance ? <>{hoursText(s.balance[`${k}Balance`])}<small>of {hoursText(s.balance[`${k}Allowed`])}</small></> : '—')
  const f = { form, setForm }
  return (
    <>
      {form && (
        <form className="leave-editor" onSubmit={save}>
          <h3 className="editor-title">{form.name} · {year.name}</h3>
          <div className="holiday-form">
            <Field {...f} name="leaveFte" label="FTE for leave" type="number" min="0" max="1.5" step="0.0001" required />
            <Field {...f} name="monthsWorked" label="Months worked (of 12)" type="number" min="0" max="12" step="0.5" required />
            <Field {...f} name="priorSickUnused" label="Last year’s unused sick hours" type="number" step="0.01" />
            <Field {...f} name="sickAdjustment" label="Extra sick hours (+/−)" type="number" step="0.01" />
            <Field {...f} name="personalAdjustment" label="Extra personal hours (+/−)" type="number" step="0.01" />
            <Field {...f} name="adjustmentReason" label="Reason for extra hours" type="text" grow />
            <Field {...f} name="approvedBy" label="Approved by" type="text" />
            <button type="submit" className="secondary-button" disabled={busy}>Save</button>
            <button type="button" className="text-button" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </form>
      )}
      <p className="muted-note">Set up each person once per school year. Hours left count approved absences only.</p>
      <Table head={['Employee', { label: 'Sick left', num: true }, { label: 'Personal left', num: true }, 'Exceptions', '']} empty="No active employees.">
        {staff.map((s) => (
          <tr key={s.id}>
            <td>{s.name}<small>FTE {s.leaveFte}{s.monthsWorked < 12 ? ` · ${s.monthsWorked} months` : ''}</small></td>
            <td className="num">{cell(s, 'sick')}</td>
            <td className="num">{cell(s, 'personal')}</td>
            <td>{s.adjustmentReason ? <>{s.adjustmentReason}<small>Approved by {s.approvedBy}</small></> : ''}</td>
            <td className="num"><button type="button" className="text-button" onClick={() => edit(s)}>{s.isSetUp ? 'Edit' : 'Set up'}</button></td>
          </tr>
        ))}
      </Table>
    </>
  )
}

function Substitutes({ data, run, busy }) {
  const { substitutes, coverage, absences } = data
  const blankSub = { name: '', email: '', phone: '' }
  const blank = { substituteId: '', absenceId: '', startDate: '', endDate: '', hours: '', description: '' }
  const [sub, setSub] = useState(blankSub)
  const [form, setForm] = useState(blank)
  const [paidOn, setPaidOn] = useState(today())
  const owed = coverage.filter((c) => c.confirmedBy && !c.paidOn && c.isPayable)
  const totals = substitutes.map((s) => {
    const mine = owed.filter((c) => c.substituteId === s.id)
    const days = mine.flatMap((c) => [c.startDate, c.endDate]).sort()
    return { ...s, mine, hours: mine.reduce((sum, c) => sum + c.hours, 0), from: days[0], to: days[days.length - 1] }
  }).filter((s) => s.mine.length)

  function pickAbsence(id) {
    const a = absences.find((x) => String(x.id) === id)
    setForm({ ...form, absenceId: id, ...(a && { startDate: a.startDate, endDate: a.endDate, hours: a.hours, description: `Covering ${a.employeeName}` }) })
  }
  async function addCoverage(e) {
    e.preventDefault()
    if (await run(() => api('POST', '/api/admin/leave/coverage', form))) setForm(blank)
  }
  async function addSub(e) {
    e.preventDefault()
    if (await run(() => api('POST', '/api/admin/leave/substitutes', { ...sub, paid: !sub.unpaid }))) setSub(blankSub)
  }

  return (
    <>
      <h3 className="eyebrow leave-heading">Confirmed and waiting to be paid</h3>
      <Table head={['Substitute', 'Dates worked', { label: 'Hours', num: true }, '']} empty="No confirmed hours are waiting.">
        {totals.map((s) => (
          <tr key={s.id}>
            <td>{s.name}</td>
            <td>{dates({ startDate: s.from, endDate: s.to })}</td>
            <td className="num strong">{hoursText(s.hours)}</td>
            <td className="num"><button type="button" className="text-button" disabled={busy || !paidOn} onClick={() => window.confirm(`Mark ${s.name}’s ${hoursText(s.hours)} as paid on ${formatShortDate(paidOn)}? This locks the entries.`) && run(() => api('POST', '/api/admin/leave/coverage/pay', { ids: s.mine.map((c) => c.id), paidOn }))}>Mark paid</button></td>
          </tr>
        ))}
      </Table>
      {totals.length > 0 && <label className="stack-field leave-date"><span>Pay date to record</span><input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></label>}

      <h3 className="eyebrow leave-heading">Assign coverage</h3>
      <form className="holiday-form" onSubmit={addCoverage}>
        <label className="stack-field">
          <span>Substitute</span>
          <select value={form.substituteId} onChange={(e) => setForm({ ...form, substituteId: e.target.value })} required>
            <option value="">Choose…</option>
            {substitutes.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className="stack-field">
          <span>For absence (optional)</span>
          <select value={form.absenceId} onChange={(e) => pickAbsence(e.target.value)}>
            <option value="">No absent employee</option>
            {absences.filter((a) => a.status !== 'denied').map((a) => <option key={a.id} value={a.id}>{a.employeeName}, {dates(a)}</option>)}
          </select>
        </label>
        <Field form={form} setForm={setForm} name="startDate" label="First day" type="date" required />
        <Field form={form} setForm={setForm} name="endDate" label="Last day" type="date" />
        <Field form={form} setForm={setForm} name="hours" label="Substitute hours" type="number" min="0" step="0.25" required />
        <Field form={form} setForm={setForm} name="description" label="Class or duty" type="text" grow />
        <button type="submit" className="secondary-button" disabled={busy}>Add</button>
      </form>

      <Table head={['Substitute', 'Dates', 'Class or duty', { label: 'Hours', num: true }, 'Status', '']} empty="No coverage recorded yet.">
        {coverage.map((c) => (
          <tr key={c.id}>
            <td>{c.substituteName}{!c.isPayable && <small>Not paid</small>}</td>
            <td>{dates(c)}</td>
            <td>{c.description}</td>
            <td className="num">{hoursText(c.hours)}</td>
            <td>{c.paidOn ? `Paid ${formatShortDate(c.paidOn)}` : c.confirmedBy ? <>Confirmed<small>{c.confirmedBy}</small></> : 'Not confirmed'}</td>
            <td className="num leave-actions">
              {!c.confirmedBy && <button type="button" className="text-button" disabled={busy} onClick={() => run(() => api('POST', `/api/admin/leave/coverage/${c.id}/confirm`))}>Confirm</button>}
              {!c.paidOn && <button type="button" className="text-button" disabled={busy} onClick={() => window.confirm('Delete this coverage entry?') && run(() => api('DELETE', `/api/admin/leave/coverage/${c.id}`))}>Delete</button>}
            </td>
          </tr>
        ))}
      </Table>

      <h3 className="eyebrow leave-heading">Substitute list</h3>
      <form className="holiday-form" onSubmit={addSub}>
        <Field form={sub} setForm={setSub} name="name" label="Name" type="text" grow required />
        <Field form={sub} setForm={setSub} name="email" label="Email" type="email" />
        <Field form={sub} setForm={setSub} name="phone" label="Phone" type="tel" />
        <label className="check-field"><input type="checkbox" checked={!!sub.unpaid} onChange={(e) => setSub({ ...sub, unpaid: e.target.checked })} /><span>Not paid (in-house)</span></label>
        <button type="submit" className="secondary-button" disabled={busy}>Add substitute</button>
      </form>
      <Table head={['Name', 'Contact', 'Pay', '']} empty="No substitutes yet.">
        {substitutes.map((s) => (
          <tr key={s.id}>
            <td>{s.name}{!s.active && <small>Inactive</small>}</td>
            <td>{[s.email, s.phone].filter(Boolean).join(' · ')}</td>
            <td>{s.paid ? 'Paid' : 'Not paid'}</td>
            <td className="num"><button type="button" className="text-button" disabled={busy} onClick={() => run(() => api('PATCH', `/api/admin/leave/substitutes/${s.id}`, { ...s, active: !s.active }))}>{s.active ? 'Make inactive' : 'Reactivate'}</button></td>
          </tr>
        ))}
      </Table>
    </>
  )
}

function YearForm({ initial, run, busy, label }) {
  const [form, setForm] = useState(initial)
  useEffect(() => setForm(initial), [initial.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const f = { form, setForm, required: true }
  async function save(e) {
    e.preventDefault()
    await run(() => api(initial.id ? 'PATCH' : 'POST', `/api/admin/leave/years${initial.id ? `/${initial.id}` : ''}`, form))
  }
  return (
    <form className="holiday-form" onSubmit={save}>
      <Field {...f} name="name" label="Name" type="text" />
      <Field {...f} name="startDate" label="Starts" type="date" />
      <Field {...f} name="endDate" label="Ends" type="date" />
      <Field {...f} name="hoursPerDay" label="Hours per day" type="number" step="0.25" />
      <Field {...f} name="sickHours" label="Sick hours (full time)" type="number" step="0.25" />
      <Field {...f} name="personalHours" label="Personal hours (full time)" type="number" step="0.25" />
      <Field {...f} name="carryoverRate" label="Carryover (0.25 = 25%)" type="number" step="0.01" min="0" max="1" />
      <Field {...f} name="sickRound" label="Round sick up to" type="number" step="0.01" />
      <Field {...f} name="personalRound" label="Round personal up to" type="number" step="0.01" />
      <button type="submit" className="secondary-button" disabled={busy}>{label}</button>
    </form>
  )
}

function TypeEditor({ type, run, busy }) {
  const [form, setForm] = useState(type)
  return (
    <form className="holiday-form leave-type" onSubmit={(e) => { e.preventDefault(); run(() => api('PATCH', `/api/admin/leave/types/${type.code}`, form)) }}>
      <Field form={form} setForm={setForm} name="name" label="Name" type="text" required />
      <Field form={form} setForm={setForm} name="helpText" label="Help text" type="text" grow required />
      {type.limitUnit && <Field form={form} setForm={setForm} name="limitAmount" label={`Limit (${type.limitUnit}, ${type.limitPeriod})`} type="number" min="0" />}
      <label className="check-field"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /><span>In use</span></label>
      <button type="submit" className="secondary-button" disabled={busy}>Save</button>
    </form>
  )
}

function Rules({ data, run, busy }) {
  const { year, types } = data
  const next = `${Number(year.endDate.slice(0, 4))}`
  const blank = { ...year, id: undefined, name: `${next}-${String(Number(next) + 1).slice(2)}`, startDate: `${next}-07-01`, endDate: `${Number(next) + 1}-06-30` }
  return (
    <>
      <h3 className="eyebrow leave-heading">Allowance rules for {year.name}</h3>
      <p className="muted-note">Changes here recalculate balances for this school year only.</p>
      <YearForm key={year.id} initial={year} run={run} busy={busy} label="Save rules" />
      <details className="leave-details">
        <summary>Add the next school year</summary>
        <YearForm key={`new-${year.id}`} initial={blank} run={run} busy={busy} label="Add school year" />
      </details>
      <h3 className="eyebrow leave-heading">Leave types</h3>
      <p className="muted-note">Leave type settings apply to all school years.</p>
      {types.map((t) => <TypeEditor key={t.code} type={t} run={run} busy={busy} />)}
    </>
  )
}

export default function LeaveAdmin() {
  const [data, setData] = useState(null)
  const [yearId, setYearId] = useState('')
  const [section, setSection] = useState('requests')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setData(await api('GET', `/api/admin/leave${yearId ? `?year=${yearId}` : ''}`)) } catch (err) { setError(err.message) }
  }, [yearId])
  useEffect(() => { load() }, [load])

  async function run(action) {
    setBusy(true); setError('')
    try { await action(); await load(); return true } catch (err) { setError(err.message); return false } finally { setBusy(false) }
  }

  if (!data) return <section className="panel"><ErrorBanner message={error} />{!error && <p className="muted-line">Loading leave…</p>}</section>
  const Section = { requests: Absences, balances: Allowances, subs: Substitutes, rules: Rules }[section]
  const waiting = data.absences.filter((a) => a.status === 'pending').length

  return (
    <section className="panel">
      <div className="panel-heading">
        <div><h2 className="panel-title">Leave and substitutes</h2><p className="panel-subtitle">School year {data.year.name}</p></div>
        <select aria-label="School year" value={data.year.id} onChange={(e) => setYearId(e.target.value)}>
          {data.years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
        </select>
      </div>
      <div className="filter-row leave-sections" role="group" aria-label="Leave sections">
        {SECTIONS.map(([key, label]) => (
          <button key={key} type="button" className={`filter-chip ${section === key ? 'is-active' : ''}`} aria-pressed={section === key} onClick={() => setSection(key)}>
            {label}{key === 'requests' && waiting > 0 && <span>{waiting}</span>}
          </button>
        ))}
      </div>
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      <Section key={data.year.id} data={data} run={run} busy={busy} />
    </section>
  )
}
