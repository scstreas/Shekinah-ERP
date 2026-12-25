import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { dates, hoursText, warnings } from '../lib/leave.js'
import { ErrorBanner } from './ui.jsx'

export const PILL = { pending: ['submitted', 'Pending'], approved: ['approved', 'Approved'], denied: ['returned', 'Denied'] }
export function LeavePill({ status }) {
  const [style, label] = PILL[status]
  return <span className={`status-pill status-${style}`}>{label}</span>
}

/** Fields shared by a staff request and an absence recorded by the office. */
export function AbsenceForm({ types, busy, submitLabel, onSubmit, children }) {
  const empty = { type: '', startDate: '', endDate: '', hours: '', note: '' }
  const [form, setForm] = useState(empty)
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }))
  const active = types.filter((t) => t.active)
  const chosen = active.find((t) => t.code === form.type)

  async function submit(e) {
    e.preventDefault()
    if (await onSubmit(form)) setForm(empty)
  }

  return (
    <form className="leave-form" onSubmit={submit}>
      <div className="holiday-form">
        {children}
        <label className="stack-field">
          <span>Leave type</span>
          <select value={form.type} onChange={set('type')} required>
            <option value="">Choose…</option>
            {active.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
          </select>
        </label>
        <label className="stack-field"><span>First day</span><input type="date" value={form.startDate} onChange={set('startDate')} required /></label>
        <label className="stack-field"><span>Last day</span><input type="date" value={form.endDate} min={form.startDate} placeholder="Same day" onChange={set('endDate')} /></label>
        <label className="stack-field"><span>Total hours</span><input type="number" min="0.25" step="0.25" value={form.hours} onChange={set('hours')} required /></label>
        <label className="stack-field grow"><span>Note (optional)</span><input type="text" maxLength={500} value={form.note} onChange={set('note')} /></label>
        <button type="submit" className="secondary-button" disabled={busy}>{submitLabel}</button>
      </div>
      <p className="muted-note">{chosen ? chosen.helpText : 'Choose a leave type to see what it covers.'} Leave the last day empty for a single day.</p>
    </form>
  )
}

export default function Leave() {
  const [data, setData] = useState(null)
  const [yearId, setYearId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setData(await api('GET', `/api/leave${yearId ? `?year=${yearId}` : ''}`)) } catch (err) { setError(err.message) }
  }, [yearId])
  useEffect(() => { load() }, [load])

  async function run(action, message) {
    setBusy(true); setError(''); setNotice('')
    try { await action(); setNotice(message); await load(); return true } catch (err) { setError(err.message); return false } finally { setBusy(false) }
  }

  if (!data) return <section className="panel"><ErrorBanner message={error} />{!error && <p className="muted-line">Loading leave…</p>}</section>
  const { balance, types, year, years, requests } = data

  return (
    <div className="leave-stack">
      <section className="panel">
        <div className="panel-heading">
          <div><h2 className="panel-title">My leave</h2><p className="panel-subtitle">School year {year.name}</p></div>
          {years.length > 1 && (
            <select aria-label="School year" value={year.id} onChange={(e) => setYearId(e.target.value)}>
              {years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
            </select>
          )}
        </div>
        {balance ? (
          <dl className="stat-row">
            {['sick', 'personal'].map((k) => (
              <div key={k}>
                <dt>{k === 'sick' ? 'Sick left' : 'Personal left'}</dt>
                <dd>{hoursText(balance[`${k}Balance`])}</dd>
                <small>{hoursText(balance[`${k}Used`])} used of {hoursText(balance[`${k}Allowed`])}</small>
              </div>
            ))}
          </dl>
        ) : (
          <p className="muted-note">Your leave balances haven’t been set up for this year. You can still send a request.</p>
        )}
        <h3 className="eyebrow leave-heading">Request leave</h3>
        <AbsenceForm
          types={types} busy={busy} submitLabel="Send request"
          onSubmit={(form) => run(() => api('POST', '/api/leave', form), 'Request sent. It shows as Pending until it’s reviewed.')}
        />
        <p className="muted-note">For sick days, also let your principal know before your workday starts.</p>
        {notice && <p className="form-notice" role="status">{notice}</p>}
        <ErrorBanner message={error} onDismiss={() => setError('')} />
      </section>

      <section className="panel">
        <h2 className="panel-title">My requests</h2>
        {requests.length ? (
          <div className="payroll-table-wrap">
            <table className="payroll-table leave-table">
              <thead><tr><th>Dates</th><th>Type</th><th className="num">Hours</th><th>Status</th><th><span className="visually-hidden">Actions</span></th></tr></thead>
              <tbody>
                {requests.map((r) => (
                  <tr key={r.id}>
                    <td>{dates(r)}{r.note && <small>{r.note}</small>}</td>
                    <td>{r.typeName}{r.status === 'pending' && warnings(r, { types, balance, year }).map((w) => <small key={w} className="leave-warning">{w}</small>)}</td>
                    <td className="num">{hoursText(r.hours)}</td>
                    <td><LeavePill status={r.status} /></td>
                    <td className="num">
                      {r.status === 'pending' && (
                        <button type="button" className="text-button" disabled={busy} onClick={() => run(() => api('DELETE', `/api/leave/${r.id}`), 'Request cancelled.')}>Cancel</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted-line">No requests this school year.</p>}
      </section>

      <section className="panel">
        <h2 className="panel-title">Leave types</h2>
        <dl className="leave-guide">
          {types.filter((t) => t.active).map((t) => <div key={t.code}><dt>{t.name}</dt><dd>{t.helpText}</dd></div>)}
        </dl>
      </section>
    </div>
  )
}
