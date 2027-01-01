import { useEffect, useState } from 'react'
import { api, download, readUpload } from '../lib/api.js'
import { formatShortDate } from '../lib/format.js'
import { Check, Field, FileField, Select, useRecords } from './fields.jsx'
import { ErrorBanner, today } from './ui.jsx'

const KINDS = ['Teaching license', 'ACSI certification', 'Degree or transcript', 'First Aid / CPR', 'Background check (BCI/FBI)', 'Other']

function Expiry({ date }) {
  if (!date) return '—'
  const expired = date < today()
  const year = date.slice(0, 4)
  return <span className={expired ? 'credential-expired' : ''}>{expired ? 'Expired ' : ''}{formatShortDate(date)}{formatShortDate(date).includes(year) ? '' : `, ${year}`}</span>
}

/** Position, scale placement and credentials, shown under the employee being edited. */
export default function EmployeeProfile({ employeeId }) {
  const path = `/api/admin/records/employees/${encodeURIComponent(employeeId)}`
  const { data, error, setError, busy, run } = useRecords(path)
  const [form, setForm] = useState(null)
  const [credential, setCredential] = useState(null)
  const [file, setFile] = useState(null)
  const [saved, setSaved] = useState(false)
  useEffect(() => { if (data) setForm(data.profile) }, [data])
  if (!data || !form) return <ErrorBanner message={error} />

  const f = { form, setForm: (next) => { setSaved(false); setForm(next) } }
  const c = { form: credential, setForm: setCredential }
  const edit = (item) => { setFile(null); setCredential(item) }
  async function saveProfile(e) {
    e.preventDefault()
    setSaved(Boolean(await run(() => api('PUT', path, form))))
  }
  async function saveCredential(e) {
    e.preventDefault()
    const target = credential.id ? `/api/admin/records/credentials/${credential.id}` : `${path}/credentials`
    if (await run(async () => api(credential.id ? 'PUT' : 'POST', target, { ...credential, upload: await readUpload(file) }))) setCredential(null)
  }
  return (
    <div className="employee-profile">
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      <h4 className="eyebrow">Position and scale placement</h4>
      <form className="holiday-form" onSubmit={saveProfile}>
        <Field {...f} name="position" label="Position" type="text" maxLength={120} grow />
        <Select {...f} name="jobDescriptionId" label="Job description"><option value="">None</option>{data.jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}</Select>
        <Select {...f} name="lane" label="Education level">
          <option value="">Not on the scale</option>
          {form.lane && !data.lanes.includes(form.lane) && <option value={form.lane}>{form.lane}</option>}
          {data.lanes.map((l) => <option key={l} value={l}>{l}</option>)}
        </Select>
        <Field {...f} name="experienceYears" label="Years of service" type="number" min="0" max="60" step="1" />
        <Check {...f} name="aide" label="Aide" />
        <Check {...f} name="medical" label="Medical allowance" />
        <button type="submit" className="secondary-button" disabled={busy}>Save placement</button>
        {saved && <span className="muted-note" role="status">Saved.</span>}
      </form>
      <p className="muted-note">New contracts start with these details. The medical allowance follows total FTE across all of the person’s roles.</p>
      <h4 className="eyebrow leave-heading">Credentials and licenses</h4>
      {data.credentials.length > 0 && (
        <div className="payroll-table-wrap">
          <table className="payroll-table leave-table">
            <thead><tr><th>Credential</th><th>Number</th><th>Expires</th><th>File</th><th /></tr></thead>
            <tbody>
              {data.credentials.map((item) => (
                <tr key={item.id}>
                  <td>{item.name}<small>{[item.kind, item.issuer].filter(Boolean).join(' · ')}</small></td>
                  <td>{item.number || '—'}</td>
                  <td><Expiry date={item.expiresOn} /></td>
                  <td>{item.fileId && <button type="button" className="text-button" onClick={() => run(() => download(`/api/admin/records/files/${item.fileId}`, item.name))}>Download</button>}</td>
                  <td className="num leave-actions">
                    <button type="button" className="text-button" onClick={() => edit(item)}>Edit</button>
                    <button type="button" className="text-button" disabled={busy} onClick={() => window.confirm(`Delete ${item.name}?`) && run(() => api('DELETE', `/api/admin/records/credentials/${item.id}`))}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {credential ? (
        <form className="leave-editor" onSubmit={saveCredential}>
          <div className="holiday-form">
            <Select {...c} name="kind" label="Type">{KINDS.map((k) => <option key={k}>{k}</option>)}</Select>
            <Field {...c} name="name" label="Name" type="text" maxLength={160} placeholder="5-year professional, grades 7–12" required grow />
            <Field {...c} name="issuer" label="Issued by" type="text" maxLength={120} />
            <Field {...c} name="number" label="License number" type="text" maxLength={80} />
            <Field {...c} name="issuedOn" label="Issued" type="date" />
            <Field {...c} name="expiresOn" label="Expires" type="date" min={credential.issuedOn || undefined} />
            <Field {...c} name="note" label="Note" type="text" maxLength={500} grow />
            <FileField label={credential.fileId ? 'Replace the copy' : 'Copy (PDF, Word or photo)'} accept=".pdf,.doc,.docx,.png,.jpg,.jpeg" onChange={setFile} />
          </div>
          <div className="contract-buttons">
            <button type="submit" className="secondary-button" disabled={busy}>Save credential</button>
            <button type="button" className="text-button" onClick={() => setCredential(null)}>Cancel</button>
          </div>
        </form>
      ) : <button type="button" className="text-button" onClick={() => edit({ kind: KINDS[0], name: '', issuer: '', number: '', issuedOn: '', expiresOn: '', note: '' })}>+ Add a credential</button>}
    </div>
  )
}

/** Credentials that have expired or will within 90 days. */
export function ExpiringCredentials() {
  const { data } = useRecords('/api/admin/records/expiring')
  if (!data?.length) return null
  return (
    <section className="panel">
      <h2 className="panel-title">Credentials expired or expiring within 90 days</h2>
      <ul className="credential-list">{data.map((c) => <li key={c.id}><strong>{c.employeeName}</strong> {c.name} · <Expiry date={c.expiresOn} /></li>)}</ul>
    </section>
  )
}
