import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'

/** A labelled input bound to one key of a form object. */
export function Field({ label, form, setForm, name, grow, ...input }) {
  return (
    <label className={`stack-field ${grow ? 'grow' : ''}`}>
      <span>{label}</span>
      <input {...input} value={form[name] ?? ''} onChange={(e) => setForm({ ...form, [name]: e.target.value })} />
    </label>
  )
}

export function Select({ label, form, setForm, name, grow, children, ...rest }) {
  return (
    <label className={`stack-field ${grow ? 'grow' : ''}`}>
      <span>{label}</span>
      <select {...rest} value={form[name] ?? ''} onChange={(e) => setForm({ ...form, [name]: e.target.value })}>{children}</select>
    </label>
  )
}

export function Check({ label, form, setForm, name }) {
  return <label className="check-field"><input type="checkbox" checked={Boolean(form[name])} onChange={(e) => setForm({ ...form, [name]: e.target.checked })} /><span>{label}</span></label>
}

export function TextArea({ label, form, setForm, name, rows = 10, ...rest }) {
  return (
    <label className="stack-field text-area">
      <span>{label}</span>
      <textarea {...rest} rows={rows} value={form[name] ?? ''} onChange={(e) => setForm({ ...form, [name]: e.target.value })} />
    </label>
  )
}

export function FileField({ label, accept, onChange }) {
  return <label className="stack-field file-field"><span>{label}</span><input type="file" accept={accept} onChange={(e) => onChange(e.target.files[0] ?? null)} /></label>
}

/** Loads a path, and runs actions that reload it afterwards. */
export function useRecords(path) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => {
    try { setData(await api('GET', path)) } catch (err) { setError(err.message) }
  }, [path])
  useEffect(() => { load() }, [load])
  async function run(action) {
    setBusy(true); setError('')
    try { const result = await action(); await load(); return result ?? true } catch (err) { setError(err.message); return false } finally { setBusy(false) }
  }
  return { data, error, setError, busy, run }
}
