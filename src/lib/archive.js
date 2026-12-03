/**
 * Archived direct reports (someone who left, but whose history should be kept).
 *
 * Archiving is just `status: 'archived'` (+ `archivedAt`) on the person record — nothing else is
 * moved or copied. Their interviews, follow-ups and accomplishments stay where they are, still linked
 * by `personId` (or, for old records, by name), and are simply hidden from the active views and
 * every people dropdown. Restoring flips the status back to 'active', so everything reappears.
 *
 * Pure (no import.meta.env, no browser globals), like birthdays.js.
 */

export const ARCHIVED = 'archived'

export function isArchived(person) {
  return person?.status === ARCHIVED
}

/** The record to save when archiving (`on`) or restoring a person. */
export function archivedPerson(person, on, now = new Date()) {
  if (on) return { ...person, status: ARCHIVED, archivedAt: now.toISOString() }
  const { archivedAt, ...rest } = person
  return { ...rest, status: 'active' }
}

/**
 * Keep `archivedAt` in step with the status when it's changed through the profile form
 * (the Status dropdown offers "Archived" too).
 */
export function syncArchivedAt(person, now = new Date()) {
  if (isArchived(person)) return person.archivedAt ? person : { ...person, archivedAt: now.toISOString() }
  if (!('archivedAt' in person)) return person
  const { archivedAt, ...rest } = person
  return rest
}

/**
 * Options for a people dropdown: everyone not archived, plus `keepId` (the person the record being
 * edited is already linked to) even if archived, so the dropdown still shows who it is and saving
 * doesn't silently unlink it.
 */
export function pickablePeople(people, keepId) {
  return people.filter((p) => !isArchived(p) || (keepId && p.id === keepId))
}

/** Dropdown label: "Name", or "Name (archived)". */
export function personLabel(person, extra = '') {
  return `${person.name}${extra}${isArchived(person) ? ' (archived)' : ''}`
}

/**
 * → (record) => true when an interview / follow-up / accomplishment belongs to an archived person.
 * Matches by `personId`; records without one (older, name-only) match by name, case-insensitive —
 * unless a non-archived person has that same name.
 */
export function belongsToArchived(people) {
  const ids = new Set()
  const names = new Set()
  const activeNames = new Set()
  for (const p of people) {
    const n = (p.name || '').trim().toLowerCase()
    if (isArchived(p)) { ids.add(p.id); if (n) names.add(n) } else if (n) activeNames.add(n)
  }
  return (rec) => {
    if (!rec) return false
    if (rec.personId && rec.personId !== '__other__') return ids.has(rec.personId)
    const n = (rec.person || rec.personName || '').trim().toLowerCase()
    return !!n && names.has(n) && !activeNames.has(n)
  }
}

/** "3 Dec 2026" from an ISO timestamp, or '' */
export function fmtArchivedAt(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
