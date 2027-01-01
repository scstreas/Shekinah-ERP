import { useCallback, useState } from 'react'
import { LogIn, LogOut } from 'lucide-react'
import { updateUser } from '../lib/auth.js'
import { api } from '../lib/api.js'
import { formatElapsed, formatTime } from '../lib/format.js'
import Timecard from './Timecard.jsx'
import { ErrorBanner, currentWeek, useNow } from './ui.jsx'

/** Optional one-tap clock in/out. Fills the next In/Out row on today's timecard. */
function ClockBar({ openEntry, onChange, blocked }) {
  const now = useNow(Boolean(openEntry))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function toggle() {
    setBusy(true)
    setError('')
    try {
      await api('POST', openEntry ? '/api/clock/out' : '/api/clock/in', {})
      await onChange()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={`clock-bar ${openEntry ? 'is-active' : ''}`} aria-live="polite">
      <div className="clock-bar-status">
        <span className="clock-dot" aria-hidden="true" />
        <div>
          <span className="eyebrow">{openEntry ? `Clocked in since ${formatTime(openEntry.clockIn)}` : 'Clocked out'}</span>
          <p className="clock-bar-time">
            {openEntry ? formatElapsed(now - new Date(openEntry.clockIn).getTime()) : new Date(now).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
          </p>
        </div>
      </div>
      <p className="clock-bar-hint">
        {blocked ? 'Save your timecard changes first.' : 'Clock in and out here, or type your times into the timecard below.'}
      </p>
      <button type="button" className={`clock-button ${openEntry ? 'is-out' : ''}`} onClick={toggle} disabled={busy || blocked}>
        {openEntry ? <LogOut size={20} aria-hidden="true" /> : <LogIn size={20} aria-hidden="true" />}
        {busy ? 'Saving…' : openEntry ? 'Clock out' : 'Clock in'}
      </button>
      <ErrorBanner message={error} onDismiss={() => setError('')} />
    </section>
  )
}

export function NamePrompt({ onSaved }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(event) {
    event.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    await updateUser({ data: { full_name: name.trim() } }).catch(() => null)
    await onSaved()
  }
  return (
    <form className="name-prompt" onSubmit={save}>
      <label htmlFor="profile-name">Add your name so it shows on your timecard.</label>
      <div>
        <input id="profile-name" autoComplete="name" value={name} placeholder="First and last name" onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="secondary-button" disabled={busy || !name.trim()}>Save</button>
      </div>
    </form>
  )
}

export default function MyTime({ me, onProfileChange }) {
  const [weekStart, setWeekStart] = useState(currentWeek())
  const [openEntry, setOpenEntry] = useState(me.openEntry)
  const [reloadKey, setReloadKey] = useState(0)
  const [dirty, setDirty] = useState(false)

  const refreshClock = useCallback(async () => {
    const data = await api('GET', '/api/me')
    setOpenEntry(data.openEntry)
  }, [])

  async function afterClock() {
    await refreshClock()
    setReloadKey((k) => k + 1)
  }

  return (
    <div className="my-time">
      {!me.user.name && !me.employee?.fullName && <NamePrompt onSaved={onProfileChange} />}
      <ClockBar openEntry={openEntry} onChange={afterClock} blocked={dirty} />
      <Timecard
        weekStart={weekStart}
        onWeekChange={setWeekStart}
        reloadKey={reloadKey}
        onDirtyChange={setDirty}
        onChanged={refreshClock}
      />
    </div>
  )
}
