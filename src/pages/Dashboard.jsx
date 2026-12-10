import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { directReportsStore, interviewsStore, notesStore, followUpsStore, schedulesStore, eventAcksStore } from '../lib/dataStore'
import { getShiftTimeline, fmtDuration } from '../lib/onDuty.js'
import { Avatar } from './DirectReports.jsx'
import { urgencyLabel } from './FollowUps.jsx'
import { getCountryCode, flagUrl } from '../lib/locationFlag.js'
import { nextBirthday, lastBirthday } from '../lib/birthdays.js'
import { lastOneOnOne, cadenceBadge, isOverdue, CADENCE_DAYS } from '../lib/cadence.js'
import { computeTagCloud } from '../lib/interviewTags.js'
import { upcomingHolidays, lastHoliday, COUNTRY_NAMES } from '../lib/holidays.js'
import { isArchived, belongsToArchived } from '../lib/archive.js'

// ── Topic tag cloud ─────────────────────────────────────────────────
// Derived from every interview's `tags` — nothing stored. The period is a per-browser pref.
const TAG_PERIODS = [
  { id: '30',  label: '30d', days: 30 },
  { id: '90',  label: '90d', days: 90 },
  { id: '365', label: '1y',  days: 365 },
  { id: 'all', label: 'All', days: null },
]
const TAG_PERIOD_KEY = 'peopleos.tagCloud.period'

function readTagPeriod() {
  try { const v = localStorage.getItem(TAG_PERIOD_KEY); if (TAG_PERIODS.some((p) => p.id === v)) return v } catch {}
  return 'all'
}

// ── Collapsible sections ───────────────────────────────────────────
// Every dashboard section header toggles its section; which ones are collapsed is a per-browser
// pref ({ [sectionId]: true }), so the dashboard opens the way it was left.
const COLLAPSE_KEY = 'peopleos.dashboard.collapsed'

function readCollapsed() {
  try { const v = JSON.parse(localStorage.getItem(COLLAPSE_KEY)); if (v && typeof v === 'object') return v } catch {}
  return {}
}

function useCollapsedSections() {
  const [collapsed, setCollapsed] = useState(readCollapsed)
  function toggle(id) {
    setCollapsed((prev) => {
      const next = { ...prev }
      if (next[id]) delete next[id]; else next[id] = true
      try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next)) } catch {}
      return next
    })
  }
  return [collapsed, toggle]
}

// Header = one button (chevron + title + `meta`), `right` = links/controls that don't toggle.
// `right` is hidden while collapsed, except links (`rightWhenCollapsed`).
function Section({ id, title, meta, right, rightWhenCollapsed = false, collapsed, onToggle, children }) {
  const isCollapsed = !!collapsed[id]
  return (
    <section className={`dash-section${isCollapsed ? ' is-collapsed' : ''}`}>
      <div className="section-title dash-section-head">
        <button type="button" className="dash-section-toggle" aria-expanded={!isCollapsed}
          title={isCollapsed ? 'Show section' : 'Hide section'} onClick={() => onToggle(id)}>
          <span className="dash-chevron" aria-hidden="true">▾</span>
          <span>{title}</span>
          {meta}
        </button>
        {right && (!isCollapsed || rightWhenCollapsed) && <span className="dash-section-right">{right}</span>}
      </div>
      {!isCollapsed && <div className="dash-section-body">{children}</div>}
    </section>
  )
}

const HEAD_LINK = { fontSize:12, fontWeight:400, color:'var(--accent)', textTransform:'none', letterSpacing:0 }

function TagCloud({ interviews, loading, onTagClick, collapsed, onToggle }) {
  const [period, setPeriod] = useState(readTagPeriod)
  const days = TAG_PERIODS.find((p) => p.id === period)?.days ?? null
  const cloud = useMemo(() => computeTagCloud(interviews, { days }), [interviews, days])

  function changePeriod(id) {
    setPeriod(id)
    try { localStorage.setItem(TAG_PERIOD_KEY, id) } catch {}
  }

  return (
    <Section id="topics" title="🏷️ Conversation topics" collapsed={collapsed} onToggle={onToggle}
      meta={cloud.tags.length > 0 && (
        <span className="tag-cloud-meta">
          {cloud.totalTags > cloud.tags.length ? `top ${cloud.tags.length} of ${cloud.totalTags} tags` : `${cloud.tags.length} tags`} · {cloud.interviewCount} conversation{cloud.interviewCount === 1 ? '' : 's'}
        </span>
      )}
      right={
        <span className="tag-cloud-periods" role="group" aria-label="Period">
          {TAG_PERIODS.map((p) => (
            <button key={p.id} type="button" className={period === p.id ? 'active' : ''} onClick={() => changePeriod(p.id)}>{p.label}</button>
          ))}
        </span>
      }>
      {!loading && cloud.tags.length === 0
        ? <div style={{ fontSize:13, color:'var(--text-faint)', padding:'12px 0' }}>
            {interviews.some((i) => i.tags) ? 'No tagged conversations in this period.' : <>No tags yet — use ✦ Generate tags when you <Link to="/interviews">log a conversation</Link>.</>}
          </div>
        : (
          <div className="card tag-cloud">
            {cloud.tags.map((t) => (
              <button key={t.key} type="button" className="tag-cloud-tag"
                style={{
                  fontSize: `${(12 + t.weight * 16).toFixed(1)}px`,
                  fontWeight: 400 + Math.round(t.weight * 3) * 100,
                  letterSpacing: t.weight > 0.5 ? '-0.015em' : 0,
                  // Rare → dim text, mid → full text colour, most frequent → accent (no muddy grey-orange mix).
                  color: t.weight < 0.5
                    ? `color-mix(in srgb, var(--text) ${Math.round(t.weight * 200)}%, var(--text-dim))`
                    : `color-mix(in srgb, var(--accent) ${Math.round((t.weight - 0.5) * 200)}%, var(--text))`,
                }}
                title={`${t.count} conversation${t.count === 1 ? '' : 's'} — show them`}
                onClick={() => onTagClick(t.key)}>
                {t.label}<span className="tag-cloud-count">{t.count}</span>
              </button>
            ))}
          </div>
        )}
    </Section>
  )
}

function nextAnniversary(startDateStr) {
  if (!startDateStr) return null
  const start = new Date(startDateStr)
  if (isNaN(start.getTime())) return null
  const today = new Date(); today.setHours(0,0,0,0)
  let candidate = new Date(today.getFullYear(), start.getMonth(), start.getDate())
  if (candidate < today) candidate = new Date(today.getFullYear() + 1, start.getMonth(), start.getDate())
  const years = candidate.getFullYear() - start.getFullYear()
  const daysUntil = Math.round((candidate - today) / 86400000)
  return { date: candidate, years, daysUntil }
}

// Most recent anniversary strictly before today. Splits the 'YYYY-MM-DD' string rather than
// parsing it with new Date(str), which reads it as UTC midnight.
function prevAnniversary(startDateStr) {
  const [y, m, d] = (startDateStr || '').split('-').map(Number)
  if (!y || !m || !d) return null
  const today = new Date(); today.setHours(0,0,0,0)
  let candidate = new Date(today.getFullYear(), m - 1, d)
  if (candidate >= today) candidate = new Date(today.getFullYear() - 1, m - 1, d)
  const years = candidate.getFullYear() - y
  if (years < 1) return null
  const daysAgo = Math.round((today - candidate) / 86400000)
  return { date: candidate, years, daysAgo }
}

function pastLabel(d) {
  if (d === 1) return 'Yesterday'
  if (d <= 14) return `${d} days ago`
  if (d <= 60) return `${Math.round(d/7)} weeks ago`
  return `${Math.round(d/30)} months ago`
}

function formatDate(date) {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

function ordinal(n) {
  const s = ['th','st','nd','rd'], v = n % 100
  return n + (s[(v-20)%10] || s[v] || s[0])
}

function daysLabel(d) {
  if (d === 0) return 'Today 🎉'
  if (d === 1) return 'Tomorrow'
  if (d <= 14) return `In ${d} days`
  if (d <= 60) return `In ${Math.round(d/7)} weeks`
  return `In ${Math.round(d/30)} months`
}

function urgencyClass(days) {
  if (days <= 7)  return 'bad'
  if (days <= 30) return 'warn'
  return ''
}

function FlagImg({ location }) {
  const c = getCountryCode(location)
  if (!c) return null
  return <img src={flagUrl(c)} alt={c} style={{ width:20, height:15, objectFit:'cover', borderRadius:2, verticalAlign:'middle', marginLeft:4 }} />
}

const COLUMN_HEADING = { fontSize:12.5, fontWeight:600, color:'var(--text-dim)', marginBottom:8 }

// ── Acknowledged anniversaries / birthdays ───────────────────────────────────
// One record per occurrence in event-acks.json. Each event happens once a year per person, so
// `kind:personId:year` identifies it — and editing the date afterwards doesn't lose the tick.
// Unacknowledged events from the last ACK_WINDOW_DAYS stay listed until they're ticked.
const ACK_WINDOW_DAYS = 30
const ACK_LABEL = { anniversary: 'anniversary', birthday: 'birthday' }

function ackId(kind, personId, date) { return `${kind}:${personId}:${date.getFullYear()}` }

// One column of the events section: every unacknowledged event from the last ACK_WINDOW_DAYS
// (`missed`, oldest first), else the most recent past one greyed out (`context`), then the next 3.
// prevFn/nextFn return { date, daysAgo } / { date, daysUntil } or null.
function eventColumn(kind, people, prevFn, nextFn, acks) {
  const isAcked = (x) => acks.has(ackId(kind, x.person.id, x.occ.date))
  const past = people.map((p) => ({ person: p, occ: prevFn(p) })).filter((x) => x.occ)
  const missed = past
    .filter((x) => x.occ.daysAgo <= ACK_WINDOW_DAYS && !isAcked(x))
    .sort((a, b) => b.occ.daysAgo - a.occ.daysAgo)
  const latest = [...past].sort((a, b) => a.occ.daysAgo - b.occ.daysAgo)[0]
  const context = latest && !missed.includes(latest) ? latest : null
  const upcoming = people
    .map((p) => ({ person: p, occ: nextFn(p) }))
    .filter((x) => x.occ)
    .sort((a, b) => a.occ.daysUntil - b.occ.daysUntil)
    .slice(0, 3)
  // Still to tick: missed ones plus today's.
  const open = missed.length + upcoming.filter((x) => x.occ.daysUntil === 0 && !isAcked(x)).length
  return { missed, context, upcoming, isAcked, open }
}

// Same box as the checklists' .wf-box. Stops the click so ticking doesn't open the profile.
function AckCheck({ checked, busy, label, onChange }) {
  return (
    <label className={`ack-check${checked ? ' checked' : ''}`} onClick={(e) => e.stopPropagation()}
      title={checked ? 'Acknowledged — click to undo' : 'Mark as acknowledged'}>
      <input type="checkbox" checked={checked} disabled={busy} onChange={onChange} aria-label={label} />
      <span className="ack-box" aria-hidden="true">{checked ? '✓' : ''}</span>
    </label>
  )
}

// Shared row for the anniversaries/birthdays columns. `past` = the greyed-out "most recent" row,
// `missed` = passed but not acknowledged yet. Half-width columns are tight, so location shows as
// just the flag next to the name.
function EventRow({ person, sub, badge, badgeCls = '', past = false, missed = false, isToday = false, ack, onClick }) {
  return (
    <div className={`row-card${isToday ? ' is-today' : ''}${missed ? ' is-missed' : ''}`} onClick={onClick} style={{ cursor:'pointer', opacity: past ? 0.5 : 1 }}
      title={missed ? 'Passed — not acknowledged yet' : past ? 'Most recent — already passed' : isToday ? 'Today!' : undefined}>
      <div className="row-main" style={{ minWidth:0 }}>
        {ack && <AckCheck {...ack} />}
        <Avatar photo={person.photo} name={person.name} size={34} />
        <div style={{ minWidth:0 }}>
          <div className="row-title">{person.name}<FlagImg location={person.location} /></div>
          <div className="row-sub">{sub}</div>
        </div>
      </div>
      <span className={`badge ${badgeCls}`} style={{ flexShrink:0, whiteSpace:'nowrap' }}>{badge}</span>
    </div>
  )
}

function EventsColumn({ kind, heading, empty, col, loading, acks, busy, onToggle, onOpen, sub }) {
  const ack = (x) => {
    const id = ackId(kind, x.person.id, x.occ.date)
    return {
      checked: acks.has(id), busy: busy.has(id),
      label: `Acknowledged: ${x.person.name}'s ${ACK_LABEL[kind]}, ${formatDate(x.occ.date)}`,
      onChange: () => onToggle(kind, x.person, x.occ.date),
    }
  }
  const { missed, context, upcoming } = col
  return (
    <div>
      <div style={COLUMN_HEADING}>{heading}</div>
      {!loading && missed.length === 0 && !context && upcoming.length === 0 && <div style={{ fontSize:13, color:'var(--text-faint)', padding:'12px 0' }}>{empty}</div>}
      <div className="list">
        {missed.map((x) => (
          <EventRow key={`past-${x.person.id}`} person={x.person} missed ack={ack(x)} onClick={() => onOpen(x.person)}
            sub={sub(x.occ, true)} badge={pastLabel(x.occ.daysAgo)} badgeCls="warn" />
        ))}
        {context && (
          <EventRow person={context.person} past ack={ack(context)} onClick={() => onOpen(context.person)}
            sub={sub(context.occ, true)} badge={pastLabel(context.occ.daysAgo)} />
        )}
        {upcoming.map((x) => {
          const a = ack(x)
          return (
            <EventRow key={`next-${x.person.id}`} person={x.person} ack={a} onClick={() => onOpen(x.person)}
              sub={sub(x.occ, false)} badge={daysLabel(x.occ.daysUntil)}
              badgeCls={a.checked ? '' : urgencyClass(x.occ.daysUntil)} isToday={x.occ.daysUntil === 0} />
          )
        })}
      </div>
    </div>
  )
}

// Local "today" as 'YYYY-MM-DD' (local getters — toISOString() would be UTC and roll back a day).
function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Precise countdown for holidays (the shared daysLabel rounds to weeks/months).
function holidayCountdown(d) {
  if (d === 0) return 'Today'
  if (d === 1) return 'Tomorrow'
  if (d === -1) return 'Yesterday'
  return d > 0 ? `In ${d} days` : `${-d} days ago`
}

const flagStyle = (size) => ({ width: size * 4 / 3, height: size, objectFit:'cover', borderRadius:2, flexShrink:0 })

// One row of the "Upcoming holidays" list = one DATE: every country's holiday that day, merged
// (holidaysByDate in holidays.js). The country flags stand in for an avatar. A single holiday
// (e.g. Christmas in all four countries) shows just its name; different holidays on the same day
// (15 Aug: Assumption 🇵🇱 + Independence Day 🇮🇳) are listed with their own small flags.
// `past` = the greyed-out "most recent" row, like the anniversaries/birthdays columns.
function HolidayRow({ holiday, today, past = false, onClick }) {
  const [y, m, d] = holiday.date.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  const [ty, tm, td] = today.split('-').map(Number)
  const daysUntil = Math.round((date - new Date(ty, tm - 1, td)) / 86400000)
  const names = holiday.countries.map((c) => COUNTRY_NAMES[c] || c)
  const isToday = !past && daysUntil === 0
  const weekday = date.toLocaleDateString('en-GB', { weekday:'long' })
  const fullDate = date.toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' })
  const shortDate = date.toLocaleDateString('en-GB', { day:'numeric', month:'short' })
  const several = holiday.items.length > 1
  return (
    <div className={`row-card${isToday ? ' is-today' : ''}`} onClick={onClick} style={{ cursor:'pointer', opacity: past ? 0.5 : 1 }}
      title={past ? 'Most recent — already passed' : isToday ? 'Today!' : undefined}>
      <div className="row-main" style={{ minWidth:0 }}>
        <div className="hol-flags">
          {holiday.countries.map((c) => (
            <img key={c} src={flagUrl(c)} alt={COUNTRY_NAMES[c] || c} title={COUNTRY_NAMES[c] || c} style={flagStyle(18)} />
          ))}
        </div>
        <div style={{ minWidth:0 }}>
          <div className="row-title hol-names">
            {holiday.items.map((it, i) => (
              <span key={it.name} className="hol-name">
                {i > 0 && <span className="hol-sep" aria-hidden="true">·</span>}
                {it.name}
                {several && it.countries.map((c) => (
                  <img key={c} src={flagUrl(c)} alt={COUNTRY_NAMES[c] || c} title={COUNTRY_NAMES[c] || c} style={flagStyle(11)} />
                ))}
              </span>
            ))}
          </div>
          <div className="row-sub">{weekday}, {fullDate} · {names.join(', ')}</div>
        </div>
      </div>
      <span className={`badge ${past ? '' : urgencyClass(daysUntil)}`} style={{ flexShrink:0, whiteSpace:'nowrap' }}>
        {shortDate} · {holidayCountdown(daysUntil)}
      </span>
    </div>
  )
}

function fmtShiftDay(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', timeZone:'UTC' })
}

function fmtViewerTime(ms) {
  return new Date(ms).toLocaleTimeString('en-GB', { hour:'2-digit', minute:'2-digit' })
}

function ShiftBlock({ shift, now, kind, photoById }) {
  const rel = kind === 'now'      ? `ends in ${fmtDuration(shift.end - now)}`
            : kind === 'previous' ? `ended ${fmtDuration(now - shift.end)} ago`
            :                       `starts in ${fmtDuration(shift.start - now)}`
  return (
    <div style={{ marginTop:8 }}>
      <div style={{ display:'flex', alignItems:'center', gap:6, fontWeight:600, fontSize:14 }}>
        <img src={flagUrl(shift.center.country)} alt={shift.center.country} style={{ width:20, height:15, objectFit:'cover', borderRadius:2 }} />
        {shift.center.id}
      </div>
      <div style={{ fontSize:12, color:'var(--text-dim)', margin:'3px 0 8px' }}>
        <div>{fmtShiftDay(shift.date)} · {shift.hours} local</div>
        <div style={{ color:'var(--text-faint)' }}>{fmtViewerTime(shift.start)}–{fmtViewerTime(shift.end)} your time · {rel}</div>
      </div>
      {shift.people.length === 0
        ? <div style={{ fontSize:13, color:'var(--bad)' }}>No one scheduled</div>
        : shift.people.map((p) => (
            <div key={p.personId} style={{ display:'flex', alignItems:'center', gap:8, marginBottom:5 }}>
              <Avatar photo={photoById[p.personId]} name={p.personName} size={26} />
              <span style={{ fontSize:13.5 }}>{p.personName}</span>
            </div>
          ))}
    </div>
  )
}

const DUTY_LABEL = { previous:'Before', now:'On duty now', next:'Up next' }

function ShiftCard({ kind, shifts, now, photoById, nextShift, onClick }) {
  const isNow = kind === 'now'
  return (
    <div className={`card${isNow && shifts.length > 0 ? ' is-now' : ''}`} onClick={onClick}
      style={{ cursor:'pointer', opacity: kind === 'previous' ? 0.55 : 1, borderColor: isNow ? 'var(--accent)' : undefined }}>
      <div style={{ fontSize:11.5, fontWeight:700, letterSpacing:'0.5px', textTransform:'uppercase', color: isNow ? 'var(--accent)' : 'var(--text-faint)' }}>
        {isNow && shifts.length > 0 && '● '}{DUTY_LABEL[kind]}
      </div>
      {shifts.length > 0
        ? shifts.map((s) => <ShiftBlock key={`${s.center.id}|${s.date}`} shift={s} now={now} kind={kind} photoById={photoById} />)
        : <div style={{ fontSize:13, color:'var(--text-dim)', marginTop:8 }}>
            {isNow
              ? <>No shift running right now — a gap in coverage.{nextShift && <> {nextShift.center.id} starts in {fmtDuration(nextShift.start - now)}.</>}</>
              : '—'}
          </div>}
    </div>
  )
}

export default function Dashboard() {
  const [reports,    setReports]    = useState([])
  const [interviews, setInterviews] = useState([])
  const [notes,      setNotes]      = useState([])
  const [followUps,  setFollowUps]  = useState([])
  const [schedules,  setSchedules]  = useState([])
  const [loading,    setLoading]    = useState(true)
  const [error,      setError]      = useState('')
  const [now,        setNow]        = useState(() => new Date())
  const [acks,       setAcks]       = useState(() => new Set())   // acknowledged event ids
  const [ackBusy,    setAckBusy]    = useState(() => new Set())   // ids with a write in flight
  const [ackError,   setAckError]   = useState('')
  const ackQueue = useRef(Promise.resolve())
  const navigate = useNavigate()

  useEffect(() => {
    ;(async () => {
      try {
        const [r, i, n, f, s, a] = await Promise.all([
          directReportsStore.list(), interviewsStore.list(),
          notesStore.list(), followUpsStore.list(), schedulesStore.list(), eventAcksStore.list(),
        ])
        setReports([...r].sort((a, b) => a.name.localeCompare(b.name))); setInterviews(i); setNotes(n); setFollowUps(f); setSchedules(s)
        setAcks(new Set(a.map((x) => x.id)))
      } catch (e) { setError(e.message) }
      finally { setLoading(false) }
    })()
  }, [])

  // Warn before closing the tab while a tick is still being saved.
  useEffect(() => {
    if (ackBusy.size === 0) return
    const warn = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [ackBusy])

  // Optimistic tick/untick. Writes are queued one after another: each upsert/remove re-reads the
  // file's SHA, so two in parallel would 409. A failed write puts the box back and shows an error.
  function toggleAck(kind, person, date) {
    const id = ackId(kind, person.id, date)
    const on = !acks.has(id)
    const flip = (add) => setAcks((prev) => { const n = new Set(prev); add ? n.add(id) : n.delete(id); return n })
    flip(on)
    setAckBusy((prev) => new Set(prev).add(id))
    setAckError('')
    ackQueue.current = ackQueue.current.then(async () => {
      try {
        if (on) {
          await eventAcksStore.upsert({
            id, kind, personId: person.id, personName: person.name,
            year: date.getFullYear(), date: todayStr(date), acknowledgedAt: new Date().toISOString(),
          })
        } else {
          await eventAcksStore.remove(id)
        }
      } catch (e) {
        flip(!on)
        setAckError(`Couldn't save — ${e.message}`)
      } finally {
        setAckBusy((prev) => { const n = new Set(prev); n.delete(id); return n })
      }
    })
  }

  // Re-evaluate "on duty now" every minute so shift handovers show up without a reload.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60000)
    return () => clearInterval(id)
  }, [])

  const duty = getShiftTimeline(schedules, now)
  const photoById = Object.fromEntries(reports.map((r) => [r.id, r.photo]))

  // Archived people (lib/archive.js) and their records stay out of the Dashboard. `reports` keeps
  // everyone for photos on past duty shifts; the counts, events, follow-ups and recent
  // conversations use `team`. (The conversation count and topic cloud stay all-time history.)
  const team             = reports.filter((r) => !isArchived(r))
  const ofArchived       = belongsToArchived(reports)
  // "Direct reports" card: the team (not archived) split by status, so the parts add up to the
  // big number (on request; archived people aren't counted there at all). No status = active.
  const STATUS_LABELS    = { active: 'active', leave: 'on leave', offboarding: 'offboarding' }
  const statusCounts     = {}
  for (const r of team) { const s = r.status || 'active'; statusCounts[s] = (statusCounts[s] || 0) + 1 }
  const teamBreakdown    = [statusCounts.active ? `${statusCounts.active} active` : '',
    ...Object.entries(statusCounts).filter(([s]) => s !== 'active').map(([s, n]) => `${n} ${STATUS_LABELS[s] || s}`)]
    .filter(Boolean).join(' · ')
  const last30           = interviews.filter((i) => isWithinDays(i.date, 30)).length
  // Newest *conducted* first: 'YYYY-MM-DD' strings sort correctly as plain strings (no Date
  // parsing). Same day → most recently logged first; undated entries go last.
  const recentInterviews = interviews.filter((i) => !ofArchived(i))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''))
    .slice(0, 5)

  // Anniversaries & birthdays: active direct reports only (on request) — not archived, on leave or
  // offboarding. Records without a status count as active, as elsewhere.
  const eventPeople = team.filter((r) => (r.status || 'active') === 'active')
  const annCol = eventColumn('anniversary', eventPeople.filter((r) => r.startDate),
    (r) => prevAnniversary(r.startDate), (r) => nextAnniversary(r.startDate), acks)
  const bdayCol = eventColumn('birthday', eventPeople.filter((r) => r.birthday),
    (r) => lastBirthday(r.birthday), (r) => nextBirthday(r.birthday), acks)
  const eventsOpen = annCol.open + bdayCol.open
  const eventCol = { loading, acks, busy: ackBusy, onToggle: toggleAck, onOpen: (p) => navigate(`/direct-reports/${p.id}`) }

  const activeReports = reports.filter((r) => r.status === 'active')
  const overdueOneOnOnes = activeReports
    .map((r) => ({ ...r, last: lastOneOnOne(r, interviews) }))
    .filter((r) => isOverdue(r.last))
    .sort((a, b) => (b.last ? b.last.daysAgo : Infinity) - (a.last ? a.last.daysAgo : Infinity))
    .slice(0, 5)

  const today = todayStr(now)
  const nextHolidays = upcomingHolidays(today, 6)
  const prevHoliday  = lastHoliday(today)
  const [collapsed, toggleSection] = useCollapsedSections()
  const sec = { collapsed, onToggle: toggleSection }

  return (
    <>
      <div className="page-header"><h1>Dashboard</h1><p>Your team, at a glance.</p></div>

      {error && <div style={{ color:'var(--bad)', fontSize:13, marginBottom:20, padding:'10px 14px', background:'rgba(217,113,106,0.1)', borderRadius:8 }}>Couldn't load data — {error}</div>}

      <div className="grid cols-3">
        <div className="card stat-card"><div className="label">Direct reports</div><div className="value">{loading ? '–' : team.length}</div><div className="sub">{loading ? '' : teamBreakdown}</div></div>
        <div className="card stat-card"><div className="label">Logged conversations</div><div className="value">{loading ? '–' : interviews.length}</div><div className="sub">{loading ? '' : `${last30} in the last 30 days`}</div></div>
        <div className="card stat-card"><div className="label">Notes saved</div><div className="value">{loading ? '–' : notes.length}</div><div className="sub">{loading ? '' : `${notes.filter((n) => n.pinned).length} pinned`}</div></div>
      </div>

      <Section id="duty" title="🌍 24/7 on duty" {...sec} rightWhenCollapsed
        right={<Link to="/work-schedule" style={HEAD_LINK}>Work schedule →</Link>}>
        {!loading && !duty.hasSchedule
          ? <div style={{ fontSize:13, color:'var(--text-faint)', padding:'12px 0' }}>No work schedule saved yet — <Link to="/work-schedule">generate one</Link> to see who's on duty.</div>
          : (
            <div className="grid cols-3" style={{ alignItems:'start' }}>
              <ShiftCard kind="previous" shifts={duty.previous ? [duty.previous] : []} now={now} photoById={photoById} onClick={() => navigate('/work-schedule')} />
              <ShiftCard kind="now" shifts={duty.current} now={now} photoById={photoById} nextShift={duty.next} onClick={() => navigate('/work-schedule')} />
              <ShiftCard kind="next" shifts={duty.next ? [duty.next] : []} now={now} photoById={photoById} onClick={() => navigate('/work-schedule')} />
            </div>
          )}
      </Section>

      {/* Follow-ups alert — only shown when something is overdue or due within 7 days */}
      {(() => {
        const today = new Date().setHours(0,0,0,0)
        const open = followUps.filter((f) => !ofArchived(f))
        const overdue = open.filter(f => !f.done && f.dueDate && new Date(f.dueDate) < today)
        const dueThisWeek = open.filter(f => !f.done && f.dueDate && new Date(f.dueDate) >= today && new Date(f.dueDate) <= today + 7*86400000)
        const urgent = [...overdue, ...dueThisWeek].sort((a,b) => new Date(a.dueDate)-new Date(b.dueDate)).slice(0,4)
        if (urgent.length === 0) return null
        return (
          <Section id="followups" title="📋 Follow-ups due soon" {...sec} rightWhenCollapsed
            meta={collapsed.followups && <span className="tag-cloud-meta">{overdue.length + dueThisWeek.length} due</span>}
            right={<Link to="/follow-ups" style={HEAD_LINK}>View all →</Link>}>
            <div className="list">
              {urgent.map((f) => {
                const urg = urgencyLabel(f.dueDate, false)
                return (
                  <div className="row-card" key={f.id} onClick={() => navigate('/follow-ups')} style={{ cursor:'pointer' }}>
                    <div className="row-main"><div><div className="row-title">{f.text}</div><div className="row-sub">{f.personName && `👤 ${f.personName}`}</div></div></div>
                    <span className={`badge ${urg.cls}`}>{urg.label}</span>
                  </div>
                )
              })}
            </div>
          </Section>
        )
      })()}

      <Section id="events" title="🎉 Anniversaries & birthdays" {...sec}
        meta={collapsed.events && eventsOpen > 0 && <span className="tag-cloud-meta">{eventsOpen} to acknowledge</span>}>
        {ackError && <div style={{ color:'var(--bad)', fontSize:13, marginBottom:10 }}>{ackError}</div>}
        <div className="grid cols-2" style={{ alignItems:'start' }}>
          <EventsColumn kind="anniversary" heading="🎂 Anniversaries" col={annCol} {...eventCol}
            empty={<>No anniversaries — add start dates to your <Link to="/direct-reports">direct reports</Link>.</>}
            sub={(o) => `${ordinal(o.years)} anniversary · ${formatDate(o.date)}`} />
          <EventsColumn kind="birthday" heading="🎈 Birthdays" col={bdayCol} {...eventCol}
            empty={<>No birthdays — add them on your <Link to="/direct-reports">direct reports</Link>.</>}
            sub={(o, past) => {
              const age = past ? o.age : o.turningAge
              return `${formatDate(o.date)}${age != null ? ` · ${past ? 'turned' : 'turning'} ${age}` : ''}`
            }} />
        </div>
      </Section>

      <Section id="holidays" title="🏖️ Upcoming national holidays" {...sec} rightWhenCollapsed
        right={<Link to="/work-schedule" style={HEAD_LINK}>Work schedule →</Link>}>
        {nextHolidays.length === 0 && !prevHoliday
          ? <div style={{ fontSize:13, color:'var(--text-faint)', padding:'12px 0' }}>No holidays in the holiday tables.</div>
          : (
            <div className="list">
              {prevHoliday && (
                <HolidayRow holiday={prevHoliday} today={today} past onClick={() => navigate('/work-schedule')} />
              )}
              {nextHolidays.map((h) => (
                <HolidayRow key={h.date} holiday={h} today={today} onClick={() => navigate('/work-schedule')} />
              ))}
            </div>
          )}
      </Section>

      <Section id="oneonones" title="🗣️ 1:1s overdue" {...sec}
        meta={<span className="tag-cloud-meta">{collapsed.oneonones && overdueOneOnOnes.length > 0 ? `${overdueOneOnOnes.length} overdue · ` : ''}no 1:1 in the last {CADENCE_DAYS} days</span>}>
        {!loading && activeReports.length > 0 && overdueOneOnOnes.length === 0 && <div style={{ fontSize:13, color:'var(--text-faint)', padding:'12px 0' }}>Everyone's had a 1:1 in the last {CADENCE_DAYS} days ✓</div>}
        <div className="list">
          {overdueOneOnOnes.map((r) => {
            const b = cadenceBadge(r.last)
            return (
              <div className="row-card" key={r.id} onClick={() => navigate(`/direct-reports/${r.id}`)} style={{ cursor:'pointer' }}>
                <div className="row-main">
                  <Avatar photo={r.photo} name={r.name} size={34} />
                  <div>
                    <div className="row-title">{r.name}</div>
                    <div className="row-sub">{r.last ? `Last 1:1 on ${r.last.date}` : 'No 1:1 logged yet'}{r.role && ` · ${r.role}`}</div>
                  </div>
                </div>
                <span className={`badge ${b.cls}`}>{b.label}</span>
              </div>
            )
          })}
        </div>
      </Section>

      <TagCloud interviews={interviews} loading={loading} {...sec}
        onTagClick={(tag) => navigate('/interviews', { state: { tag } })} />

      <Section id="recent" title="💬 Recent conversations" {...sec}>
        {!loading && recentInterviews.length === 0 && <div style={{ fontSize:13, color:'var(--text-faint)', padding:'12px 0' }}>No conversations yet. <Link to="/interviews">Log your first one →</Link></div>}
        <div className="list">
          {recentInterviews.map((it) => (
            <div className="row-card" key={it.id}
              onClick={() => it.personId
                ? navigate(`/direct-reports/${it.personId}`, { state: { expandInterview: it.id } })
                : navigate('/interviews', { state: { expandInterview: it.id } })}
              style={{ cursor:'pointer' }}>
              <div className="row-main"><div>
                <div className="row-title">{it.title}</div>
                <div className="row-sub">{it.person ? `${it.person} · ` : ''}{it.date}</div>
                {it.tags && (
                  <div style={{ display:'flex', flexWrap:'wrap', gap:4, marginTop:5 }}>
                    {it.tags.split(',').map((t) => t.trim()).filter(Boolean).map((t) => (
                      <span className="badge" key={t} style={{ fontSize:10.5, padding:'2px 7px' }}>{t}</span>
                    ))}
                  </div>
                )}
              </div></div>
              <div className="row-actions" style={{ display:'flex', alignItems:'center', gap:8, flexShrink:0 }}>
                {it.faceToFace && <span className="badge good" title="Face-to-face meeting">🤝 Face-to-face</span>}
                <span className="badge">{it.type}</span>
              </div>
            </div>
          ))}
        </div>
      </Section>

    </>
  )
}

function isWithinDays(dateStr, days) {
  if (!dateStr) return false
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return false
  const diff = (Date.now() - d.getTime()) / 86400000
  return diff >= 0 && diff <= days
}
