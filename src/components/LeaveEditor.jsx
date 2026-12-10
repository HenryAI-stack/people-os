import React, { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { directReportsStore, schedulesStore } from '../lib/dataStore'
import { CENTERS, getCenter, SCHEDULE_TEAM } from '../lib/scheduleGenerator.js'
import { getHoliday, isWeekend } from '../lib/holidays.js'
import { DraggableModal } from './DraggableModal.jsx'
import { LEAVE_TYPES, leaveType, leaveList, leaveOn, addLeave, removeLeave, datesBetween, nextDate } from '../lib/leave.js'
import { addedLeaveDays, dutyConflicts, clearDutyDays, monthsWithoutSchedule } from '../lib/leaveCoverage.js'

// Dates are plain 'YYYY-MM-DD' strings; formatting reads them as UTC so the day never shifts.
const fmt = (d, withYear) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB',
  { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' })
export function fmtLeaveRange(l) {
  if (l.from === l.to) return fmt(l.from, true)
  return `${fmt(l.from, l.from.slice(0, 4) !== l.to.slice(0, 4))} – ${fmt(l.to, true)}`
}
const fmtDayShort = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB',
  { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const firstName = (name) => (name || '').split(' ')[0] || name
function todayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const isSpecial = (d, center) => isWeekend(d) || (center && !!getHoliday(d, center.country))
/** Leave weekdays in a range — the days that count as worked on the work schedule. */
export function leaveWorkdays(l, center) {
  return datesBetween(l.from, l.to).filter((d) => !isSpecial(d, center)).length
}

/** "23–24 Dec, 29 Dec" from sorted dates (consecutive dates joined). */
function compactDates(dates) {
  const groups = []
  for (const d of dates) {
    const last = groups[groups.length - 1]
    if (last && nextDate(last.to) === d) last.to = d
    else groups.push({ from: d, to: d })
  }
  const shown = groups.slice(0, 4).map((g) => g.from === g.to ? fmt(g.from) : `${fmt(g.from)}–${fmt(g.to)}`)
  return shown.join(', ') + (groups.length > 4 ? ` +${groups.length - 4} more` : '')
}

/** "Warsaw: 23–24 Dec · Bangalore: 29 Dec" from dutyConflicts() rows. */
function byCenterText(conflicts) {
  const map = new Map()
  for (const c of conflicts) (map.get(c.center) || map.set(c.center, []).get(c.center)).push(c.date)
  return [...map].map(([center, dates]) => `${center}: ${compactDates([...new Set(dates)].sort())}`).join(' · ')
}

/**
 * Error for vacation on days the person is on duty with nobody else (dutyConflicts' `blocked`).
 * Shared by the vacation modal and the Work Schedule's ShiftModal.
 */
export function blockedMessage(person, blocked) {
  const one = new Set(blocked.map((c) => c.date)).size === 1
  return `Vacation cannot be granted: ${person.name} is on duty and nobody else is covering (${byCenterText(blocked)}). `
    + `Assign someone else to ${one ? 'that day' : 'those days'} in the Work Schedule first.`
}

/**
 * Vacation & sick days editor (inside LeaveModal). Edits `value` (the person's `leave` array)
 * through onChange; nothing is saved until the modal's Save. While picking dates it warns when
 * the person's support center would drop below the work schedule's minimum staffing (2 on
 * weekdays, 1 on weekends/holidays), counting active 24/7 colleagues not already on leave. It also
 * checks the picked range against the saved work schedules: days the person is on duty, who else
 * covers them, and — for vacation — refuses days nobody else covers ("+ Add" disabled).
 */
export function LeaveEditor({ person, value, onChange }) {
  const [type, setType] = useState('vacation')
  const [from, setFrom] = useState('')
  const [to,   setTo]   = useState('')
  const [note, setNote] = useState('')
  const [showOld, setShowOld] = useState(false)
  const [everyone,  setEveryone]  = useState(null)  // all direct reports (colleagues' leave)
  const [schedules, setSchedules] = useState(null)  // saved work schedules (who's on duty)

  const center = CENTERS.find((c) => c.id === getCenter(person))
  const entries = leaveList({ leave: value })
  const today = todayStr()
  const cutoff = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}` // older than a year → collapsed
  const old = entries.filter((l) => l.to < cutoff)
  const shown = showOld ? entries : entries.filter((l) => l.to >= cutoff)

  useEffect(() => {
    let alive = true
    Promise.all([directReportsStore.list(), schedulesStore.list()])
      .then(([all, sch]) => { if (alive) { setEveryone(all); setSchedules(sch) } })
      .catch(() => { if (alive) { setEveryone([]); setSchedules([]) } })
    return () => { alive = false }
  }, [person.id])

  const colleagues = useMemo(() => (!center || !everyone) ? null : everyone.filter((p) => p.id !== person.id
    && getCenter(p) === center.id && (p.status || 'active') === 'active' && p.team === SCHEDULE_TEAM),
  [everyone, center?.id, person.id])

  const rangeTo = to && to >= from ? to : from
  const valid = !!from && (!to || to >= from)

  // The picked range vs the saved work schedules: days they're on duty (not already on leave) and
  // who else covers. Vacation on a day nobody else covers can't be added (leaveCoverage.js).
  const duty = useMemo(() => {
    if (!valid || !schedules || !everyone) return []
    const days = addedLeaveDays([...leaveList(person), ...value], [{ from, to: rangeTo, type }])
    return dutyConflicts(person, days, schedules, everyone)
  }, [valid, from, rangeTo, type, value, person, schedules, everyone])
  const blocked   = duty.filter((c) => c.blocked)
  const covered   = duty.filter((c) => c.cover.length)
  const uncovered = duty.filter((c) => !c.cover.length && !c.blocked)

  // Days in the picked range where the center would be short-staffed with this person away.
  const shortDays = useMemo(() => {
    if (!valid || !center || !colleagues) return []
    return datesBetween(from, rangeTo).filter((d) => {
      const others = colleagues.filter((p) => !leaveOn(p, d)).length
      return others < (isSpecial(d, center) ? 1 : 2)
    })
  }, [valid, from, rangeTo, center, colleagues])

  function add() {
    if (!valid || blocked.length) return
    onChange(addLeave({ leave: value }, { from, to: rangeTo, type, note }))
    setFrom(''); setTo(''); setNote('')
  }

  return (
    <div className="field leave-editor">
      {shown.length === 0 && !old.length && (
        <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginBottom: 8 }}>None recorded.</div>
      )}
      {shown.map((l) => {
        const t = leaveType(l.type)
        const n = leaveWorkdays(l, center)
        return (
          <div key={l.id} className={`leave-row ${l.to < today ? 'is-past' : ''}`}>
            <span title={t.label}>{t.icon}</span>
            <span className="leave-range">{fmtLeaveRange(l)}</span>
            <span className="leave-meta">{n} workday{n === 1 ? '' : 's'}{l.note ? ` · ${l.note}` : ''}</span>
            <button type="button" className="ws-clear-btn" title="Remove" onClick={() => onChange(removeLeave({ leave: value }, l.id))}>✕</button>
          </div>
        )
      })}
      {old.length > 0 && (
        <button type="button" className="btn ghost" style={{ fontSize: 12, padding: '3px 8px', marginBottom: 6 }}
          onClick={() => setShowOld((v) => !v)}>
          {showOld ? 'Hide older entries' : `Show ${old.length} older ${old.length === 1 ? 'entry' : 'entries'}`}
        </button>
      )}

      <div className="leave-add">
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type">
          {Object.entries(LEAVE_TYPES).map(([k, t]) => <option key={k} value={k}>{t.icon} {t.label}</option>)}
        </select>
        <input type="date" value={from} aria-label="From"
          onChange={(e) => { setFrom(e.target.value); if (!to || to < e.target.value) setTo(e.target.value) }} />
        <span style={{ color: 'var(--text-faint)', fontSize: 12 }}>to</span>
        <input type="date" value={to} min={from || undefined} aria-label="To" onChange={(e) => setTo(e.target.value)} />
        <input value={note} placeholder="Note (optional)" aria-label="Note" onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
        <button type="button" className="btn" disabled={!valid || blocked.length > 0} onClick={add}>+ Add</button>
      </div>
      {blocked.length > 0 && (
        <div className="leave-check is-blocked">⛔ <strong>{blockedMessage(person, blocked)}</strong></div>
      )}
      {!blocked.length && covered.length > 0 && (
        <div className="leave-check is-ok">
          📅 On duty on {covered.slice(0, 6).map((c) => `${fmtDayShort(c.date)} (covered by ${c.cover.map((x) => x.personName).join(', ')})`).join(', ')}
          {covered.length > 6 ? ` +${covered.length - 6} more` : ''}. {firstName(person.name)} will be taken off {covered.length === 1 ? 'that day' : 'those days'} when you save.
        </div>
      )}
      {!blocked.length && uncovered.length > 0 && (
        <div className="leave-check is-warn">
          ⚠ On duty with nobody else on {byCenterText(uncovered)}. {firstName(person.name)} will still be taken off;
          assign someone else in the Work Schedule.
        </div>
      )}
      {!blocked.length && valid && center && shortDays.length > 0 && (
        <div style={{ fontSize: 12, color: 'var(--warn)', marginTop: 6 }}>
          ⚠ {center.id} would be short-staffed on {compactDates(shortDays)}: other 24/7 colleagues there are
          away too (weekdays need 2, weekends/holidays 1). You can still add it.
        </div>
      )}
      <span style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>
        {center
          ? 'The work schedule keeps these days free; weekdays count as worked days. Days they\'re already on duty are taken off the saved schedule (vacation needs someone else on duty).'
          : 'Set a Bangalore, Warsaw or Mexico City location for these to affect the work schedule.'}
        {' '}Saved when you click Save.
      </span>
    </div>
  )
}

/**
 * "🌴 Vacation" button's modal (person page under "Edit profile"): the person's vacation / sick /
 * other leave, saved straight to their direct-report record on Save. Save checks the new days
 * against the saved work schedules (leaveCoverage.js): vacation on a day they're on duty with
 * nobody else is refused; otherwise they're taken off those days and LeaveSavedModal confirms it.
 * onSaved(savedPerson) lets the page refresh.
 */
export function LeaveModal({ person, onClose, onSaved }) {
  const [leave,  setLeave]  = useState(() => leaveList(person))
  const [saving, setSaving] = useState(false)
  const [error,  setError]  = useState('')
  const [done,   setDone]   = useState(null)  // after Save: what LeaveSavedModal shows
  const dirty = JSON.stringify(leave) !== JSON.stringify(leaveList(person))

  async function save() {
    setSaving(true); setError('')
    try {
      // Fresh copies: a profile edit made elsewhere isn't lost, and the check sees the latest schedule.
      const [people, schedules] = await Promise.all([
        directReportsStore.list({ fresh: true }), schedulesStore.list({ fresh: true })])
      const fresh = people.find((p) => p.id === person.id) || person
      const added = addedLeaveDays(leaveList(fresh), leave)
      const conflicts = dutyConflicts(fresh, added, schedules, people)
      const blocked = conflicts.filter((c) => c.blocked)
      if (blocked.length) { setError(blockedMessage(fresh, blocked)); setSaving(false); return }

      const saved = await directReportsStore.upsert({ ...fresh, leave })
      // Take them off their duty days. schedules.json is one file, so one month after the other.
      const failedMonths = []
      for (const s of clearDutyDays(schedules, fresh.id, conflicts)) {
        try { await schedulesStore.upsert(s) } catch { failedMonths.push(s.month) }
      }
      onSaved?.(saved)
      if (!added.length) { onClose(); return }  // only removals: nothing to confirm
      setDone({ person: saved, added, conflicts, failedMonths, missingMonths: monthsWithoutSchedule(added, schedules) })
    } catch (e) { setError(e.message || 'Save failed.'); setSaving(false) }
  }
  function close() {
    if (dirty && !confirm('Discard the changes to vacation & sick days?')) return
    onClose()
  }

  if (done) return <LeaveSavedModal {...done} onClose={onClose} />

  return (
    <DraggableModal title={`🌴 Vacation & sick days · ${person.name}`} onClose={close} maxWidth={560}>
      {error && <div style={{ color: 'var(--bad)', fontSize: 13, marginBottom: 12 }}>⚠️ {error}</div>}
      <LeaveEditor person={person} value={leave} onChange={setLeave} />
      <div className="modal-actions">
        <button type="button" className="btn ghost" onClick={close} disabled={saving}>Cancel</button>
        <button type="button" className="btn primary" onClick={save} disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </DraggableModal>
  )
}

/** Consecutive days of one type → [{ from, to, type }]. */
function dayRanges(days) {
  const out = []
  for (const { date, type } of days) {
    const last = out[out.length - 1]
    if (last && last.type === type && nextDate(last.to) === date) last.to = date
    else out.push({ from: date, to: date, type })
  }
  return out
}

/**
 * Confirmation after leave was saved: the new days, the duty days the person was taken off (and who
 * covers them), plus a reminder to upload the changed schedule to SharePoint.
 * added = [{ date, type }], conflicts = dutyConflicts() rows (all cleared unless their month is in
 * failedMonths). onUpload (Work Schedule page) offers the upload right here; without it (person
 * page) one "Open Work Schedule" button per changed month, which opens it with the reminder.
 */
export function LeaveSavedModal({ person, added, conflicts = [], failedMonths = [], missingMonths = [], onClose, onUpload }) {
  const navigate = useNavigate()
  const center = CENTERS.find((c) => c.id === getCenter(person))
  const types = [...new Set(added.map((d) => d.type))]
  const what = types.length === 1 ? leaveType(types[0]).label : 'Leave'
  const removed    = conflicts.filter((c) => !failedMonths.includes(c.month))
  const notRemoved = conflicts.filter((c) => failedMonths.includes(c.month))
  const changedMonths = [...new Set(removed.map((c) => c.month))].sort()
  const name = firstName(person.name)

  function openSchedule(month) {
    onClose()
    navigate('/work-schedule', { state: { month, uploadReminder: `${what.toLowerCase()} for ${person.name}` } })
  }

  return (
    <DraggableModal title={`✅ ${what} saved · ${person.name}`} onClose={onClose} maxWidth={540}>
      <div className="leave-saved-section">
        <h4>Added</h4>
        {dayRanges(added).map((r) => {
          const n = leaveWorkdays(r, center)
          return (
            <div key={r.from} className="leave-row">
              <span title={leaveType(r.type).label}>{leaveType(r.type).icon}</span>
              <span className="leave-range">{fmtLeaveRange(r)}</span>
              <span className="leave-meta">{n} workday{n === 1 ? '' : 's'}</span>
            </div>
          )
        })}
      </div>

      <div className="leave-saved-section">
        <h4>📅 Work schedule</h4>
        {removed.length > 0 ? (
          <>
            <p>{name} was taken off {removed.length === 1 ? 'this duty day' : `these ${removed.length} duty days`}:</p>
            {removed.map((c) => (
              <div key={`${c.date}|${c.center}`} className="leave-row">
                <span className="leave-range">{fmtDayShort(c.date)}</span>
                <span className="leave-meta">{c.center}</span>
                <span className={`leave-cover ${c.cover.length ? '' : 'is-none'}`}>
                  {c.cover.length ? `✓ ${c.cover.map((x) => x.personName).join(', ')}` : '⚠ nobody else on duty — assign someone'}
                </span>
              </div>
            ))}
          </>
        ) : !notRemoved.length && (
          <p>{name} isn't on duty on any of these days, so the schedule didn't need a change.</p>
        )}
        {notRemoved.length > 0 && (
          <div className="leave-check is-blocked">
            ⚠ Couldn't update the schedule for {notRemoved.map((c) => monthName(c.month)).filter((v, i, a) => a.indexOf(v) === i).join(', ')}.
            The {what.toLowerCase()} is saved; take {name} off {byCenterText(notRemoved)} in the Work Schedule.
          </div>
        )}
        {missingMonths.length > 0 && (
          <p style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 6 }}>
            No schedule yet for {missingMonths.map(monthName).join(', ')}: the generator keeps these days free.
          </p>
        )}
      </div>

      {changedMonths.length > 0 && (
        <div className="leave-sp-reminder">
          ☁️ <strong>Reminder:</strong> upload the new schedule to our SharePoint site so the team sees the change
          (☁️ Upload to SharePoint on the Work Schedule{changedMonths.length > 1 ? `, for ${changedMonths.map(monthName).join(' and ')}` : ''}).
        </div>
      )}

      <div className="modal-actions">
        {changedMonths.length > 0 && (onUpload
          ? <button type="button" className="btn" onClick={() => { onClose(); onUpload() }}>☁️ Upload to SharePoint now</button>
          : changedMonths.map((m) => (
            <button key={m} type="button" className="btn" onClick={() => openSchedule(m)}>🗓️ Open Work Schedule · {monthName(m)}</button>
          )))}
        <button type="button" className="btn primary" onClick={onClose}>Done</button>
      </div>
    </DraggableModal>
  )
}
