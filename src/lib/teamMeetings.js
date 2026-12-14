// Team meetings a direct report took part in, for PersonDetail's "📊 Statistics" modal.
//
// Team meetings aren't linked to one person: the entry's free-text `person` field holds a list of
// participants ("Shankar S, Sakshi Sharma and Sid Agasti"), a team name ("OPS Team", "OPS"), or
// nothing (then the title may name the team: "Weekly - 24/7 Core operations"). A meeting counts for
// someone when
//   • it's linked to them directly (personId, or `person` is exactly their name), or
//   • they're named among the participants — tolerant of short first names ("Sid" = "Sidharth"), a
//     missing surname ("Jagadisha") and one-letter typos ("Darseh" = "Derseh"), but only when that
//     participant fits this person better than every other direct report (a tie counts for no one), or
//   • the meeting is logged for their team (`person` = the team name, or no `person` and the title
//     names the team), held on or after their start date.
// Pure: no import.meta.env, no browser globals.

const fold = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

// "24/7 Core Operations" → "24 7 core operations"; "OPS Team" → "ops"
function teamKey(s) {
  return fold(s).replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+team$/, '')
}

function nameWords(s) {
  return fold(s).replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/).filter(Boolean)
}

function lev(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]; row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return row[b.length]
}

function sameWord(a, b) {
  if (a === b) return true
  const short = Math.min(a.length, b.length)
  if (short === 1) return a[0] === b[0]                                  // initial: "S" / "S."
  if (short >= 3 && (a.startsWith(b) || b.startsWith(a))) return true    // "Sid" / "Sidharth"
  return short >= 5 && lev(a, b) <= 1                                    // "Darseh" / "Derseh"
}

// 3 = same full name, 2 = first + further names fit, 1 = first name only, 0 = no match
export function nameScore(participant, name) {
  const p = nameWords(participant), n = nameWords(name)
  if (!p.length || !n.length) return 0
  if (p.join(' ') === n.join(' ')) return 3
  if (!sameWord(p[0], n[0])) return 0
  if (p.length === 1) return 1
  return p.slice(1).every((w) => n.slice(1).some((m) => sameWord(w, m))) ? 2 : 0
}

const SPLIT = /\s*(?:,|;|&|\+|\n|\s+and\s+|\s+und\s+)\s*/i

export function splitParticipants(text) {
  return (text || '').split(SPLIT).map((s) => s.trim()).filter(Boolean)
}

function isTeamName(text, team) {
  const t = teamKey(team)
  return !!t && teamKey(text) === t
}

function titleNamesTeam(title, team) {
  const t = teamKey(team)
  return !!t && ` ${teamKey(title)} `.includes(` ${t} `)
}

// This participant is meant to be `person`: best score of all direct reports, and no tie.
function participantIs(participant, person, people) {
  const mine = nameScore(participant, person.name)
  if (!mine) return false
  return !people.some((o) => o.id !== person.id && nameScore(participant, o.name) >= mine)
}

/**
 * @returns {{ iv: object, via: 'linked' | 'participant' | 'team' }[]} team meetings (type
 *   `team_meeting`) that count for `person`; `people` = every direct report, archived included.
 */
export function teamMeetingsFor(person, interviews, people) {
  if (!person) return []
  const myName = fold(person.name)
  const out = []
  for (const iv of interviews) {
    if (iv.type !== 'team_meeting') continue
    const raw = (iv.person || '').trim()
    if (iv.personId === person.id || (raw && fold(raw) === myName)) { out.push({ iv, via: 'linked' }); continue }
    // Linked to another direct report (picked from the dropdown): that one person's meeting.
    if (iv.personId && iv.personId !== '__other__' && people.some((p) => p.id === iv.personId)) continue

    const afterStart = !person.startDate || !iv.date || iv.date >= person.startDate
    if (!raw) {
      if (afterStart && titleNamesTeam(iv.title, person.team)) out.push({ iv, via: 'team' })
      continue
    }
    const parts = splitParticipants(raw)
    if (afterStart && parts.some((p) => isTeamName(p, person.team))) { out.push({ iv, via: 'team' }); continue }
    if (parts.some((p) => participantIs(p, person, people))) out.push({ iv, via: 'participant' })
  }
  return out
}
