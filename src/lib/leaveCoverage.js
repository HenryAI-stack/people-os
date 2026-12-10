// Leave vs the saved work schedule. When leave is added for someone who is on duty on one of those
// days, at least one other person has to be on duty there too (same center, same day): otherwise
// vacation can't be granted. If it can, the person is taken off those days (`cleared`, the same as
// "Remove from this day"). Pure (no import.meta.env, no browser globals), like leave.js.
// Used by the "🌴 Vacation" modal (LeaveEditor.jsx) and the Work Schedule's ShiftModal.
import { isWorked } from './scheduleGenerator.js'
import { leaveList, leaveOn, datesBetween } from './leave.js'

/**
 * Leave types that need someone else on duty to be granted. Sick (and other) leave can't be
 * refused: those days are still taken off the schedule, an uncovered day is only flagged.
 */
export const NEEDS_COVER = new Set(['vacation'])

/** Every date a leave array covers. */
function leaveDates(leave) {
  return new Set(leaveList({ leave }).flatMap((l) => datesBetween(l.from, l.to)))
}

/** Days in leave array `after` that `before` doesn't have → [{ date, type }], sorted by date. */
export function addedLeaveDays(before, after) {
  const had = leaveDates(before)
  const out = new Map()
  for (const l of leaveList({ leave: after })) {
    for (const d of datesBetween(l.from, l.to)) if (!had.has(d) && !out.has(d)) out.set(d, l.type)
  }
  return [...out].sort(([a], [b]) => a.localeCompare(b)).map(([date, type]) => ({ date, type }))
}

/**
 * Shifts `person` has in `schedules` on `days` ([{ date, type }]), and who else covers each one.
 * cover = others on duty that day at that center: a worked shift (isWorked) and not on leave
 * themselves (`people` = all direct reports, for their leave).
 * → [{ date, center, month, scheduleId, type, cover: [{ personId, personName }], blocked }]
 * blocked = nobody covers and the leave type needs cover (NEEDS_COVER).
 */
export function dutyConflicts(person, days, schedules, people = []) {
  const typeOn = new Map(days.map((d) => [d.date, d.type]))
  if (!person || !typeOn.size) return []
  const byId = new Map(people.map((p) => [p.id, p]))
  const out = []
  for (const s of schedules || []) {
    const all = s.assignments || []
    for (const a of all) {
      if (a.personId !== person.id || a.cleared || !typeOn.has(a.date)) continue
      const cover = all
        .filter((b) => b.date === a.date && b.center === a.center && b.personId !== person.id
          && isWorked(b) && !leaveOn(byId.get(b.personId), b.date))
        .map((b) => ({ personId: b.personId, personName: byId.get(b.personId)?.name || b.personName }))
      const type = typeOn.get(a.date)
      out.push({ date: a.date, center: a.center, month: s.month, scheduleId: s.id, type, cover,
        blocked: cover.length === 0 && NEEDS_COVER.has(type) })
    }
  }
  return out.sort((x, y) => x.date.localeCompare(y.date) || x.center.localeCompare(y.center))
}

/**
 * The schedule records that change: `personId` taken off each conflict's day (cleared, like
 * "Remove from this day", restorable with ↩). Unchanged schedules aren't returned.
 */
export function clearDutyDays(schedules, personId, conflicts) {
  const keys = new Set(conflicts.map((c) => `${c.date}|${c.center}`))
  const changed = []
  for (const s of schedules || []) {
    let hit = false
    const assignments = (s.assignments || []).map((a) => {
      if (a.personId !== personId || a.cleared || !keys.has(`${a.date}|${a.center}`)) return a
      hit = true
      return { ...a, cleared: true, noShow: false }
    })
    if (hit) changed.push({ ...s, assignments })
  }
  return changed
}

/** Months ('YYYY-MM') of `days` without a saved schedule yet: the generator keeps leave free there itself. */
export function monthsWithoutSchedule(days, schedules) {
  const have = new Set((schedules || []).map((s) => s.month))
  return [...new Set(days.map((d) => d.date.slice(0, 7)))].filter((m) => !have.has(m)).sort()
}
