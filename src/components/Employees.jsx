import { useCallback, useEffect, useState } from 'react'
import { Clock3, Mail, Pencil, Plus, Send, Trash2, UserPlus, Users, X } from 'lucide-react'
import { api } from '../lib/api.js'
import {
  DEFAULT_INVITATION_TEMPLATE, EMPLOYEE_NAME_LIMIT, fillInvitationTemplate, INVITATION_EXPIRY_DAYS, INVITATION_MESSAGE_LIMIT,
  INVITATION_SENDER, INVITATION_SUBJECT_LIMIT,
} from '../lib/invitation.js'
import { PAY_TYPES } from '../lib/contracts.js'
import { payrollTotals } from '../lib/pay.js'
import { displayName, formatFte, formatMoney, formatSalary } from '../lib/format.js'
import EmployeeProfile, { ExpiringCredentials } from './EmployeeProfile.jsx'
import { ErrorBanner } from './ui.jsx'

const STATUS = {
  not_invited: { label: 'Not invited', className: 'status-open' },
  invited: { label: 'Invite sent', className: 'status-submitted' },
  invite_expired: { label: 'Invite expired', className: 'status-returned' },
  active: { label: 'Signed up', className: 'status-approved' },
  no_account: { label: 'No sign-in account', className: 'status-returned' },
  unknown: { label: 'Unknown', className: 'status-open' },
}

const fteToPercent = (fte) => String(Math.round(Number(fte ?? 1) * 10000) / 100)

function EmployeeForm({ employee, onSave, onCancel, onDelete, busy }) {
  const isNew = !employee
  const [fullName, setFullName] = useState(employee?.fullName ?? '')
  const [email, setEmail] = useState(employee?.email ?? '')
  const [salary, setSalary] = useState(employee?.annualSalary ?? '')
  const [fte, setFte] = useState(fteToPercent(employee?.fte))
  const [active, setActive] = useState(employee?.active ?? true)
  const [payType, setPayType] = useState(employee?.nonExempt === false ? 'exempt' : employee?.hourlyRate ? 'hourly' : 'salary')
  const [rate, setRate] = useState(employee?.hourlyRate ?? '')
  const isHourly = payType === 'hourly'
  const [writeInvite, setWriteInvite] = useState(true)

  const hourly = payrollTotals([], { annualSalary: salary === '' ? null : Number(salary), fte: Number(fte) / 100, hourlyRate: isHourly ? Number(rate) : null }).hourlyRate

  function submit(event) {
    event.preventDefault()
    onSave({
      fullName,
      email,
      annualSalary: salary === '' ? null : Number(salary),
      fte: Number(fte) / 100,
      nonExempt: payType !== 'exempt',
      hourlyRate: isHourly ? Number(rate) : null,
      ...(isNew ? {} : { active }),
    }, writeInvite)
  }

  return (
    <form className="employee-form" onSubmit={submit}>
      <div className="employee-form-grid">
        <label className="stack-field">
          <span>Name</span>
          <input type="text" autoComplete="off" maxLength={EMPLOYEE_NAME_LIMIT} value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="First and last name" required />
        </label>
        <label className="stack-field">
          <span>Email address</span>
          <input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@school.org" required />
        </label>
        <label className="stack-field">
          <span>Pay type</span>
          <select value={payType} onChange={(e) => setPayType(e.target.value)}>{Object.entries(PAY_TYPES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        </label>
        {isHourly && (
          <label className="stack-field">
            <span>Hourly rate</span>
            <span className="affix-input">
              <span aria-hidden="true">$</span>
              <input type="number" inputMode="decimal" min="0.01" step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} required />
            </span>
          </label>
        )}
        <label className="stack-field">
          <span>{isHourly ? 'Fixed yearly pay, if any' : 'Annual salary'}</span>
          <span className="affix-input">
            <span aria-hidden="true">$</span>
            <input type="number" inputMode="decimal" min="0" step="0.01" value={salary} onChange={(e) => setSalary(e.target.value)} placeholder="e.g. 40560" />
          </span>
        </label>
        <label className="stack-field">
          <span>FTE</span>
          <span className="affix-input">
            <input type="number" inputMode="decimal" min="1" max="150" step="1" value={fte} onChange={(e) => setFte(e.target.value)} required />
            <span aria-hidden="true">%</span>
          </span>
        </label>
      </div>
      <p className="muted-note">
        Hourly rate for overtime: <strong>{hourly ? formatMoney(hourly) : '—'}</strong> ({isHourly ? 'hourly rate + fixed yearly pay' : 'annual salary'} ÷ (2080 × FTE)).
        {!isNew && employee.status !== 'not_invited' && ' Changing the email also changes the address they sign in with.'}
      </p>
      <p className="muted-note">Non-Exempt employees enter weekly timecards, appear on the Payroll tab, and earn overtime after 40 hours worked in a week. Exempt employees do none of these.</p>
      <div className="employee-form-actions">
        {isNew ? (
          <label className="check-field">
            <input type="checkbox" checked={writeInvite} onChange={(e) => setWriteInvite(e.target.checked)} />
            <span>Write an invitation after saving</span>
          </label>
        ) : (
          <label className="check-field">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span>Active (on payroll and can sign in)</span>
          </label>
        )}
        <span className="spacer" />
        {onDelete && (
          <button type="button" className="text-button danger-text" onClick={onDelete} disabled={busy}>
            <Trash2 size={15} aria-hidden="true" /> Delete
          </button>
        )}
        <button type="button" className="secondary-button" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="primary-button compact" disabled={busy || !fullName.trim() || !email.trim()}>
          {busy ? 'Saving…' : isNew ? (writeInvite ? 'Add & write invite' : 'Add employee') : 'Save changes'}
        </button>
      </div>
    </form>
  )
}

function InvitationTemplateEditor({ template, busy, onSave, onCancel }) {
  const [draft, setDraft] = useState(template)
  const [error, setError] = useState('')

  function edit(field, value) {
    setDraft((current) => ({ ...current, [field]: value }))
  }

  async function save(event) {
    event.preventDefault()
    setError('')
    try { await onSave(draft) } catch (err) { setError(err.message) }
  }

  return (
    <form className="employee-editor is-new invitation-composer" aria-labelledby="template-title" onSubmit={save}>
      <h3 id="template-title" className="editor-title"><Mail size={17} aria-hidden="true" /> Invitation template</h3>
      <p className="muted-note">This template is shared by all administrators. Saving it updates future drafts without sending any emails.</p>
      <label className="stack-field">
        <span>Subject</span>
        <input type="text" autoFocus value={draft.subject} onChange={(event) => edit('subject', event.target.value)}
          maxLength={INVITATION_SUBJECT_LIMIT} aria-describedby="template-fields-help" required disabled={busy} />
      </label>
      <label className="stack-field">
        <span>Message</span>
        <textarea value={draft.message} onChange={(event) => edit('message', event.target.value)} rows={7}
          maxLength={INVITATION_MESSAGE_LIMIT} aria-describedby="template-fields-help" required disabled={busy} />
      </label>
      <p id="template-fields-help" className="muted-note">
        Use <code>{'{{name}}'}</code> for the employee’s name. Put <code>{'{{timecard_instructions}}'}</code> on its own line where the instructions below should appear.
      </p>
      <label className="stack-field">
        <span>Timecard instructions (optional)</span>
        <textarea value={draft.timecardInstructions} onChange={(event) => edit('timecardInstructions', event.target.value)} rows={6}
          maxLength={INVITATION_MESSAGE_LIMIT} aria-describedby="template-instructions-help" disabled={busy} />
      </label>
      <p id="template-instructions-help" className="muted-note">Only employees who track time receive these instructions. The app always adds the secure setup link separately.</p>
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      <div className="employee-form-actions">
        <button type="button" className="text-button" disabled={busy} onClick={() => {
          setDraft(DEFAULT_INVITATION_TEMPLATE)
          setError('')
        }}>Load built-in text</button>
        <span className="spacer" />
        <button type="button" className="secondary-button" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="primary-button compact" disabled={busy || !draft.subject.trim() || !draft.message.trim()}>
          {busy ? 'Saving…' : 'Save template'}
        </button>
      </div>
    </form>
  )
}

function InvitationComposer({ employee, template, ready, busy, onSend, onCancel }) {
  const [draft, setDraft] = useState(() => fillInvitationTemplate(template, employee))
  const { subject, message } = draft
  const [error, setError] = useState('')

  async function send(event) {
    event.preventDefault()
    setError('')
    try { await onSend({ email: employee.email, subject, message }) } catch (err) { setError(err.message) }
  }

  return (
    <form className="employee-editor is-new invitation-composer" aria-labelledby="invitation-title" onSubmit={send}>
      <h3 id="invitation-title" className="editor-title"><Mail size={17} aria-hidden="true" /> Write an invitation</h3>
      <dl className="invitation-addresses">
        <div><dt>From</dt><dd>{INVITATION_SENDER}</dd></div>
        <div><dt>To</dt><dd>{employee.email}</dd></div>
      </dl>
      <label className="stack-field">
        <span>Subject</span>
        <input type="text" autoFocus value={subject} onChange={(event) => setDraft({ ...draft, subject: event.target.value })} maxLength={INVITATION_SUBJECT_LIMIT} required disabled={busy} />
      </label>
      <label className="stack-field">
        <span>Message</span>
        <textarea value={message} onChange={(event) => setDraft({ ...draft, message: event.target.value })} rows={10}
          maxLength={INVITATION_MESSAGE_LIMIT} aria-describedby="invitation-link-note" required disabled={busy} />
      </label>
      <p id="invitation-link-note" className="muted-note">A one-time account setup link is added when you send the invitation. It expires in {INVITATION_EXPIRY_DAYS} days.</p>
      {!ready && <p className="muted-note" role="status">Microsoft 365 delivery isn’t configured here yet. You can review and edit the template, but can’t send it from this site.</p>}
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      <div className="employee-form-actions">
        <button type="button" className="text-button" disabled={busy} onClick={() => {
          setDraft(fillInvitationTemplate(template, employee))
          setError('')
        }}>Restore template</button>
        <span className="spacer" />
        <button type="button" className="secondary-button" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="primary-button compact" disabled={!ready || busy || !subject.trim() || !message.trim()}>
          <Send size={15} aria-hidden="true" /> {busy ? 'Sending…' : 'Send invitation'}
        </button>
      </div>
    </form>
  )
}

const FILTERS = [
  ['active', 'Active'],
  ['inactive', 'Inactive'],
  ['all', 'All'],
]

export default function Employees({ onEnterTime }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState(null)
  const [editingTemplate, setEditingTemplate] = useState(false)
  const [composing, setComposing] = useState(null)
  const [busy, setBusy] = useState(null)
  const [filter, setFilter] = useState('active')

  const load = useCallback(async () => {
    try { setData(await api('GET', '/admin-api/employees')) } catch (err) { setError(err.message) }
  }, [])

  useEffect(() => { load() }, [load])

  async function run(key, fn) {
    setBusy(key)
    setError('')
    setNotice('')
    try { await fn(); await load() } catch (err) { setError(err.message) } finally { setBusy(null) }
  }

  const add = (values, writeInvite) => run('new', async () => {
    const result = await api('POST', '/admin-api/employees', values)
    setAdding(false)
    if (writeInvite) setComposing(result.employee)
    setNotice(`${result.employee.fullName} was added. ${writeInvite ? 'Review the invitation before sending.' : 'Write an invitation when you’re ready.'}`)
  })

  const save = (employee, values) => run(employee.id, async () => {
    await api('PATCH', `/admin-api/employees/${encodeURIComponent(employee.id)}`, values)
    setEditing(null)
    const email = values.email.trim().toLowerCase()
    const writeReplacement = values.active && email !== employee.email.toLowerCase() && ['invited', 'invite_expired'].includes(employee.status)
    if (writeReplacement) setComposing({ ...employee, ...values, email })
    setNotice(writeReplacement ? 'Saved. Review the invitation for the new address before sending.' : `Saved ${values.fullName.trim()}.`)
  })

  async function sendInvitation(draft) {
    setBusy(composing.id)
    setNotice('')
    try {
      await api('POST', `/admin-api/employees/${encodeURIComponent(composing.id)}/invite`, draft)
      setComposing(null)
      setNotice(`Microsoft 365 accepted the invitation for delivery to ${draft.email}.`)
      await load()
    } finally {
      setBusy(null)
    }
  }

  async function saveTemplate(draft) {
    setBusy('template')
    setNotice('')
    try {
      const { invitationTemplate } = await api('PUT', '/admin-api/employees/invitation-template', draft)
      setData((current) => ({ ...current, invitationTemplate }))
      setEditingTemplate(false)
      setNotice('Invitation template saved. New invitation drafts will use it.')
    } finally {
      setBusy(null)
    }
  }

  const remove = (employee) => {
    if (!window.confirm(`Delete ${displayName(employee)}? They haven't been invited yet, so nothing else is affected.`)) return
    run(employee.id, async () => {
      await api('DELETE', `/admin-api/employees/${encodeURIComponent(employee.id)}`)
      setEditing(null)
    })
  }

  const list = data?.employees ?? []
  const invitationTemplate = data?.invitationTemplate ?? DEFAULT_INVITATION_TEMPLATE
  const editorLocked = Boolean(composing || editingTemplate || busy)
  const visible = list.filter((e) => filter === 'all' || (filter === 'active' ? e.active : !e.active))
  const counts = { active: list.filter((e) => e.active).length, inactive: list.filter((e) => !e.active).length, all: list.length }

  return (
    <div className="admin-view">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2 className="panel-title">Employees</h2>
            <p className="panel-subtitle">Add staff, set their pay and FTE, and email them an invitation to sign in. You can enter time for non-exempt staff right away, even before inviting them. Only non-exempt staff keep timecards and appear on payroll.</p>
          </div>
          <div className="employee-heading-actions">
            <button type="button" className="secondary-button compact" disabled={!data || editorLocked || adding || Boolean(editing)}
              onClick={() => { setEditingTemplate(true); setNotice('') }}>
              <Mail size={16} aria-hidden="true" /> Edit invitation template
            </button>
            {!adding && (
              <button type="button" className="primary-button compact" disabled={editorLocked} onClick={() => { setAdding(true); setEditing(null) }}>
                <UserPlus size={16} aria-hidden="true" /> Add employee
              </button>
            )}
          </div>
        </div>

        {adding && (
          <div className="employee-editor is-new">
            <h3 className="editor-title"><Plus size={16} aria-hidden="true" /> New employee</h3>
            <EmployeeForm onSave={add} onCancel={() => setAdding(false)} busy={busy === 'new'} />
          </div>
        )}

        {notice && (
          <div className="form-notice" role="status">
            <Mail size={16} aria-hidden="true" />
            <span>{notice}</span>
            <button type="button" className="icon-button small" onClick={() => setNotice('')} aria-label="Dismiss"><X size={15} aria-hidden="true" /></button>
          </div>
        )}
        {editingTemplate && (
          <InvitationTemplateEditor template={invitationTemplate} busy={busy === 'template'}
            onSave={saveTemplate} onCancel={() => setEditingTemplate(false)} />
        )}
        {composing && (
          <InvitationComposer key={composing.id} employee={composing} template={invitationTemplate} ready={data?.invitationMailConfigured}
            busy={busy === composing.id} onSend={sendInvitation} onCancel={() => setComposing(null)} />
        )}
        <ErrorBanner message={error} onDismiss={() => setError('')} />
        {data && !data.identityAvailable && (
          <p className="muted-note">Some sign-in statuses couldn’t be loaded right now.</p>
        )}

        <div className="filter-row employee-filters" role="group" aria-label="Filter employees">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" className={`filter-chip ${filter === key ? 'is-active' : ''}`} aria-pressed={filter === key} onClick={() => setFilter(key)}>
              {label}<span>{counts[key]}</span>
            </button>
          ))}
        </div>

        {!data ? (
          error ? null : <p className="muted-line">Loading employees…</p>
        ) : visible.length ? (
          <div className="payroll-table-wrap">
            <table className="payroll-table employee-table">
              <thead>
                <tr>
                  <th scope="col">Employee</th>
                  <th scope="col" className="num">Annual salary</th>
                  <th scope="col" className="num">FTE</th>
                  <th scope="col" className="num">Hourly rate</th>
                  <th scope="col" className="num">Regular pay<small>per payroll</small></th>
                  <th scope="col">Sign-in</th>
                  <th scope="col"><span className="visually-hidden">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {visible.map((employee) => {
                  const t = payrollTotals([], employee)
                  const status = STATUS[employee.status] ?? STATUS.unknown
                  const canInvite = employee.active && !employee.isAdmin && ['not_invited', 'invited', 'invite_expired', 'no_account'].includes(employee.status)
                  if (editing === employee.id) {
                    return (
                      <tr key={employee.id} className="is-editing">
                        <td colSpan={7}>
                          <div className="employee-editor">
                            <h3 className="editor-title"><Pencil size={15} aria-hidden="true" /> {displayName(employee)}</h3>
                            <EmployeeForm
                              employee={employee}
                              busy={busy === employee.id}
                              onSave={(values) => save(employee, values)}
                              onCancel={() => setEditing(null)}
                              onDelete={employee.status === 'not_invited' && !employee.hasEntries ? () => remove(employee) : null}
                            />
                            <EmployeeProfile employeeId={employee.id} />
                          </div>
                        </td>
                      </tr>
                    )
                  }
                  return (
                    <tr key={employee.id} className={employee.active ? '' : 'is-inactive'}>
                      <th scope="row">
                        <span className="employee-name">
                          <strong>
                            {displayName(employee)}
                            {employee.isAdmin && <span className="role-chip small">Admin</span>}
                            {!employee.nonExempt && <span className="role-chip small exempt-chip" title="Exempt: no timecards, not on payroll">Exempt</span>}
                          </strong>
                          <small>{employee.email}</small>
                        </span>
                      </th>
                      <td className="num">{formatSalary(t.annualSalary)}</td>
                      <td className="num">{formatFte(employee.fte)}</td>
                      <td className="num">{formatMoney(t.hourlyRate)}</td>
                      <td className="num">{t.isHourly ? 'By hours' : formatMoney(t.regularPay)}</td>
                      <td>
                        <span className={`status-pill ${employee.active ? status.className : 'status-open'}`}>{employee.active ? status.label : 'Inactive'}</span>
                        {employee.status === 'invited' && employee.invitedAt && (
                          <small>Sent {new Date(employee.invitedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</small>
                        )}
                      </td>
                      <td>
                        <div className="row-actions">
                          {canInvite && (
                            <button type="button" className="secondary-button small-button" disabled={editorLocked}
                              onClick={() => { setComposing(employee); setAdding(false); setEditing(null); setNotice('') }}>
                              <Mail size={14} aria-hidden="true" /> {employee.status === 'invited' || employee.status === 'invite_expired' ? 'Write new invite' : 'Write invite'}
                            </button>
                          )}
                          {onEnterTime && employee.active && employee.nonExempt && (
                            <button type="button" className="secondary-button small-button" disabled={Boolean(busy)} onClick={() => onEnterTime(employee.id)} title="Open this employee’s timecard on the Payroll tab">
                              <Clock3 size={14} aria-hidden="true" /> Enter time
                            </button>
                          )}
                          <button type="button" className="icon-button small" onClick={() => { setEditing(employee.id); setAdding(false) }} aria-label={`Edit ${displayName(employee)}`} disabled={editorLocked}>
                            <Pencil size={15} aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty-state">
            <div className="empty-icon"><Users size={26} aria-hidden="true" /></div>
            <h3>{list.length ? 'Nobody here' : 'No employees yet'}</h3>
            <p>{list.length ? 'No employees match this filter.' : 'Add your first employee to send them an invitation.'}</p>
          </div>
        )}
      </section>
      <ExpiringCredentials />
    </div>
  )
}
