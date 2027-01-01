import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Users } from 'lucide-react'
import { api, download, timeZone } from '../lib/api.js'
import { payrollForWeek, shiftPayroll, weeksForPayroll } from '../lib/calendar.js'
import { payrollTotals } from '../lib/pay.js'
import {
  displayName, formatFte, formatHours, formatLongDate, formatMoney, formatRange, formatSalary, formatShortDate,
} from '../lib/format.js'
import Timecard from './Timecard.jsx'
import { ErrorBanner, StatusPill, currentPayroll, currentWeek } from './ui.jsx'

function PayrollNav({ payDate, data, onChange }) {
  const isCurrent = payDate === currentPayroll()
  const latest = payrollForWeek(currentWeek())
  return (
    <div className="period-nav">
      <button type="button" className="icon-button" onClick={() => onChange(shiftPayroll(payDate, -1))} aria-label="Previous payroll">
        <ChevronLeft size={19} aria-hidden="true" />
      </button>
      <div className="period-nav-label">
        <span className="eyebrow">{isCurrent ? 'Next payroll' : 'Payroll'}</span>
        <strong>{formatLongDate(payDate)}</strong>
        <span className="period-payday">
          {data ? `${data.weeks.length} weeks · ${formatRange(data.weeks[0].weekStart, data.weeks[data.weeks.length - 1].weekEnd)}` : ' '}
        </span>
      </div>
      <button
        type="button" className="icon-button" onClick={() => onChange(shiftPayroll(payDate, 1))} aria-label="Next payroll"
        disabled={payDate >= latest}
      >
        <ChevronRight size={19} aria-hidden="true" />
      </button>
      {!isCurrent && (
        <button type="button" className="text-button period-today" onClick={() => onChange(currentPayroll())}>Next payroll</button>
      )}
    </div>
  )
}

/** Combined status of every week in the payroll for one person. */
function payrollStatus(weeks) {
  const cards = weeks.map((w) => w.timecard)
  const approved = cards.filter((c) => c?.status === 'approved').length
  if (approved === cards.length) return { key: 'approved', status: 'approved', label: 'Approved' }
  if (cards.some((c) => c?.status === 'submitted')) return { key: 'submitted', status: 'submitted', label: 'Needs review' }
  if (cards.some((c) => c?.status === 'returned')) return { key: 'open', status: 'returned', label: 'Returned' }
  if (approved) return { key: 'open', status: 'open', label: `${approved} of ${cards.length} approved` }
  return { key: 'open', status: 'open', label: 'Not submitted' }
}

function PaySettings({ employee, onSaved }) {
  const [salary, setSalary] = useState(employee.annualSalary ?? '')
  const [fte, setFte] = useState(String(Math.round(Number(employee.fte ?? 1) * 10000) / 100))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    setSalary(employee.annualSalary ?? '')
    setFte(String(Math.round(Number(employee.fte ?? 1) * 10000) / 100))
  }, [employee.annualSalary, employee.fte])

  const changed = String(salary) !== String(employee.annualSalary ?? '') || Number(fte) / 100 !== Number(employee.fte ?? 1)

  async function save(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      await api('PATCH', `/admin-api/employees/${encodeURIComponent(employee.id)}`, {
        annualSalary: salary === '' ? null : Number(salary),
        fte: Number(fte) / 100,
      })
      setSaved(true)
      await onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="pay-settings" onSubmit={save}>
      <label className="stack-field">
        <span>{employee.hourlyRate ? 'Fixed yearly pay' : 'Annual salary'}</span>
        <span className="affix-input">
          <span aria-hidden="true">$</span>
          <input type="number" inputMode="decimal" min="0" step="0.01" value={salary} placeholder="e.g. 40560" onChange={(e) => { setSalary(e.target.value); setSaved(false) }} />
        </span>
      </label>
      <label className="stack-field">
        <span>FTE</span>
        <span className="affix-input">
          <input type="number" inputMode="decimal" min="1" max="150" step="1" value={fte} onChange={(e) => { setFte(e.target.value); setSaved(false) }} />
          <span aria-hidden="true">%</span>
        </span>
      </label>
      <button type="submit" className="secondary-button" disabled={busy || !changed}>{busy ? 'Saving…' : 'Save pay setup'}</button>
      {saved && !changed && <span className="action-hint">Saved.</span>}
      <ErrorBanner message={error} onDismiss={() => setError('')} />
    </form>
  )
}

function StaffDetail({ employee, weekStart, onWeekChange, onDirtyChange, onBack, onChanged }) {
  const [reloadKey, setReloadKey] = useState(0)

  return (
    <div className="staff-detail">
      <section className="panel">
        <div className="detail-heading">
          <button type="button" className="text-button" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /> All staff</button>
        </div>
        <div className="detail-person">
          <div>
            <span className="eyebrow">{employee.email}</span>
            <h2 className="detail-name">{displayName(employee)}</h2>
          </div>
          <PaySettings employee={employee} onSaved={async () => { await onChanged(); setReloadKey((k) => k + 1) }} />
        </div>
      </section>
      <Timecard
        employeeId={employee.id}
        adminMode
        weekStart={weekStart}
        onWeekChange={onWeekChange}
        reloadKey={reloadKey}
        onDirtyChange={onDirtyChange}
        onChanged={onChanged}
      />
    </div>
  )
}

const FILTERS = [
  ['all', 'All'],
  ['submitted', 'Needs review'],
  ['open', 'Not submitted'],
  ['approved', 'Approved'],
]

export default function AdminView({ initialEmployee = null }) {
  const [payDate, setPayDate] = useState(currentPayroll())
  // The week open in a staff member's timecard. It always belongs to `payDate`: moving to a week in
  // another payroll moves the payroll too, and choosing a payroll opens its first week.
  const [weekStart, setWeekStart] = useState(() => weeksForPayroll(currentPayroll())[0])
  const [data, setData] = useState(null)
  const [selected, setSelected] = useState(initialEmployee)
  const [filter, setFilter] = useState('all')
  const [error, setError] = useState('')
  const dirtyRef = useRef(false)
  const lastEmployee = useRef(null)
  const handleDirty = useCallback((value) => { dirtyRef.current = value }, [])

  function changeWeek(next) {
    setWeekStart(next)
    setPayDate(payrollForWeek(next))
  }

  function changePayroll(next) {
    if (selected && dirtyRef.current && !window.confirm('You have unsaved changes on this week. Leave without saving?')) return
    dirtyRef.current = false
    setPayDate(next)
    setWeekStart(weeksForPayroll(next)[0])
  }

  function openStaff(id) {
    setSelected(id)
    setWeekStart(weeksForPayroll(payDate)[0])
  }

  const load = useCallback(async () => {
    try {
      setData(await api('GET', `/api/admin/payroll?date=${payDate}`))
    } catch (err) {
      setError(err.message)
    }
  }, [payDate])

  useEffect(() => { setData(null); load() }, [load])

  async function exportCsv() {
    try {
      await download(`/api/admin/export?date=${payDate}&tz=${encodeURIComponent(timeZone)}`, `payroll-${payDate}.csv`)
    } catch (err) {
      setError(err.message)
    }
  }

  const rows = (data?.payDate === payDate ? data.rows : []).map((row) => ({
    ...row,
    totals: payrollTotals(row.weeks.map((w) => w.minutes), row.employee),
    status: payrollStatus(row.weeks),
  }))
  const counts = {
    submitted: rows.filter((r) => r.status.key === 'submitted').length,
    approved: rows.filter((r) => r.status.key === 'approved').length,
    open: rows.filter((r) => r.status.key === 'open').length,
  }
  const sum = (key) => rows.reduce((total, r) => total + (r.totals[key] ?? 0), 0)
  const visible = rows.filter((r) => filter === 'all' || r.status.key === filter)
  const selectedRow = rows.find((r) => r.employee.id === selected)
  // Keep the staff member open while another payroll loads, or for a payroll they aren't listed on.
  if (selectedRow) lastEmployee.current = selectedRow.employee
  const detailEmployee = selected
    ? selectedRow?.employee ?? (lastEmployee.current?.id === selected ? lastEmployee.current : null)
    : null

  return (
    <div className="admin-view">
      <section className="panel">
        <div className="panel-heading admin-heading">
          <PayrollNav payDate={payDate} data={data?.payDate === payDate ? data : null} onChange={changePayroll} />
          <button type="button" className="secondary-button" onClick={exportCsv} disabled={!rows.length}>
            <Download size={16} aria-hidden="true" /> Export payroll CSV
          </button>
        </div>
        <dl className="stat-row">
          <div><dt>Needs review</dt><dd>{counts.submitted}</dd></div>
          <div><dt>Total hours</dt><dd>{sum('totalHours').toFixed(2)}</dd></div>
          <div><dt>Overtime hours</dt><dd>{sum('overtimeHours').toFixed(2)}</dd></div>
          <div><dt>Overtime pay</dt><dd>{formatMoney(sum('overtimePay'))}</dd></div>
          <div><dt>Total gross</dt><dd>{formatMoney(sum('grossPay'))}</dd></div>
        </dl>
      </section>

      <ErrorBanner message={error} onDismiss={() => setError('')} />

      {detailEmployee ? (
        <StaffDetail
          key={detailEmployee.id}
          employee={detailEmployee}
          weekStart={weekStart}
          onWeekChange={changeWeek}
          onDirtyChange={handleDirty}
          onBack={() => { dirtyRef.current = false; setSelected(null) }}
          onChanged={load}
        />
      ) : (
        <section className="panel">
          <div className="filter-row" role="group" aria-label="Filter staff">
            {FILTERS.map(([key, label]) => (
              <button key={key} type="button" className={`filter-chip ${filter === key ? 'is-active' : ''}`} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {label}{key !== 'all' && <span>{counts[key]}</span>}
              </button>
            ))}
          </div>
          {!data ? (
            <p className="muted-line">Loading payroll…</p>
          ) : visible.length ? (
            <div className="payroll-table-wrap">
              <table className="payroll-table">
                <thead>
                  <tr>
                    <th scope="col">Employee</th>
                    {data.weeks.map((w, i) => (
                      <th key={w.weekStart} scope="col" className="num">Week {i + 1}<small>{formatShortDate(w.weekStart)}</small></th>
                    ))}
                    <th scope="col" className="num">Total</th>
                    <th scope="col" className="num">Regular</th>
                    <th scope="col" className="num">OT @ 1.5</th>
                    <th scope="col" className="num">Salary<small>FTE</small></th>
                    <th scope="col" className="num">Hourly</th>
                    <th scope="col" className="num">Regular pay</th>
                    <th scope="col" className="num">OT pay</th>
                    <th scope="col" className="num">Total gross</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => {
                    const t = row.totals
                    return (
                      <tr key={row.employee.id}>
                        <th scope="row">
                          <button type="button" className="staff-link" onClick={() => openStaff(row.employee.id)}>
                            <strong>{displayName(row.employee)}{row.clockedIn && <span className="live-dot" title="Clocked in now" aria-label="Clocked in now" />}</strong>
                            <small>{row.employee.email}{row.employee.notInvited && ' · not invited'}</small>
                          </button>
                        </th>
                        {row.weeks.map((w, i) => (
                          <td key={w.weekStart} className={`num ${t.overtimeByWeek[i] > 0 ? 'has-overtime' : ''}`}>
                            {formatHours(t.weekHours[i])}
                            <small><StatusDot timecard={w.timecard} /></small>
                          </td>
                        ))}
                        <td className="num strong">{formatHours(t.totalHours)}</td>
                        <td className="num">{formatHours(t.regularHours)}</td>
                        <td className={`num ${t.overtimeHours > 0 ? 'has-overtime' : ''}`}>{formatHours(t.overtimeHours)}</td>
                        <td className="num">{formatSalary(t.annualSalary)}<small>{t.hasSalary ? formatFte(t.fte) : 'Not set'}</small></td>
                        <td className="num">{formatMoney(t.hourlyRate)}</td>
                        <td className="num">{formatMoney(t.regularPay)}</td>
                        <td className="num">{formatMoney(t.overtimePay)}</td>
                        <td className="num strong">{formatMoney(t.grossPay)}</td>
                        <td><StatusPill timecard={{ status: row.status.status }} label={row.status.label} /></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty-state">
              <div className="empty-icon"><Users size={26} aria-hidden="true" /></div>
              <h3>{rows.length ? 'Nothing here' : 'No staff yet'}</h3>
              <p>{rows.length ? 'No timecards match this filter.' : 'Add non-exempt staff on the Employees tab and they appear here, ready for you to enter their time, even before they’re invited. Exempt staff are left off payroll.'}</p>
            </div>
          )}
        </section>
      )}
    </div>
  )
}

function StatusDot({ timecard }) {
  const label = timecard ? { submitted: 'Submitted', approved: 'Approved', returned: 'Returned' }[timecard.status] : 'Not submitted'
  return <span className={`status-text status-text-${timecard?.status ?? 'open'}`}>{label}</span>
}
