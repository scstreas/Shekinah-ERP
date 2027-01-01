import { useState } from 'react'
import { api, download } from '../lib/api.js'
import { formatFte, formatMoney, formatRange, formatShortDate } from '../lib/format.js'
import { Check, Field, useRecords } from './fields.jsx'
import { ErrorBanner } from './ui.jsx'

function SignForm({ contract, run, busy, opened }) {
  const [form, setForm] = useState({ name: '', read: false, consent: false })
  const f = { form, setForm }
  return (
    <form className="leave-editor" onSubmit={(e) => { e.preventDefault(); run(() => api('POST', `/api/contracts/${contract.id}/sign`, { ...form, sha256: contract.sha256 })) }}>
      <h3 className="editor-title">Sign your agreement</h3>
      <p className="muted-note">{opened ? 'Typing your name below has the same effect as signing on paper.' : 'Download and read the agreement first.'} You can sign on paper instead by asking the school office.</p>
      <div className="holiday-form"><Field {...f} name="name" label="Type your full name" type="text" minLength={3} maxLength={120} required grow autoComplete="name" /></div>
      <Check {...f} name="read" label="I have read this agreement and accept its terms." />
      <Check {...f} name="consent" label="I agree to sign electronically and to receive my copy here." />
      <div className="contract-buttons"><button type="submit" className="primary-button compact" disabled={busy || !opened || !form.read || !form.consent}>Sign agreement</button></div>
    </form>
  )
}

export default function MyContracts() {
  const { data, error, setError, busy, run } = useRecords('/api/contracts')
  const [opened, setOpened] = useState({})
  async function open(c) {
    if (await run(() => download(`/api/contracts/${c.id}/pdf`, `${c.yearName} Employment Agreement.pdf`))) setOpened((o) => ({ ...o, [c.id]: true }))
  }
  return (
    <section className="panel">
      <h2 className="panel-title">My contract</h2>
      <ErrorBanner message={error} onDismiss={() => setError('')} />
      {!data && !error && <p className="muted-line">Loading…</p>}
      {data?.length === 0 && <p className="muted-line">You don’t have a contract here yet. The school office will let you know when one is ready.</p>}
      {data?.map((c) => {
        const mine = c.signatures.find((s) => s.party === 'staff')
        const canSign = c.status === 'offered' && !mine
        return (
          <article key={c.id} className="my-contract">
            <h3>{c.position} · {c.yearName}</h3>
            <p className="muted-note">{formatRange(c.startDate, c.endDate)} · {formatFte(c.fte)} FTE · {c.payType === 'hourly' ? `${formatMoney(c.hourlyRate)} an hour${c.paycheck ? `, plus ${formatMoney(c.paycheck)} in each of ${c.payCount} paychecks` : ''}, before taxes` : `${formatMoney(c.total)} in ${c.payCount} paychecks of ${formatMoney(c.paycheck)} before taxes`}</p>
            <p>
              {c.status === 'signed' ? `Signed ${formatShortDate(c.signedOn)}` : c.status === 'ended' ? 'Ended'
                : mine ? `You signed ${new Date(mine.signedAt).toLocaleString()}. Waiting for the school to sign.`
                  : c.expired ? `The sign-by date, ${formatShortDate(c.signBy)}, has passed. Contact the school office.`
                    : c.signBy ? `Please sign by ${formatShortDate(c.signBy)}.` : 'Ready for you to read and sign.'}
            </p>
            {c.hasFile && <button type="button" className="secondary-button" disabled={busy} onClick={() => open(c)}>{c.status === 'signed' ? 'Download signed agreement' : 'Download and read the agreement'}</button>}
            {canSign && !c.expired && <SignForm contract={c} run={run} busy={busy} opened={opened[c.id]} />}
          </article>
        )
      })}
    </section>
  )
}
