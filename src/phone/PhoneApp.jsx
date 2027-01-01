import { useCallback, useEffect, useState } from 'react'
import { BadgeCheck, CalendarDays, Clock3, EllipsisVertical, LogOut, Monitor, Wallet, X } from 'lucide-react'
import { api } from '../lib/api.js'
import { displayName } from '../lib/format.js'
import { NamePrompt } from '../components/MyTime.jsx'
import { PayrollSummary, currentWeek } from '../components/ui.jsx'
import { weeksForPayroll } from '../lib/calendar.js'
import { useWeek } from './useWeek.js'
import TodayView from './TodayView.jsx'
import WeekView from './WeekView.jsx'
import './phone.css'

const TABS = [
  { id: 'today', label: 'Today', icon: Clock3 },
  { id: 'week', label: 'My week', icon: CalendarDays },
  { id: 'pay', label: 'Pay', icon: Wallet },
]

function AccountSheet({ me, onClose, onLogout, onFullSite }) {
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="phone-sheet-backdrop" onClick={onClose}>
      <div className="phone-sheet" role="dialog" aria-modal="true" aria-label="Account" onClick={(e) => e.stopPropagation()}>
        <div className="phone-sheet-head">
          <div>
            <strong>{displayName(me.employee ?? me.user)}</strong>
            <span>{me.user.email}</span>
          </div>
          <button type="button" className="icon-button small" onClick={onClose} aria-label="Close"><X size={18} aria-hidden="true" /></button>
        </div>
        <button type="button" className="phone-sheet-item" onClick={onFullSite}>
          <Monitor size={19} aria-hidden="true" />
          <span>Open the full timecard<small>The spreadsheet-style view{me.user.isAdmin ? ', plus payroll and employees' : ''}</small></span>
        </button>
        <button type="button" className="phone-sheet-item is-danger" onClick={onLogout}>
          <LogOut size={19} aria-hidden="true" />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  )
}

function ExemptScreen({ onFullSite }) {
  return (
    <div className="phone-card phone-empty">
      <BadgeCheck size={30} aria-hidden="true" />
      <h2>No timecard needed</h2>
      <p>Your position is exempt, so you don’t need to enter weekly timecards. If this doesn’t look right, please contact the school office.</p>
      <button type="button" className="secondary-button" onClick={onFullSite}><Monitor size={17} aria-hidden="true" /> Open the full portal</button>
    </div>
  )
}

export default function PhoneApp({ me, onLogout, onProfileChange, onFullSite }) {
  const keepsTime = me.employee?.nonExempt !== false
  const [tab, setTab] = useState('today')
  const [menuOpen, setMenuOpen] = useState(false)
  const [weekStart, setWeekStart] = useState(currentWeek())
  const [reloadKey, setReloadKey] = useState(0)
  const [openEntry, setOpenEntry] = useState(me.openEntry)
  const [dirty, setDirty] = useState(false)
  const [liveMinutes, setLiveMinutes] = useState(undefined)

  const thisWeek = currentWeek()
  const selected = useWeek(keepsTime ? weekStart : null, reloadKey)
  const other = useWeek(keepsTime && weekStart !== thisWeek ? thisWeek : null, reloadKey)
  const current = weekStart === thisWeek ? selected : other

  const refreshAll = useCallback(async () => {
    const data = await api('GET', '/api/me').catch(() => null)
    if (data) setOpenEntry(data.openEntry)
    setReloadKey((k) => k + 1)
  }, [])

  // Coming back to the app (e.g. after locking the phone): pick up changes, unless there are unsaved edits.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible' && !dirty) refreshAll() }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [dirty, refreshAll])

  useEffect(() => {
    if (!dirty) return
    const warn = (event) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const confirmLeave = () => !dirty || window.confirm('You have unsaved changes on this week. Leave without saving?')

  function changeWeek(next) {
    if (next === weekStart) return
    if (!confirmLeave()) return
    setDirty(false)
    setLiveMinutes(undefined)
    setWeekStart(next)
  }

  function showTab(next) {
    setTab(next)
    window.scrollTo(0, 0)
  }

  function leaveApp(fn) {
    if (!confirmLeave()) return
    setMenuOpen(false)
    fn()
  }

  const firstName = (me.user.name || me.employee?.fullName || '').split(' ')[0]

  return (
    <div className="phone-app">
      <header className="phone-top">
        <img className="phone-crest" src="/icon-192.png" width="36" height="36" alt="" />
        <div className="phone-top-title">
          <span>Shekinah Timecards</span>
          <strong>{firstName ? `Hi, ${firstName}` : 'Hello'}</strong>
        </div>
        <button type="button" className="phone-top-menu" onClick={() => setMenuOpen(true)} aria-label="Account and settings">
          <EllipsisVertical size={20} aria-hidden="true" />
        </button>
      </header>

      <main className="phone-main">
        {!me.user.name && !me.employee?.fullName && <div className="phone-name"><NamePrompt onSaved={onProfileChange} /></div>}
        {!keepsTime ? (
          <ExemptScreen onFullSite={() => leaveApp(onFullSite)} />
        ) : (
          <>
            <div hidden={tab !== 'today'}>
              <TodayView
                data={current.data}
                error={current.error}
                openEntry={openEntry}
                blocked={dirty}
                onChanged={refreshAll}
                onEditWeek={() => { changeWeek(thisWeek); showTab('week') }}
              />
            </div>
            <div hidden={tab !== 'week'}>
              <WeekView
                weekStart={weekStart}
                data={selected.data}
                error={selected.error}
                onWeekChange={changeWeek}
                onDirtyChange={setDirty}
                onMinutesChange={setLiveMinutes}
                onChanged={refreshAll}
              />
            </div>
            <div hidden={tab !== 'pay'}>
              {selected.data ? (
                <>
                  <PayrollSummary
                    payroll={selected.data.payroll}
                    employee={selected.data.employee}
                    weekStart={weekStart}
                    liveMinutes={liveMinutes}
                    onSelectWeek={(start) => { changeWeek(start); showTab('week') }}
                    onSelectPayroll={(payDate) => changeWeek(weeksForPayroll(payDate)[0])}
                  />
                  <p className="phone-footnote">
                    Overtime is time physically worked over 40 hours in a Sunday–Saturday week, paid at 1.5× your hourly rate
                    (annual salary ÷ (2080 × FTE), or your set rate if you’re paid by the hour). Tap a week to see or change its times.
                  </p>
                </>
              ) : (
                <p className="phone-muted">{selected.error || 'Loading pay summary…'}</p>
              )}
            </div>
          </>
        )}
      </main>

      {keepsTime && (
        <nav className="phone-tabs" aria-label="Sections">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" className={tab === id ? 'is-active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => showTab(id)}>
              <Icon size={22} aria-hidden="true" />
              <span>{label}</span>
              {id === 'today' && openEntry && <i className="phone-tab-dot" aria-label="Clocked in" />}
              {id === 'week' && dirty && <i className="phone-tab-dot is-unsaved" aria-label="Unsaved changes" />}
            </button>
          ))}
        </nav>
      )}

      {menuOpen && (
        <AccountSheet
          me={me}
          onClose={() => setMenuOpen(false)}
          onLogout={() => leaveApp(onLogout)}
          onFullSite={() => leaveApp(onFullSite)}
        />
      )}
    </div>
  )
}
