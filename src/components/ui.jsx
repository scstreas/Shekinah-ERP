import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, CircleAlert, Info, X } from 'lucide-react'
import {
  WEEKDAY_NAMES, addDays, payrollForWeek, payrollOnOrAfter, shiftPayroll, weekDays, weekEnd, weekStartFor, weeksForPayroll,
} from '../lib/calendar.js'
import { payrollTotals, WEEKLY_OVERTIME_THRESHOLD } from '../lib/pay.js'
import {
  formatFte, formatHours, formatMoney, formatRange, formatSalary, formatSheetDate, formatShortDate, statusLabel, toDateInput,
} from '../lib/format.js'
import { formatClockMinutes, parsePair, toHhMm } from '../lib/clock.js'

export const today = () => toDateInput(Date.now())
export const currentWeek = () => weekStartFor(today())
export const currentPayroll = () => payrollOnOrAfter(today())

export const MIN_ROWS = 3 // In/Out pairs per day, as on the spreadsheet

export function WeekNav({ weekStart, onChange, disabled }) {
  const isCurrent = weekStart === currentWeek()
  return (
    <div className="period-nav">
      <button type="button" className="icon-button" onClick={() => onChange(addDays(weekStart, -7))} aria-label="Previous week" disabled={disabled}>
        <ChevronLeft size={19} aria-hidden="true" />
      </button>
      <div className="period-nav-label">
        <span className="eyebrow">{isCurrent ? 'This week' : 'Week'} · Sun–Sat</span>
        <strong>{formatRange(weekStart, weekEnd(weekStart))}</strong>
        <span className="period-payday">Paid on the {formatShortDate(payrollForWeek(weekStart))} payroll</span>
      </div>
      <button
        type="button" className="icon-button" onClick={() => onChange(addDays(weekStart, 7))} aria-label="Next week"
        disabled={disabled || weekStart >= currentWeek()}
      >
        <ChevronRight size={19} aria-hidden="true" />
      </button>
      {!isCurrent && (
        <button type="button" className="text-button period-today" onClick={() => onChange(currentWeek())} disabled={disabled}>This week</button>
      )}
    </div>
  )
}

export function StatusPill({ timecard, label }) {
  const status = timecard?.status ?? 'open'
  return <span className={`status-pill status-${status}`}>{label ?? statusLabel(timecard)}</span>
}

export function ErrorBanner({ message, onDismiss }) {
  if (!message) return null
  return (
    <div className="error-banner" role="alert">
      <CircleAlert size={17} aria-hidden="true" />
      <span>{message}</span>
      {onDismiss && (
        <button type="button" className="icon-button small" onClick={onDismiss} aria-label="Dismiss"><X size={16} aria-hidden="true" /></button>
      )}
    </div>
  )
}

/** Ticks every second while `active`, for live clocked-in timers. */
export function useNow(active, interval = 1000) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setNow(Date.now()), interval)
    return () => clearInterval(id)
  }, [active, interval])
  return now
}

// ---------------------------------------------------------------------------
// The weekly sheet: Sun–Sat columns, In/Out rows, a Totals row — like the Excel timecard.
// ---------------------------------------------------------------------------

const emptySlot = () => ({ id: null, in: '', out: '', open: false, breakMinutes: 0, clockIn: null })

const clockText = (instant) => {
  const d = new Date(instant)
  return formatClockMinutes(d.getHours() * 60 + d.getMinutes())
}

function buildGrid(weekStart, entries) {
  const grid = {}
  for (const day of weekDays(weekStart)) grid[day] = []
  for (const entry of entries) {
    if (!grid[entry.workDate]) continue
    grid[entry.workDate].push({
      id: entry.id,
      in: clockText(entry.clockIn),
      out: entry.clockOut ? clockText(entry.clockOut) : '',
      open: !entry.clockOut,
      breakMinutes: entry.breakMinutes ?? 0,
      clockIn: entry.clockIn,
    })
  }
  const rows = Math.max(MIN_ROWS, ...Object.values(grid).map((slots) => slots.length))
  for (const day of Object.keys(grid)) {
    while (grid[day].length < rows) grid[day].push(emptySlot())
  }
  return { rows, grid }
}

const isTime = (value) => typeof value === 'number' && !Number.isNaN(value)

/** Worked minutes for one In/Out pair. An Out earlier than the In counts as after midnight. */
function slotMinutes(slot, now) {
  if (slot.open) {
    return Math.max(0, Math.round((now - new Date(slot.clockIn).getTime()) / 60000) - slot.breakMinutes)
  }
  const { start, end } = parsePair(slot.in, slot.out)
  if (!isTime(start) || !isTime(end)) return 0
  let minutes = end - start
  if (minutes < 0) minutes += 24 * 60
  return Math.max(0, minutes - slot.breakMinutes)
}

const gridSignature = (grid) =>
  JSON.stringify(Object.values(grid).map((slots) => slots.filter((s) => s.in.trim() || s.out.trim() || s.open).map((s) => {
    const { start, end } = parsePair(s.in, s.out)
    return [s.id, isTime(start) ? start : s.in.trim(), isTime(end) ? end : s.out.trim()]
  })))

/** Turns the grid into the list the API expects, or throws a friendly error. */
function gridToEntries(grid) {
  const entries = []
  for (const [day, slots] of Object.entries(grid)) {
    for (const slot of slots) {
      if (slot.open) continue
      const { start, end } = parsePair(slot.in, slot.out)
      if (start === null && end === null) continue
      for (const [value, text] of [[start, slot.in], [end, slot.out]]) {
        if (Number.isNaN(value)) throw new Error(`${formatShortDate(day)}: “${text.trim()}” isn’t a time. Enter time as hh:mm AM or PM.`)
      }
      if (start === null || end === null) throw new Error(`${formatShortDate(day)}: every In needs an Out (and every Out needs an In).`)
      if (start === end) throw new Error(`${formatShortDate(day)}: an In and Out are the same time.`)
      const startDate = new Date(`${day}T${toHhMm(start)}`)
      let endDate = new Date(`${day}T${toHhMm(end)}`)
      if (endDate <= startDate) endDate = new Date(endDate.getTime() + 24 * 3600 * 1000)
      entries.push({ id: slot.id, workDate: day, clockIn: startDate.toISOString(), clockOut: endDate.toISOString() })
    }
  }
  return entries
}

const MOVE_KEYS = { Tab: (e) => !e.shiftKey, Enter: (e) => !e.shiftKey, ArrowDown: () => true, ArrowUp: () => false }

export function WeekSheet({ weekStart, entries, holidays = [], editable, onSave, onDirtyChange, onMinutesChange, busyLabel }) {
  const initial = useMemo(() => buildGrid(weekStart, entries), [weekStart, entries])
  const [grid, setGrid] = useState(initial.grid)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const tableRef = useRef(null)
  const hasOpen = Object.values(grid).some((slots) => slots.some((s) => s.open))
  const now = useNow(hasOpen, 15000)

  useEffect(() => { setGrid(initial.grid); setError('') }, [initial])

  const days = weekDays(weekStart)
  const rows = initial.rows
  const todayDate = today()
  const holidayByDay = new Map(holidays.map((h) => [h.day, h]))
  const dirty = gridSignature(grid) !== gridSignature(initial.grid)

  const dayMinutes = days.map((day) => grid[day].reduce((sum, slot) => sum + slotMinutes(slot, now), 0))
  const weekMinutes = dayMinutes.reduce((a, b) => a + b, 0)
  const weekHours = weekMinutes / 60
  const overtime = Math.max(0, weekHours - WEEKLY_OVERTIME_THRESHOLD)

  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  useEffect(() => { onMinutesChange?.(weekMinutes) }, [weekMinutes, onMinutesChange])

  function update(day, index, field, value) {
    setGrid((current) => ({
      ...current,
      [day]: current[day].map((slot, i) => (i === index ? { ...slot, [field]: value } : slot)),
    }))
  }

  /** After leaving a cell, show the times the way they were understood ("745a" → "7:45 AM"). */
  function normalize(day, index) {
    setGrid((current) => ({
      ...current,
      [day]: current[day].map((slot, i) => {
        if (i !== index || slot.open) return slot
        const { start, end } = parsePair(slot.in, slot.out)
        return {
          ...slot,
          in: isTime(start) ? formatClockMinutes(start) : slot.in,
          out: isTime(end) ? formatClockMinutes(end) : slot.out,
        }
      }),
    }))
  }

  // Tab / Enter / arrow keys move down the day's column (In 1, Out 1, In 2, Out 2 …), then on to the next day.
  function handleKeyDown(event) {
    const move = MOVE_KEYS[event.key]
    const input = event.target
    if (!move || input.tagName !== 'INPUT' || !input.dataset.order || event.altKey || event.ctrlKey || event.metaKey) return
    const inputs = [...tableRef.current.querySelectorAll('input[data-order]')].sort((a, b) => a.dataset.order - b.dataset.order)
    const next = inputs[inputs.indexOf(input) + (move(event) ? 1 : -1)]
    if (!next) {
      if (event.key !== 'Tab') event.preventDefault()
      return // Tab past the last cell leaves the grid as usual.
    }
    event.preventDefault()
    next.focus()
    next.select()
  }

  async function save() {
    setError('')
    let payload
    try { payload = gridToEntries(grid) } catch (err) { return setError(err.message) }
    setSaving(true)
    try { await onSave(payload) } catch (err) { setError(err.message) } finally { setSaving(false) }
  }

  return (
    <div className="sheet-wrap">
      <div className="sheet-scroll">
        <table className="sheet" ref={tableRef} onKeyDown={handleKeyDown}>
          <caption className="visually-hidden">Timecard for the week of {formatRange(weekStart, weekEnd(weekStart))}</caption>
          <thead>
            <tr>
              <td className="sheet-corner" />
              {days.map((day, i) => {
                const holiday = holidayByDay.get(day)
                return (
                  <th key={day} scope="col" className={`${holiday ? 'is-holiday' : ''} ${day === todayDate ? 'is-today' : ''}`}>
                    <span className="sheet-dow">{WEEKDAY_NAMES[i]}</span>
                    <span className="sheet-date">{formatSheetDate(day)}</span>
                    {holiday && <span className="sheet-holiday" title={holiday.name}>{holiday.name}</span>}
                  </th>
                )
              })}
            </tr>
          </thead>
          {Array.from({ length: rows }, (_, index) => (
            <tbody key={index} className="sheet-pair">
              {['in', 'out'].map((field) => (
                <tr key={field}>
                  <th scope="row">{field === 'in' ? 'In' : 'Out'}</th>
                  {days.map((day, d) => {
                    const slot = grid[day][index]
                    const future = day > todayDate
                    const label = `${WEEKDAY_NAMES[d]} ${formatShortDate(day)}, ${field === 'in' ? 'In' : 'Out'} ${index + 1}`
                    if (slot.open) {
                      return (
                        <td key={day} className="is-open">
                          {field === 'in' ? <span className="sheet-static">{slot.in}</span> : <span className="sheet-live">Clocked in</span>}
                        </td>
                      )
                    }
                    if (!editable || future) {
                      return <td key={day} className={future ? 'is-future' : ''}><span className="sheet-static">{slot[field]}</span></td>
                    }
                    const { start, end } = parsePair(slot.in, slot.out)
                    const invalid = Number.isNaN(field === 'in' ? start : end)
                    return (
                      <td key={day} className={invalid ? 'is-invalid' : ''}>
                        <input
                          type="text" inputMode="text" autoComplete="off" spellCheck={false} enterKeyHint="next" maxLength={12}
                          aria-label={label} aria-invalid={invalid || undefined} placeholder="hh:mm"
                          data-order={d * 100 + index * 2 + (field === 'out' ? 1 : 0)}
                          value={slot[field]}
                          onChange={(e) => update(day, index, field, e.target.value)}
                          onBlur={() => normalize(day, index)}
                          onFocus={(e) => e.target.select()}
                        />
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          ))}
          <tfoot>
            <tr>
              <th scope="row">Totals</th>
              {dayMinutes.map((minutes, i) => (
                <td key={days[i]}>{formatHours(minutes / 60)}</td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="sheet-footer">
        <dl className="sheet-totals">
          <div><dt>Week total</dt><dd>{weekHours.toFixed(2)}</dd></div>
          <div><dt>Regular</dt><dd>{(weekHours - overtime).toFixed(2)}</dd></div>
          <div className={overtime > 0 ? 'has-overtime' : ''}><dt>Overtime (over {WEEKLY_OVERTIME_THRESHOLD})</dt><dd>{overtime.toFixed(2)}</dd></div>
        </dl>
        {editable && (
          <div className="sheet-actions">
            {dirty && <span className="unsaved">Unsaved changes</span>}
            {dirty && (
              <button type="button" className="text-button" onClick={() => { setGrid(initial.grid); setError('') }} disabled={saving}>Undo changes</button>
            )}
            <button type="button" className="primary-button compact" onClick={save} disabled={!dirty || saving}>
              {saving ? 'Saving…' : busyLabel ?? 'Save timecard'}
            </button>
          </div>
        )}
      </div>
      <ErrorBanner message={error} onDismiss={() => setError('')} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Payroll summary — the right-hand side of the spreadsheet.
// ---------------------------------------------------------------------------

export function PayrollSummary({ payroll, employee, weekStart, liveMinutes, onSelectWeek, onSelectPayroll, compact }) {
  const previousPayroll = shiftPayroll(payroll.payDate, -1)
  const nextPayroll = shiftPayroll(payroll.payDate, 1)
  const hasNextPayroll = weeksForPayroll(nextPayroll)[0] <= currentWeek()
  const minutes = payroll.weeks.map((w) => (w.weekStart === weekStart && liveMinutes !== undefined ? liveMinutes : w.minutes))
  const t = payrollTotals(minutes, employee ?? {})

  return (
    <section className={`panel payroll-summary ${compact ? 'is-compact' : ''}`} aria-labelledby="payroll-summary-title">
      <div className="payroll-summary-heading">
        <CalendarDays size={18} aria-hidden="true" />
        <div>
          <h2 id="payroll-summary-title">Payroll {formatSheetDate(payroll.payDate)}</h2>
          <p>{formatRange(payroll.weeks[0].weekStart, payroll.weeks[payroll.weeks.length - 1].weekEnd)}</p>
        </div>
        {onSelectPayroll && (
          <div className="payroll-summary-nav">
            <button
              type="button" className="icon-button small" onClick={() => onSelectPayroll(previousPayroll)}
              aria-label={`Previous payroll (${formatShortDate(previousPayroll)})`} title="Previous payroll"
            >
              <ChevronLeft size={17} aria-hidden="true" />
            </button>
            <button
              type="button" className="icon-button small" onClick={() => onSelectPayroll(nextPayroll)} disabled={!hasNextPayroll}
              aria-label={`Next payroll (${formatShortDate(nextPayroll)})`} title="Next payroll"
            >
              <ChevronRight size={17} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <table className="ledger">
        <tbody>
          {payroll.weeks.map((w, i) => (
            <tr key={w.weekStart} className={w.weekStart === weekStart ? 'is-current' : ''}>
              <th scope="row">
                {onSelectWeek && w.weekStart !== weekStart ? (
                  <button type="button" className="ledger-link" onClick={() => onSelectWeek(w.weekStart)}>Week {i + 1}</button>
                ) : <>Week {i + 1}</>}
                <small>{formatShortDate(w.weekStart)} – {formatShortDate(w.weekEnd)}</small>
              </th>
              <td><StatusPill timecard={w.timecard} /></td>
              <td className="num">{t.weekHours[i].toFixed(2)}</td>
            </tr>
          ))}
          <tr className="ledger-total">
            <th scope="row" colSpan={2}>Total</th>
            <td className="num">{t.totalHours.toFixed(2)}</td>
          </tr>
        </tbody>
        <tbody>
          {payroll.weeks.map((w, i) => (
            <tr key={w.weekStart} className={t.overtimeByWeek[i] > 0 ? 'has-overtime' : ''}>
              <th scope="row" colSpan={2}>OT wk{i + 1}</th>
              <td className="num">{formatHours(t.overtimeByWeek[i])}</td>
            </tr>
          ))}
        </tbody>
        <tbody>
          <tr>
            <th scope="row" colSpan={2}>Total regular hours worked</th>
            <td className="num">{t.regularHours.toFixed(2)}</td>
          </tr>
          <tr className={t.overtimeHours > 0 ? 'has-overtime' : ''}>
            <th scope="row" colSpan={2}>Overtime hours @ 1.5</th>
            <td className="num">{t.overtimeHours.toFixed(2)}</td>
          </tr>
        </tbody>
        {t.hasSalary && (
          <tbody>
            <tr><th scope="row" colSpan={2}>{t.isHourly ? 'Fixed yearly pay' : 'Annual salary'} <small>FTE {formatFte(t.fte)}</small></th><td className="num">{formatSalary(t.annualSalary)}</td></tr>
            <tr><th scope="row" colSpan={2}>Hourly rate</th><td className="num">{formatMoney(t.hourlyRate)}</td></tr>
            <tr><th scope="row" colSpan={2}>Regular pay</th><td className="num">{formatMoney(t.regularPay)}</td></tr>
            <tr><th scope="row" colSpan={2}>Overtime pay</th><td className="num">{formatMoney(t.overtimePay)}</td></tr>
            <tr className="ledger-gross"><th scope="row" colSpan={2}>Total gross</th><td className="num">{formatMoney(t.grossPay)}</td></tr>
          </tbody>
        )}
      </table>
      {!t.hasSalary && <p className="muted-note">Pay amounts appear here once the school office enters your pay.</p>}
    </section>
  )
}

export function Instructions() {
  return (
    <aside className="instructions">
      <Info size={18} aria-hidden="true" />
      <div>
        <p>Please enter the <strong>physical hours you worked</strong>. You will be paid your agreed-upon salary, or your hourly rate for the hours you work, plus any overtime.</p>
        <p>Overtime is hours physically worked over the regular 40 hours in a week (Sunday–Saturday). Overtime is paid at 1.5× your calculated hourly rate: annual salary ÷ (2080 × FTE), or your set rate if you’re paid by the hour.</p>
        <p>Enter time as hh:mm AM or PM. Shortcuts like <strong>7:45a</strong>, <strong>345p</strong> or <strong>15:45</strong> work too. Tab or Enter moves down to the next In/Out.</p>
        <p>Use the extra In/Out rows if you leave and come back during the day.</p>
      </div>
    </aside>
  )
}
