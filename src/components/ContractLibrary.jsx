import { useState } from 'react'
import { api, download, readUpload } from '../lib/api.js'
import { FIELDS } from '../lib/agreement.js'
import { formatMoney } from '../lib/format.js'
import { Check, Field, FileField, TextArea, useRecords } from './fields.jsx'
import { ErrorBanner } from './ui.jsx'

const STARTER = `## Summary
What this position is responsible for, in two or three sentences.
## Responsibilities
- First responsibility
- Second responsibility
## Qualifications
- Education, licenses and experience
## Reports to
Position title`

export function JobDescriptions() {
  const { data, error, setError, busy, run } = useRecords('/api/admin/records/jobs')
  const [form, setForm] = useState(null)
  const [file, setFile] = useState(null)
  const f = { form, setForm }
  const edit = (job) => { setFile(null); setForm(job) }
  async function save(e) {
    e.preventDefault()
    const done = await run(async () => api(form.id ? 'PUT' : 'POST', `/api/admin/records/jobs${form.id ? `/${form.id}` : ''}`, { ...form, upload: await readUpload(file) }))
    if (done) setForm(null)
  }
  const blank = { title: '', category: '', body: STARTER, salaryLow: '', salaryHigh: '', salaryNote: '', active: true }
  return (
    <>
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      <p className="muted-note">Write a description here, upload one, or both. Assign it to a person on the Employees tab or on their contract. Written text is attached to the agreement PDF; uploaded files are kept here for reference.</p>
      {form ? (
        <form className="leave-editor" onSubmit={save}>
          <h3 className="editor-title">{form.id ? form.title : 'New job description'}</h3>
          <div className="holiday-form">
            <Field {...f} name="title" label="Job title" type="text" maxLength={120} required grow />
            <Field {...f} name="category" label="Group" type="text" maxLength={60} placeholder="Office, Teaching…" />
          </div>
          <TextArea {...f} name="body" label="Description" rows={14} maxLength={30000} />
          <p className="muted-note">Start a heading with ## and a list item with a dash.</p>
          <div className="holiday-form">
            <Field {...f} name="salaryLow" label="Suggested salary, low" type="number" min="0" step="0.01" />
            <Field {...f} name="salaryHigh" label="Suggested salary, high" type="number" min="0" step="0.01" />
            <Field {...f} name="salaryNote" label="Where the range came from, and when" type="text" maxLength={1000} grow />
          </div>
          <div className="holiday-form">
            <FileField label={form.fileId ? 'Replace the uploaded file' : 'Upload a file (PDF or Word)'} accept=".pdf,.doc,.docx" onChange={setFile} />
            {form.id && <Check {...f} name="active" label="In use" />}
          </div>
          <div className="contract-buttons">
            <button type="submit" className="secondary-button" disabled={busy}>Save</button>
            <button type="button" className="text-button" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </form>
      ) : <div className="contract-buttons"><button type="button" className="secondary-button" onClick={() => edit(blank)}>New job description</button></div>}
      {data && !data.length && <p className="muted-line">No job descriptions yet.</p>}
      {data?.length > 0 && (
        <div className="payroll-table-wrap">
          <table className="payroll-table leave-table">
            <thead><tr><th>Job</th><th className="num">Suggested full-time salary</th><th>File</th><th /></tr></thead>
            <tbody>
              {data.map((j) => (
                <tr key={j.id}>
                  <td>{j.title}<small>{[j.category, !j.active && 'Not in use'].filter(Boolean).join(' · ')}</small></td>
                  <td className="num">{j.salaryLow === null && j.salaryHigh === null ? '—' : [j.salaryLow, j.salaryHigh].filter((v) => v !== null).map(formatMoney).join(' – ')}{j.salaryNote && <small>{j.salaryNote}</small>}</td>
                  <td>{j.fileId && <button type="button" className="text-button" onClick={() => run(() => download(`/api/admin/records/files/${j.fileId}`, j.fileName))}>{j.fileName}</button>}</td>
                  <td className="num leave-actions">
                    <button type="button" className="text-button" onClick={() => edit(j)}>Edit</button>
                    <button type="button" className="text-button" onClick={() => edit({ ...j, id: undefined, fileId: null, title: `${j.title} (copy)` })}>Copy</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

export function AgreementTemplates() {
  const { data, error, setError, busy, run } = useRecords('/api/admin/records/templates')
  const [form, setForm] = useState(null)
  const f = { form, setForm }
  async function save(e) {
    e.preventDefault()
    if (await run(() => api(form.id ? 'PUT' : 'POST', `/api/admin/records/templates${form.id ? `/${form.id}` : ''}`, form))) setForm(null)
  }
  return (
    <>
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      <p className="muted-note">Changes apply to drafts and new offers. Agreements already offered or signed keep their wording.</p>
      {form ? (
        <form className="leave-editor" onSubmit={save}>
          <div className="holiday-form"><Field {...f} name="name" label="Name" type="text" maxLength={80} required grow />{form.id && <Check {...f} name="active" label="In use" />}</div>
          <TextArea {...f} name="body" label="Agreement" rows={26} maxLength={60000} required />
          <p className="muted-note"># Title, ## Section heading, 2.1 Numbered clause, a. Lettered item, &gt; Indented paragraph, **bold**. Mark anything unfinished as [[like this]]; a contract can’t be offered until every gap is filled.</p>
          <details className="leave-details">
            <summary>Fields filled in from the contract</summary>
            <dl className="leave-guide">{Object.entries(FIELDS).map(([key, label]) => <div key={key}><dt>{`{{${key}}}`}</dt><dd>{label}</dd></div>)}</dl>
          </details>
          <div className="contract-buttons">
            <button type="submit" className="secondary-button" disabled={busy}>Save</button>
            <button type="button" className="text-button" onClick={() => setForm(null)}>Cancel</button>
          </div>
        </form>
      ) : <div className="contract-buttons"><button type="button" className="secondary-button" onClick={() => setForm({ name: '', body: '', active: true })}>New agreement</button></div>}
      {data && !data.length && <p className="muted-line">No agreements yet.</p>}
      {data?.map((t) => {
        const gaps = t.body.match(/\[\[/g)?.length ?? 0
        return (
          <p key={t.id} className="contract-template">
            <strong>{t.name}</strong> {!t.active && <small>Not in use</small>} {gaps > 0 && <small className="leave-warning">{gaps} {gaps === 1 ? 'gap' : 'gaps'} to fill</small>}
            <button type="button" className="text-button" onClick={() => setForm(t)}>Edit</button>
            <button type="button" className="text-button" onClick={() => setForm({ name: `${t.name} (copy)`, body: t.body, active: true })}>Copy</button>
          </p>
        )
      })}
    </>
  )
}
