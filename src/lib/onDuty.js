import { CENTERS, centerHours, isWorked } from './scheduleGenerator.js'
import { zonedToUtc, localDateStr } from './worldClock.js'

// Turns saved work schedules into real-time shift instances so the Dashboard can show
// who is on duty now, who was before, and who is next. Each center's `hours` are local
// to its own `tz`, so every shift is converted to an absolute instant via Intl — no
// timezone library, and correct across DST changes in Warsaw (whose shift also starts an hour
// earlier in winter time — see centerHours()).

function shiftDate(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10)
}

function parseHours(hours) {
  const m = /(\d{1,2}):(\d{2})\D+(\d{1,2}):(\d{2})/.exec(hours || '')
  return m ? m.slice(1).map(Number) : null
}

/**
 * @returns {{ current: Shift[], previous: Shift|null, next: Shift|null, hasSchedule: boolean }}
 * Shift = { center, date, hours, start, end, people: [{ personId, personName }] }
 * `current` is an array because shifts can briefly overlap (or be empty during a coverage gap).
 */
export function getShiftTimeline(schedules, now = new Date()) {
  const byKey = {}
  for (const s of schedules || []) {
    for (const a of s.assignments || []) {
      if (!isWorked(a)) continue // removed, or a no-show: not on duty
      ;(byKey[`${a.date}|${a.center}`] ||= []).push({ personId: a.personId, personName: a.personName })
    }
  }

  const shifts = []
  for (const center of CENTERS) {
    if (!center.tz || !parseHours(center.hours)) continue
    const today = localDateStr(center.tz, now)
    for (const delta of [-1, 0, 1]) {
      const date = shiftDate(today, delta)
      const { start, end } = shiftWindow(center, date)
      shifts.push({ center, date, hours: centerHours(center, date), start, end, people: byKey[`${date}|${center.id}`] || [] })
    }
  }

  const t = now.getTime()
  const current = shifts.filter((s) => s.start <= t && t < s.end).sort((a, b) => a.start - b.start)
  const previous = shifts.filter((s) => s.end <= t).sort((a, b) => b.end - a.end)[0] || null
  const next = shifts.filter((s) => s.start > t).sort((a, b) => a.start - b.start)[0] || null
  return { current, previous, next, hasSchedule: Object.keys(byKey).length > 0 }
}

/**
 * Absolute { start, end } (epoch ms) of `center`'s shift on its own local calendar day `date`
 * ('YYYY-MM-DD'), or null if the center has no parsable hours/tz. Shared with the SharePoint
 * On-duty calendar sync (onDutyCalendar.js).
 */
export function shiftWindow(center, date) {
  const hrs = parseHours(centerHours(center, date))
  if (!hrs || !center.tz) return null
  const [sh, sm, eh, em] = hrs
  const [y, m, d] = date.split('-').map(Number)
  const start = zonedToUtc(y, m, d, sh, sm, center.tz)
  let end = zonedToUtc(y, m, d, eh, em, center.tz)
  if (end <= start) end += 86400000
  return { start, end }
}

export function fmtDuration(ms) {
  const mins = Math.max(0, Math.round(ms / 60000))
  const h = Math.floor(mins / 60), m = mins % 60
  return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${m}m`
}
