import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import { directReportsStore, interviewsStore, followUpsStore } from '../lib/dataStore'
import { Avatar, ReportForm, StatusBadge } from './DirectReports.jsx'
import { urgencyLabel } from './FollowUps.jsx'
import { getCountryCode, flagUrl } from '../lib/locationFlag.js'
import { nextBirthday, fmtBirthdayLabel } from '../lib/birthdays.js'
import { generateTags, generateTakeaways, generateFollowUpTopics } from '../lib/autoTags.js'
import { chat } from '../lib/ai.js'
import { DraggableModal } from '../components/DraggableModal.jsx'
import { LeaveModal } from '../components/LeaveEditor.jsx'
import { isArchived, archivedPerson, fmtArchivedAt } from '../lib/archive.js'
import { openCv } from '../lib/cv.js'
import { teamMeetingsFor } from '../lib/teamMeetings.js'

const INTERVIEW_TYPES = {
  '1:1': '1:1', skip_level: 'Skip-level', hiring: 'Hiring interview',
  exit: 'Exit interview', performance: 'Performance review', team_meeting: 'Team meeting',
}

const EMPTY_INTERVIEW = { title:'', type:'1:1', person:'', date:'', summary:'', takeaways:'', tags:'', faceToFace:false }

// Seeded so the title autocomplete is useful even for a report with no
// interview history yet — merged with this person's actual past titles in
// InterviewForm's titleSuggestions below.
const DEFAULT_TITLE_SUGGESTIONS = ['Weekly']

function todayDate() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ── Anniversary helper ───────────────────────────────────────────────────────
function getNextAnniversary(startDateStr) {
  if (!startDateStr) return null
  const start = new Date(startDateStr)
  if (isNaN(start.getTime())) return null
  const today = new Date(); today.setHours(0,0,0,0)
  let next = new Date(today.getFullYear(), start.getMonth(), start.getDate())
  if (next < today) next = new Date(today.getFullYear() + 1, start.getMonth(), start.getDate())
  const years = next.getFullYear() - start.getFullYear()
  const days  = Math.round((next - today) / 86400000)
  const ordinals = ['th','st','nd','rd']; const v = years % 100
  const ord = ordinals[(v-20)%10] || ordinals[v] || ordinals[0]
  const label = days === 0 ? '🎉 Today!' : days === 1 ? 'Tomorrow' : `In ${days} days`
  return { years, ord, days, label }
}

// ── Interview statistics (the "📊 Statistics" button) ────────────────────────
// Derived from this person's interviews only, nothing stored. Future-dated entries are scheduled,
// not conducted, so they're left out like on the Interviews page's statistics panel; undated ones
// can't go on a timeline. Both only show up in a note. Date math splits the 'YYYY-MM-DD' string and
// builds local Dates (same as cadence.js), never ISO-string parsing.
const TYPE_ORDER  = Object.keys(INTERVIEW_TYPES)
const MONTH_ABBR  = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const MONTH_FULL  = ['January','February','March','April','May','June','July','August','September','October','November','December']
const STATS_DATES_SHOWN = 24   // date chips per type before "Show all"

function parseYmd(str) {
  const [y, m, d] = (str || '').split('-').map(Number)
  return y && m && d ? new Date(y, m - 1, d) : null
}
function daysBetween(a, b) { return Math.round((b - a) / 86400000) }  // round: a DST change shifts by 1h
function fmtDay(str, withYear = true) {
  const d = parseYmd(str)
  return d ? `${d.getDate()} ${MONTH_ABBR[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ''}` : str
}
// Colour slot per type, fixed (never by rank): 1:1 = 1 … team meeting = 6; unknown types share a grey.
function typeSlot(type) { const i = TYPE_ORDER.indexOf(type); return i === -1 ? 'other' : i + 1 }
function typeColor(type) { return `var(--ivt-${typeSlot(type)})` }
function typeLabel(type) { return INTERVIEW_TYPES[type] || type || 'Other' }

export function computePersonStats(interviews, today) {
  const valid     = interviews.filter((iv) => parseYmd(iv.date))
  const undated   = interviews.length - valid.length
  const scheduled = valid.filter((iv) => iv.date > today).length
  const done      = valid.filter((iv) => iv.date <= today)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''))

  const order = (t) => { const i = TYPE_ORDER.indexOf(t); return i === -1 ? 99 : i }
  const byType = new Map()
  for (const iv of done) {
    const t = iv.type || 'other'
    if (!byType.has(t)) byType.set(t, [])
    byType.get(t).push(iv)
  }
  const types = [...byType.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b))
  const typeRows = types.map((t) => {
    const items = [...byType.get(t)].reverse()   // newest first
    return { type: t, count: items.length, share: items.length / (done.length || 1), items }
  })

  // One bucket per month, from the first interview's month to this month (empty months included).
  const months = []
  if (done.length) {
    const [fy, fm] = done[0].date.split('-').map(Number)
    const [ty, tm] = today.split('-').map(Number)
    for (let y = fy, m = fm; y < ty || (y === ty && m <= tm); m === 12 ? (y++, m = 1) : m++) {
      months.push({ key: `${y}-${String(m).padStart(2, '0')}`, y, m, total: 0, byType: new Map() })
    }
    const idx = new Map(months.map((b, i) => [b.key, i]))
    for (const iv of done) {
      const b = months[idx.get(iv.date.slice(0, 7))]
      if (!b) continue
      const t = iv.type || 'other'
      b.total++
      if (!b.byType.has(t)) b.byType.set(t, [])
      b.byType.get(t).push(iv)
    }
  }

  const first = done[0] || null
  const last  = done[done.length - 1] || null
  const todayD = parseYmd(today)
  return {
    total: done.length,
    first, last,
    lastDaysAgo: last ? daysBetween(parseYmd(last.date), todayD) : null,
    avgGap: done.length >= 2 ? daysBetween(parseYmd(first.date), parseYmd(last.date)) / (done.length - 1) : null,
    faceToFace: done.filter((iv) => iv.faceToFace).length,
    typeRows,
    maxType: Math.max(0, ...typeRows.map((r) => r.count)),
    months,
    maxMonth: Math.max(1, ...months.map((b) => b.total)),
    scheduled, undated,
  }
}

function daysAgoLabel(n) { return n === 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago` }

// `teamMeetings`: [{ iv, via }] from lib/teamMeetings.js that aren't in the person's own list (they
// name the person among the participants, or were logged for their team). They count like any other
// entry; their date chips open the Interviews page, since the person page doesn't list them.
function InterviewStatsModal({ person, interviews, teamMeetings = [], onClose, onOpenInterview, onOpenElsewhere }) {
  const today = todayDate()
  const all   = useMemo(() => [...interviews, ...teamMeetings.map((t) => t.iv)], [interviews, teamMeetings])
  const stats = useMemo(() => computePersonStats(all, today), [all, today])
  const elsewhere = useMemo(() => new Set(teamMeetings.map((t) => t.iv.id)), [teamMeetings])
  const teamDone  = teamMeetings.filter((t) => t.iv.date && t.iv.date <= today)
  const byParticipant = teamDone.filter((t) => t.via === 'participant').length
  const byTeam        = teamDone.filter((t) => t.via === 'team').length
  const firstName = (person.name || '').trim().split(/\s+/)[0]
  const [tip,     setTip]     = useState(null)   // { i, x } — hovered / tapped month column
  const [showAll, setShowAll] = useState({})     // { [type]: true } — all date chips shown
  const wrapRef   = useRef(null)
  const scrollRef = useRef(null)

  // Long histories scroll sideways; start at the most recent months.
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollLeft = el.scrollWidth
  }, [stats.months.length])

  function showTip(i, el) {
    const wrap = wrapRef.current?.getBoundingClientRect()
    const col  = el.getBoundingClientRect()
    if (wrap) setTip({ i, x: col.left + col.width / 2 - wrap.left })
  }

  const n = stats.months.length
  const labelEvery = Math.max(1, Math.ceil(n / 12))
  const showCounts = n <= 24
  // Year under the first labelled month and wherever the labelled year changes.
  let prevYear = null
  const axis = stats.months.map((b, i) => {
    const label = (n - 1 - i) % labelEvery === 0
    const showYear = label && b.y !== prevYear
    if (label) prevYear = b.y
    return { label, showYear }
  })
  const tipMonth = tip ? stats.months[tip.i] : null
  const chartTypes = stats.typeRows.map((r) => r.type)

  return (
    <DraggableModal title={`Interview statistics - ${person.name}`} onClose={onClose} maxWidth={760} className="ivs-modal">
      <div className="ivs">
        {stats.total === 0 ? (
          <div className="empty-state" style={{ padding:'28px 20px' }}>
            <div style={{ fontSize:13, color:'var(--text-faint)' }}>No interviews conducted with {person.name} yet.</div>
          </div>
        ) : (
          <>
            <div className="grid cols-3 ivs-cards">
              <div className="card stat-card">
                <div className="label">Interviews</div>
                <div className="value">{stats.total}</div>
                <div className="sub">
                  since {fmtDay(stats.first.date)}
                  {stats.avgGap != null && ` · Ø every ${Math.max(1, Math.round(stats.avgGap))} day${Math.round(stats.avgGap) === 1 ? '' : 's'}`}
                </div>
              </div>
              <div className="card stat-card">
                <div className="label">Last interview</div>
                <div className="value">{fmtDay(stats.last.date, false)}</div>
                <div className="sub">{daysAgoLabel(stats.lastDaysAgo)} · {typeLabel(stats.last.type)}</div>
              </div>
              <div className="card stat-card">
                <div className="label">Face-to-face</div>
                <div className="value">{stats.faceToFace}</div>
                <div className="sub">{Math.round((stats.faceToFace / stats.total) * 100)}% of all interviews</div>
              </div>
            </div>

            {/* How many of each type */}
            <div className="card">
              <div className="iv-card-title">By type</div>
              {stats.typeRows.map((r) => (
                <div className="ivs-type-row" key={r.type}>
                  <div className="ivs-type-name">
                    <span className="ivs-swatch" style={{ background: typeColor(r.type) }} />
                    <span>{typeLabel(r.type)}</span>
                  </div>
                  <div className="ivs-type-track">
                    <div className="ivs-type-bar" style={{ width: `${(r.count / stats.maxType) * 100}%`, background: typeColor(r.type) }} />
                  </div>
                  <div className="ivs-type-num"><strong>{r.count}</strong><span>{Math.round(r.share * 100)}%</span></div>
                </div>
              ))}
            </div>

            {/* Per month, stacked by type */}
            <div className="card">
              <div className="ivs-chart-head">
                <div className="iv-card-title" style={{ margin:0 }}>Per month</div>
                {chartTypes.length > 1 && (
                  <div className="ivs-legend">
                    {chartTypes.map((t) => (
                      <span key={t}><span className="ivs-swatch" style={{ background: typeColor(t) }} />{typeLabel(t)}</span>
                    ))}
                  </div>
                )}
              </div>
              <div className="ivs-chart-wrap" ref={wrapRef} onMouseLeave={() => setTip(null)}>
                <div className="ivs-chart-scroll" ref={scrollRef} onScroll={() => tip && setTip(null)}>
                  <div className="ivs-chart" style={{ minWidth: n * 22 }} role="img"
                    aria-label={`Interviews per month with ${person.name}, ${fmtDay(stats.first.date)} to today`}>
                    {stats.months.map((b, i) => {
                      const isNow = i === n - 1
                      const { label, showYear } = axis[i]
                      return (
                        <button type="button" key={b.key}
                          className={`ivs-col${tip?.i === i ? ' active' : ''}`}
                          aria-label={`${MONTH_FULL[b.m - 1]} ${b.y}: ${b.total} interview${b.total === 1 ? '' : 's'}`}
                          onPointerEnter={(e) => e.pointerType === 'mouse' && showTip(i, e.currentTarget)}
                          onFocus={(e) => showTip(i, e.currentTarget)}
                          onBlur={() => setTip(null)}
                          onClick={(e) => showTip(i, e.currentTarget)}>
                          <span className="ivs-col-count">{showCounts && b.total > 0 ? b.total : ''}</span>
                          <span className="ivs-col-track">
                            {b.total > 0
                              ? (
                                <span className="ivs-stack" style={{ height: `${(b.total / stats.maxMonth) * 100}%` }}>
                                  {chartTypes.filter((t) => b.byType.has(t)).map((t) => (
                                    <span key={t} className="ivs-seg" style={{ flexGrow: b.byType.get(t).length, background: typeColor(t) }} />
                                  ))}
                                </span>
                              )
                              : <span className="ivs-empty" />}
                          </span>
                          <span className={`ivs-col-label${isNow ? ' now' : ''}`}>
                            {label ? MONTH_ABBR[b.m - 1] : ''}
                            <span className="ivs-col-year">{showYear ? `'${String(b.y).slice(2)}` : ''}</span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
                {tipMonth && (
                  <div className="ivs-tip" style={{ left: `clamp(110px, ${tip.x}px, calc(100% - 110px))` }} onClick={() => setTip(null)}>
                    <div className="ivs-tip-title">
                      {MONTH_FULL[tipMonth.m - 1]} {tipMonth.y}
                      <span>{tipMonth.total} interview{tipMonth.total === 1 ? '' : 's'}</span>
                    </div>
                    {chartTypes.filter((t) => tipMonth.byType.has(t)).map((t) => (
                      <div className="ivs-tip-row" key={t}>
                        <span className="ivs-swatch" style={{ background: typeColor(t) }} />
                        <div>
                          <div className="ivs-tip-type">{typeLabel(t)} <strong>{tipMonth.byType.get(t).length}</strong></div>
                          <div className="ivs-tip-dates">{tipMonth.byType.get(t).map((iv) => fmtDay(iv.date, false)).join(', ')}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="iv-chart-foot">Hover or tap a month to see its dates.</div>
            </div>

            {/* Every date, per type */}
            <div className="card">
              <div className="iv-card-title">Dates</div>
              {stats.typeRows.map((r) => {
                const all = showAll[r.type] || r.items.length <= STATS_DATES_SHOWN + 4
                const items = all ? r.items : r.items.slice(0, STATS_DATES_SHOWN)
                return (
                  <div className="ivs-dates" key={r.type}>
                    <div className="ivs-dates-head">
                      <span className="ivs-swatch" style={{ background: typeColor(r.type) }} />
                      {typeLabel(r.type)}
                      <span className="ivs-dates-count">{r.count}</span>
                    </div>
                    <div className="ivs-date-list">
                      {items.map((iv) => (
                        <button type="button" key={iv.id} className="ivs-date"
                          title={`${iv.title || '(untitled)'} — ${elsewhere.has(iv.id) ? 'open on the Interviews page' : 'open'}`}
                          onClick={() => (elsewhere.has(iv.id) ? onOpenElsewhere(iv.id) : onOpenInterview(iv.id))}>
                          {fmtDay(iv.date)}{iv.faceToFace && <span title="Face-to-face meeting"> 🤝</span>}
                          {elsewhere.has(iv.id) && <span className="ivs-date-ext" aria-label="opens the Interviews page"> ↗</span>}
                        </button>
                      ))}
                      {!all && (
                        <button type="button" className="ivs-date more" onClick={() => setShowAll((s) => ({ ...s, [r.type]: true }))}>
                          + {r.items.length - items.length} more
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}

        {teamDone.length > 0 && (
          <div className="ivs-note">
            Includes {teamDone.length} team meeting{teamDone.length === 1 ? '' : 's'} from the Interviews page{': '}
            {[
              byParticipant > 0 && `${byParticipant} with ${firstName} among the participants`,
              byTeam > 0 && `${byTeam} logged for the ${person.team} team`,
            ].filter(Boolean).join(', ')}. Their dates (↗) open there.
          </div>
        )}
        {(stats.scheduled > 0 || stats.undated > 0) && (
          <div className="ivs-note">
            Not counted: {[
              stats.scheduled > 0 && `${stats.scheduled} scheduled (future date)`,
              stats.undated > 0 && `${stats.undated} without a date`,
            ].filter(Boolean).join(' · ')}
          </div>
        )}
      </div>
      <div className="modal-actions">
        <button className="btn primary" onClick={onClose}>Close</button>
      </div>
    </DraggableModal>
  )
}

// ── AI summary ───────────────────────────────────────────────────────────────
async function generateAISummary(person, interviews) {
  if (interviews.length === 0) throw new Error('No interviews to summarise yet.')

  const tenure = person.startDate
    ? `Started ${person.startDate} (${Math.floor((Date.now()-new Date(person.startDate))/(365.25*24*3600*1000)*10)/10} years)`
    : null

  const profileLines = [
    `Name: ${person.name}`,
    person.role     ? `Role: ${person.role}`           : null,
    person.team     ? `Team: ${person.team}`           : null,
    person.level    ? `Level: ${person.level}`         : null,
    person.location ? `Location: ${person.location}`   : null,
    tenure          ? `Tenure: ${tenure}`              : null,
    person.status   ? `Status: ${person.status}`       : null,
    person.notes    ? `Manager notes: ${person.notes}` : null,
  ].filter(Boolean).join('\n')

  const interviewText = interviews.map((iv, i) =>
    `[${i+1}] ${iv.title} | Type: ${iv.type} | Date: ${iv.date||'no date'}\n` +
    (iv.summary   ? `Summary: ${iv.summary}\n`     : '') +
    (iv.takeaways ? `Takeaways: ${iv.takeaways}\n` : '') +
    (iv.tags      ? `Tags: ${iv.tags}\n`           : '')
  ).join('\n')

  const prompt =
    `You are a Chief of Staff preparing an executive summary for a senior leader.` +
    ` Write a concise, polished executive summary for the following direct report.\n\n` +
    `=== DIRECT REPORT PROFILE ===\n${profileLines}\n\n` +
    `=== INTERVIEW & 1:1 NOTES (${interviews.length} entries) ===\n${interviewText}\n\n` +
    `Structure your response with these clearly labelled sections:\n` +
    `**Executive Overview** — 2–3 sentence snapshot suitable for a leadership briefing.\n` +
    `**Key Strengths** — bullet list of 3–5 observed strengths with evidence from notes.\n` +
    `**Development Areas** — bullet list of 2–4 growth opportunities, specific and constructive.\n` +
    `**Recurring Themes** — patterns or topics that appear across multiple conversations.\n` +
    `**Open Actions & Risks** — any unresolved commitments, blockers, or concerns.\n` +
    `**Recommended Next Steps** — 2–3 concrete actions for the people leader.\n\n` +
    `Tone: professional, direct, and evidence-based.`

  return chat(prompt, { maxTokens: 1000 })
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function PersonDetail() {
  const { id }   = useParams()
  const navigate = useNavigate()
  const location = useLocation()

  const [person,         setPerson]         = useState(null)
  const [interviews,     setInterviews]     = useState([])
  const [teamMeetings,   setTeamMeetings]   = useState([])  // team meetings not linked to this person (Statistics)
  const [followUps,      setFollowUps]      = useState([])
  const [loading,        setLoading]        = useState(true)
  const [error,          setError]          = useState('')
  const [expanded,       setExpanded]       = useState(null)
  const [addingIv,       setAddingIv]       = useState(false)
  const [showStats,      setShowStats]      = useState(false)
  const [editingIv,      setEditingIv]      = useState(null)
  const [confirmDel,     setConfirmDel]     = useState(null)
  const [editingProfile, setEditingProfile] = useState(false)
  const [editingLeave,   setEditingLeave]   = useState(false)
  const [addingFU,       setAddingFU]       = useState(null)
  const [genSummary,     setGenSummary]     = useState(false)
  const [summaryErr,     setSummaryErr]     = useState('')
  const [archiving,      setArchiving]      = useState(false)
  const [archiveErr,     setArchiveErr]     = useState('')
  const [cvBusy,         setCvBusy]         = useState(false)
  const [cvErr,          setCvErr]          = useState('')
  const [moved,          setMoved]          = useState(null)  // 'archived' | 'restored' after a Status change in Edit profile

  async function load() {
    setLoading(true); setError('')
    try {
      const [people, allIvs, allFUs] = await Promise.all([
        directReportsStore.list(), interviewsStore.list(), followUpsStore.list(),
      ])
      const found = people.find((p) => p.id === id)
      if (!found) { setError('Person not found.'); setLoading(false); return }
      setPerson(found)
      setFollowUps(allFUs.filter((f) => f.personId === id || f.personId === found?.id))
      const mine = allIvs.filter((iv) => {
        const nameMatch = iv.person?.trim().toLowerCase() === found.name?.trim().toLowerCase()
        const idMatch   = iv.personId === found.id
        return nameMatch || idMatch
      })
      setInterviews(mine.sort((a, b) => (b.date || '').localeCompare(a.date || '')))
      const mineIds = new Set(mine.map((iv) => iv.id))
      setTeamMeetings(teamMeetingsFor(found, allIvs, people).filter((t) => !mineIds.has(t.iv.id)))
    } catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }

  useEffect(() => { setMoved(null); load() }, [id])

  useEffect(() => {
    const expandId = location.state?.expandInterview
    if (!expandId || interviews.length === 0) return
    setExpanded(expandId)
    setTimeout(() => {
      document.getElementById(`iv-${expandId}`)?.scrollIntoView({ behavior:'smooth', block:'center' })
    }, 150)
  }, [location.state, interviews])

  // From a date in the Statistics modal: close it and open that interview in the list below.
  function openInterviewFromStats(ivId) {
    setShowStats(false); setExpanded(ivId)
    setTimeout(() => {
      document.getElementById(`iv-${ivId}`)?.scrollIntoView({ behavior:'smooth', block:'center' })
    }, 150)
  }

  async function handleSaveInterview(record) {
    await interviewsStore.upsert({ ...record, person:person.name, personId:person.id })
    setAddingIv(false); setEditingIv(null); load()
  }

  async function handleDeleteInterview(ivId) { setConfirmDel(ivId) }

  async function confirmDelete() {
    if (!confirmDel) return
    await interviewsStore.remove(confirmDel); setConfirmDel(null); load()
  }

  // Archive (someone left) / restore. Only the person record changes; interviews and follow-ups stay
  // linked and simply drop out of the active views (lib/archive.js). Re-reads the person first so a
  // profile edit made elsewhere isn't overwritten.
  async function handleArchive(on) {
    if (on && !confirm(`Archive ${person.name}?\n\nUse this when someone has left the team. Their profile, interviews and follow-ups are kept and stay readable here, but they disappear from the Dashboard, the Work Schedule and every people dropdown.\n\nYou can restore them at any time from Direct Reports → 🗄️ Archive.`)) return
    setArchiving(true); setArchiveErr(''); setMoved(null)
    try {
      const fresh = (await directReportsStore.list({ fresh: true })).find((p) => p.id === person.id) || person
      const saved = await directReportsStore.upsert(archivedPerson(fresh, on))
      setPerson(saved)
    } catch (e) { setArchiveErr(`${on ? 'Archive' : 'Restore'} failed: ${e.message}`) }
    finally { setArchiving(false) }
  }

  async function handleGenerateSummary() {
    setGenSummary(true); setSummaryErr('')
    try {
      const summary = await generateAISummary(person, interviews)
      // Use id from URL param (not person state) to guarantee correct record update
      const updated = { ...person, id, aiSummary:summary, aiSummaryDate:new Date().toISOString() }
      await directReportsStore.upsert(updated); setPerson(updated)
    } catch (e) { setSummaryErr(e.message) }
    finally { setGenSummary(false) }
  }

  if (loading) return <div className="empty-state">Loading…</div>
  if (error)   return <div><button className="btn ghost" onClick={() => navigate('/direct-reports')} style={{ marginBottom:20 }}>← Back</button><div style={{ color:'var(--bad)' }}>⚠️ {error}</div></div>

  const summaryDate = person.aiSummaryDate
    ? new Date(person.aiSummaryDate).toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' })
    : null

  const ann  = getNextAnniversary(person.startDate)
  const bday = nextBirthday(person.birthday)
  const fc   = getCountryCode(person.location)

  return (
    <>
      <button className="btn ghost" onClick={() => navigate('/direct-reports', { state: { archive: isArchived(person) } })} style={{ marginBottom:20, paddingLeft:0 }}>
        {isArchived(person) ? '← Archive' : '← Direct Reports'}
      </button>

      {moved && (
        <div className="app-banner">
          <span>{moved === 'archived'
            ? `🗄️ ${person.name} was moved to the archive.`
            : `♻️ ${person.name} is back in your current team.`}</span>
          <button className="btn ghost" onClick={() => setMoved(null)}>Dismiss</button>
        </div>
      )}
      {archiveErr && <div style={{ color:'var(--bad)', fontSize:13, marginBottom:16, padding:'10px 14px', background:'rgba(217,113,106,0.1)', borderRadius:8 }}>⚠️ {archiveErr}</div>}
      {isArchived(person) && (
        <div className="archive-banner">
          <div>
            <strong>🗄️ Archived{person.archivedAt ? ` on ${fmtArchivedAt(person.archivedAt)}` : ''}.</strong>{' '}
            {person.name} is hidden from the Dashboard, the Work Schedule and all people dropdowns. Everything below is kept.
          </div>
          <button className="btn primary" disabled={archiving} onClick={() => handleArchive(false)}>{archiving ? 'Restoring…' : '♻️ Restore to active'}</button>
        </div>
      )}

      {cvErr && <div style={{ color:'var(--bad)', fontSize:13, marginBottom:12, padding:'8px 12px', background:'rgba(217,113,106,0.1)', borderRadius:8 }}>⚠️ {cvErr}</div>}

      {/* Person header */}
      <div className="card person-header" style={{ display:'flex', alignItems:'center', gap:20, marginBottom:24 }}>
        <Avatar photo={person.photo} name={person.name} size={64} />
        <div style={{ flex:1, minWidth:0 }}>
          <div style={{ fontFamily:'var(--font-display)', fontSize:22, fontWeight:600, marginBottom:4 }}>{person.name}</div>
          <div style={{ color:'var(--text-dim)', fontSize:14, marginBottom:10 }}>
            {[person.role, person.team].filter(Boolean).join(' · ')}
            {person.location && <> · {person.location}{fc && <img src={flagUrl(fc)} alt={fc} style={{ width:20, height:15, objectFit:'cover', borderRadius:2, verticalAlign:'middle', marginLeft:4 }} />}</>}
          </div>
          <div style={{ display:'flex', flexWrap:'wrap', gap:8 }}>
            {person.level && <Chip label="Level" value={person.level} />}
            {person.email && <Chip label="Email" value={person.email} />}
            {person.personalNumber && <Chip label="Personal no." value={person.personalNumber} />}
            {person.phone && <Chip label="Phone" value={person.phone} />}
            {person.mobile && <Chip label="Mobile" value={person.mobile} />}
            {person.address && <Chip label="Address" value={person.address} />}
            {person.startDate && (
              <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                <Chip label="Since" value={person.startDate} />
                {ann && (
                  <div style={{ fontSize:12, color:ann.days<=30?'var(--warn)':'var(--text-faint)', background:ann.days<=30?'rgba(217,178,94,0.12)':'var(--bg)', border:'1px solid var(--border)', borderRadius:6, padding:'3px 8px', whiteSpace:'nowrap' }}>
                    🎂 {ann.years}{ann.ord} ann. · {ann.label}
                  </div>
                )}
              </div>
            )}
            {person.birthday && (
              <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                <Chip label="Birthday" value={fmtBirthdayLabel(person.birthday)} />
                {bday && (
                  <div style={{ fontSize:12, color:bday.daysUntil<=30?'var(--warn)':'var(--text-faint)', background:bday.daysUntil<=30?'rgba(217,178,94,0.12)':'var(--bg)', border:'1px solid var(--border)', borderRadius:6, padding:'3px 8px', whiteSpace:'nowrap' }}>
                    🎈 {bday.daysUntil===0?'Today!':bday.daysUntil===1?'Tomorrow':`In ${bday.daysUntil} days`}{bday.turningAge!=null && ` · turning ${bday.turningAge}`}
                  </div>
                )}
              </div>
            )}
            <StatusBadge status={person.status} style={{ alignSelf:'center' }} />
          </div>
        </div>
        <div className="profile-actions">
          <button className="btn primary btn-edit" style={{ fontSize:13, padding:'7px 14px' }} onClick={() => setEditingProfile(true)}>Edit profile</button>
          <button className="btn ghost" onClick={() => setEditingLeave(true)} title="Vacation & sick days">🌴 Vacation</button>
          {person.cv?.path && (
            <button className="btn ghost" disabled={cvBusy} title={`${person.cv.filename || 'CV'} (from RecruitOS)`}
              onClick={async () => {
                setCvBusy(true); setCvErr('')
                try { await openCv(person.cv) } catch (err) { setCvErr(err.message || 'Could not open the CV.') }
                setCvBusy(false)
              }}>{cvBusy ? '⏳ CV…' : '📄 CV'}</button>
          )}
          {isArchived(person)
            ? <button className="btn ghost" disabled={archiving} onClick={() => handleArchive(false)} title="Back to your current team, with all interviews">♻️ Restore</button>
            : <button className="btn ghost" disabled={archiving} onClick={() => handleArchive(true)} title="Left the team? Keep everything, but hide them from lists and dropdowns">{archiving ? 'Archiving…' : '🗄️ Archive'}</button>}
        </div>
      </div>

      {/* AI Summary */}
      <div style={{ marginBottom:8, display:'flex', justifyContent:'space-between', alignItems:'center' }}>
        <div className="section-title" style={{ margin:0 }}>🤖 AI Summary</div>
        <div style={{ display:'flex', alignItems:'center', gap:10 }}>
          {summaryDate && <span style={{ fontSize:12, color:'var(--text-faint)' }}>Last updated {summaryDate}</span>}
          <button className="btn" style={{ fontSize:12.5, padding:'6px 14px' }} onClick={handleGenerateSummary} disabled={genSummary||interviews.length===0}>
            {genSummary ? '⏳ Generating…' : person.aiSummary ? '↻ Regenerate' : '✦ Generate summary'}
          </button>
        </div>
      </div>
      <div className="card" style={{ marginBottom:28 }}>
        {summaryErr && <div style={{ color:'var(--bad)', fontSize:13, marginBottom:12, padding:'8px 12px', background:'rgba(217,113,106,0.1)', borderRadius:8 }}>⚠️ {summaryErr}</div>}
        {genSummary && <div style={{ color:'var(--text-faint)', fontSize:14 }}>Analysing {interviews.length} interview{interviews.length!==1?'s':''}…</div>}
        {!genSummary && person.aiSummary && <div style={{ fontSize:14, lineHeight:1.75, whiteSpace:'pre-wrap' }}>{person.aiSummary}</div>}
        {!genSummary && !person.aiSummary && !summaryErr && <div style={{ color:'var(--text-faint)', fontSize:14 }}>{interviews.length===0 ? 'Add at least one interview below, then generate a summary.' : `Click "Generate summary" to analyse ${interviews.length} interview${interviews.length!==1?'s':''}.`}</div>}
      </div>

      {/* Open follow-ups for this person */}
      {followUps.filter((f) => !f.done).length > 0 && (
        <>
          <div className="section-title" style={{ marginBottom:10 }}>📋 Open follow-ups ({followUps.filter(f=>!f.done).length})</div>
          <div className="list" style={{ marginBottom:24 }}>
            {followUps.filter((f) => !f.done)
              .sort((a,b) => !a.dueDate?1:!b.dueDate?-1:new Date(a.dueDate)-new Date(b.dueDate))
              .map((f) => {
                const urg = urgencyLabel(f.dueDate, f.done)
                return (
                  <div className="row-card" key={f.id} style={{ gap:12 }}>
                    <input type="checkbox" checked={false}
                      onChange={async () => { await followUpsStore.upsert({ ...f, done:true }); load() }}
                      style={{ width:16, height:16, flexShrink:0, cursor:'pointer', accentColor:'var(--accent)' }} />
                    <div style={{ flex:1, minWidth:0 }}>
                      <div className="row-title" style={{ fontSize:13.5 }}>{f.text}</div>
                      {f.sourceTitle && <div className="row-sub">↳ {f.sourceTitle}</div>}
                    </div>
                    {urg.label && <span className={`badge ${urg.cls}`}>{urg.label}</span>}
                  </div>
                )
              })}
          </div>
        </>
      )}

      {/* Interviews */}
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', flexWrap:'wrap', gap:10, marginBottom:12 }}>
        <div className="section-title" style={{ margin:0 }}>🗣️ Interviews & 1:1s ({interviews.length})</div>
        <div style={{ display:'flex', gap:8 }}>
          <button className="btn" style={{ fontSize:13, padding:'7px 14px' }} onClick={() => setShowStats(true)} title="How many interviews of which type, and when">📊 Statistics</button>
          <button className="btn primary" style={{ fontSize:13, padding:'7px 14px' }} onClick={() => setAddingIv(true)}>+ Add interview</button>
        </div>
      </div>
      {interviews.length === 0 && <div className="empty-state" style={{ padding:'28px 20px' }}><div style={{ fontSize:13, color:'var(--text-faint)' }}>No interviews logged yet for {person.name}.</div></div>}
      <div className="list" style={{ marginBottom:40 }}>
        {interviews.map((iv) => (
          <div className="row-card" key={iv.id} id={`iv-${iv.id}`} style={{ flexDirection:'column', alignItems:'stretch', cursor:'pointer' }}
            onClick={() => setExpanded(expanded===iv.id?null:iv.id)}>
            <div className="row-head" style={{ display:'flex', justifyContent:'space-between', alignItems:'center', width:'100%' }}>
              <div className="row-main"><div><div className="row-title">{iv.title||'(untitled)'}</div><div className="row-sub">{iv.date||'no date'}</div>{iv.tags && (<div style={{ display:'flex', flexWrap:'wrap', gap:4, marginTop:5 }}>{iv.tags.split(',').map((t)=>t.trim()).filter(Boolean).map((t)=><span className="badge" key={t} style={{ fontSize:10.5, padding:'2px 7px' }}>{t}</span>)}</div>)}</div></div>
              <div className="row-actions" style={{ display:'flex', alignItems:'center', gap:8 }}>
                {iv.faceToFace && <span className="badge good" title="Face-to-face meeting">🤝 Face-to-face</span>}
                <span className="badge">{INTERVIEW_TYPES[iv.type]||iv.type}</span>
                <span style={{ color:'var(--text-faint)', fontSize:13 }}>{expanded===iv.id?'▲':'▼'}</span>
                <button className="btn ghost" style={{ fontSize:12, padding:'4px 8px' }} onClick={(e) => { e.stopPropagation(); setAddingFU(iv) }}>+ Follow-up</button>
                <button className="btn ghost btn-edit" style={{ fontSize:12, padding:'4px 8px' }} onClick={(e) => { e.stopPropagation(); setEditingIv({ ...iv }) }}>Edit</button>
                <button className="btn ghost danger" style={{ fontSize:12, padding:'4px 8px' }} onClick={(e) => { e.stopPropagation(); handleDeleteInterview(iv.id) }}>Delete</button>
              </div>
            </div>
            {expanded===iv.id && (
              <div style={{ marginTop:12, paddingTop:12, borderTop:'1px solid var(--border)', fontSize:13.5, lineHeight:1.65 }}>
                {iv.summary && <><div style={{ color:'var(--text-dim)', fontWeight:600, fontSize:11.5, marginBottom:4, textTransform:'uppercase', letterSpacing:'0.4px' }}>Summary</div><p style={{ margin:'0 0 12px', whiteSpace:'pre-wrap' }}>{iv.summary}</p></>}
                {iv.takeaways && <><div style={{ color:'var(--text-dim)', fontWeight:600, fontSize:11.5, marginBottom:4, textTransform:'uppercase', letterSpacing:'0.4px' }}>Key Takeaways</div><p style={{ margin:'0 0 12px', whiteSpace:'pre-wrap' }}>{iv.takeaways}</p></>}
                {iv.tags && <div style={{ display:'flex', gap:6, flexWrap:'wrap', marginTop:4 }}>{iv.tags.split(',').map((t)=>t.trim()).filter(Boolean).map((t)=><span className="badge" key={t}>{t}</span>)}</div>}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Edit profile modal */}
      {editingProfile && (
        <ReportForm key={person.id} initial={person} onCancel={() => setEditingProfile(false)}
          onSave={async (record) => {
            await directReportsStore.upsert(record); setEditingProfile(false)
            // Status "Archived" ↔ another status moves them in/out of the archive (lib/archive.js).
            setMoved(isArchived(person) !== isArchived(record) ? (isArchived(record) ? 'archived' : 'restored') : null)
            load()
          }} />
      )}

      {/* Vacation & sick days modal */}
      {editingLeave && (
        <LeaveModal key={person.id} person={person} onClose={() => setEditingLeave(false)} onSaved={() => load()} />
      )}

      {/* Interview statistics modal */}
      {showStats && (
        <InterviewStatsModal person={person} interviews={interviews} teamMeetings={teamMeetings}
          onClose={() => setShowStats(false)} onOpenInterview={openInterviewFromStats}
          onOpenElsewhere={(ivId) => navigate('/interviews', { state: { expandInterview: ivId } })} />
      )}

      {/* Add interview modal */}
      {addingIv && <InterviewForm key="new" initial={{ ...EMPTY_INTERVIEW, person:person.name, date:todayDate() }} title={`Log interview - ${person.name}`} previousInterviews={interviews} personName={person.name} onCancel={() => setAddingIv(false)} onSave={handleSaveInterview} />}

      {/* Edit interview modal */}
      {editingIv && <InterviewForm key={editingIv.id} initial={editingIv} title="Edit interview" previousInterviews={interviews} personName={person.name} onCancel={() => setEditingIv(null)} onSave={handleSaveInterview} />}

      {/* Quick follow-up modal */}
      {addingFU && <QuickFollowUpForm interview={addingFU} person={person} onCancel={() => setAddingFU(null)} onSave={async (record) => { await followUpsStore.upsert(record); setAddingFU(null); load() }} />}

      {/* Delete confirm modal */}
      {confirmDel && (
        <div className="overlay" onMouseDown={(e) => e.target===e.currentTarget&&setConfirmDel(null)}>
          <div className="modal" style={{ maxWidth:380, textAlign:'center' }}>
            <div style={{ fontSize:32, marginBottom:12 }}>🗑️</div>
            <h2 style={{ marginBottom:8 }}>Delete interview?</h2>
            <p style={{ color:'var(--text-dim)', fontSize:14, margin:'0 0 24px' }}>This entry will be permanently removed.</p>
            <div style={{ display:'flex', gap:10, justifyContent:'center' }}>
              <button className="btn ghost" onClick={() => setConfirmDel(null)}>Cancel</button>
              <button className="btn primary" style={{ background:'var(--bad)', borderColor:'var(--bad)' }} onClick={confirmDelete}>Yes, delete</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function Chip({ label, value }) {
  return (
    <div style={{ fontSize:12, color:'var(--text-dim)', background:'var(--bg)', border:'1px solid var(--border)', borderRadius:6, padding:'3px 8px' }}>
      <span style={{ color:'var(--text-faint)' }}>{label}: </span>{value}
    </div>
  )
}

function InterviewForm({ initial, onCancel, onSave, title='Log interview', previousInterviews=[], personName='' }) {
  const [form,          setForm]          = useState({ ...initial })
  const [saving,        setSaving]        = useState(false)
  const [error,         setError]         = useState('')
  const [genTags,       setGenTags]       = useState(false)
  const [genTakeaways,  setGenTakeaways]  = useState(false)
  const [suggestions,   setSuggestions]   = useState([])
  const [genSugg,       setGenSugg]       = useState(false)
  const [suggError,     setSuggError]     = useState('')
  const [showSugg,      setShowSugg]      = useState(false)

  function set(k, v) { setForm((f) => ({ ...f, [k]: v })) }

  async function handleGenerateTakeaways() {
    if (!form.summary) return
    setGenTakeaways(true); setError('')
    try { const t = await generateTakeaways(form.summary); if (t) setForm((f) => ({ ...f, takeaways:t })) }
    catch (err) { setError('Takeaways: ' + (err.message||'Generation failed.')) }
    finally { setGenTakeaways(false) }
  }

  async function handleGenerateTags() {
    if (!form.summary && !form.takeaways) return
    setGenTags(true); setError('')
    try { const t = await generateTags(form.summary, form.takeaways); if (t) setForm((f) => ({ ...f, tags:t })) }
    catch (err) { setError('Tags: ' + (err.message||'Generation failed.')) }
    finally { setGenTags(false) }
  }

  async function handleGetSuggestions() {
    setGenSugg(true); setSuggError(''); setShowSugg(true)
    try {
      const topics = await generateFollowUpTopics(personName, previousInterviews)
      setSuggestions(topics)
    } catch (err) { setSuggError(err.message) }
    finally { setGenSugg(false) }
  }

  function appendToTakeaways(s) {
    setForm((f) => ({ ...f, takeaways: f.takeaways ? f.takeaways + '\n• ' + s : '• ' + s }))
  }

  const titleSuggestions = useMemo(() => {
    const historical = previousInterviews.map((i) => i.title).filter(Boolean)
    return [...new Set([...DEFAULT_TITLE_SUGGESTIONS, ...historical])]
  }, [previousInterviews])

  async function submit(e) {
    e.preventDefault()
    // Date is mandatory (on request): an undated entry counts on the Dashboard but in no dated view.
    if (!form.date) { setError('Please pick a date.'); return }
    setSaving(true); setError('')
    try { await onSave(form) }
    catch (err) { setError(err.message||'Save failed.'); setSaving(false) }
  }

  return (
    <DraggableModal title={title} onClose={onCancel}>
      <form onSubmit={submit}>
        {error && <div style={{ color:'var(--bad)', fontSize:13, marginBottom:14, padding:'10px 12px', background:'rgba(217,113,106,0.1)', borderRadius:8 }}>⚠️ {error}</div>}

        {/* ── AI Follow-up suggestions button ── */}
        {previousInterviews.length > 0 && (
          <div style={{ marginBottom:16, padding:'10px 12px', background:'var(--bg)', border:'1px solid var(--border)', borderRadius:8 }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom: showSugg && suggestions.length ? 10 : 0 }}>
              <span style={{ fontSize:13, fontWeight:600, color:'var(--text-dim)' }}>💡 Follow-up topic suggestions</span>
              <button type="button" className="btn" style={{ fontSize:12, padding:'4px 12px' }}
                onClick={handleGetSuggestions} disabled={genSugg}>
                {genSugg ? '⏳ Generating…' : suggestions.length ? '↻ Refresh' : '✦ Generate'}
              </button>
            </div>
            {suggError && <div style={{ color:'var(--bad)', fontSize:12, marginTop:6 }}>⚠️ {suggError}</div>}
            {showSugg && suggestions.length > 0 && (
              <div style={{ display:'flex', flexDirection:'column', gap:5, marginTop:8 }}>
                {suggestions.map((s, i) => (
                  <div key={i} onClick={() => appendToTakeaways(s)}
                    style={{ fontSize:12.5, padding:'6px 10px', background:'var(--bg-card)', border:'1px solid var(--border)', borderRadius:6, cursor:'pointer', lineHeight:1.5 }}
                    onMouseEnter={(e) => e.currentTarget.style.borderColor='var(--accent)'}
                    onMouseLeave={(e) => e.currentTarget.style.borderColor='var(--border)'}>
                    • {s}
                  </div>
                ))}
                <div style={{ fontSize:11, color:'var(--text-faint)' }}>↑ Click any topic to add it to Key Takeaways</div>
              </div>
            )}
          </div>
        )}

        <div className="field">
          <label>Title</label>
          <input required list="person-interview-title-suggestions" value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. Weekly" />
          <datalist id="person-interview-title-suggestions">
            {titleSuggestions.map((t) => <option key={t} value={t} />)}
          </datalist>
        </div>
        <div className="field">
          <label>Type</label>
          <div className="type-row">
            <select value={form.type} onChange={(e) => set('type', e.target.value)}>
              {Object.entries(INTERVIEW_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <label className="check-label">
              <input type="checkbox" checked={!!form.faceToFace} onChange={(e) => set('faceToFace', e.target.checked)} />
              🤝 Face-to-face meeting
            </label>
          </div>
        </div>
        <div className="field"><label>Date</label><input type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} /></div>
        <div className="field"><label>Summary</label><textarea value={form.summary} onChange={(e) => set('summary', e.target.value)} placeholder="What was discussed?" /></div>
        <div className="field">
          <label style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
            Key takeaways
            <button type="button" onClick={handleGenerateTakeaways} disabled={genTakeaways||!form.summary}
              style={{ fontSize:11.5, fontWeight:600, padding:'2px 10px', borderRadius:6, border:'1px solid var(--accent)', background:'var(--accent-soft)', color:'var(--accent)', cursor:'pointer', opacity:!form.summary?0.45:1 }}>
              {genTakeaways?'⏳ Generating…':'✦ Generate'}
            </button>
          </label>
          <textarea value={form.takeaways} onChange={(e) => set('takeaways', e.target.value)} placeholder="Action items, follow-ups, decisions…" />
        </div>
        <div className="field">
          <label style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
            Tags (comma-separated)
            <button type="button" onClick={handleGenerateTags} disabled={genTags||(!form.summary&&!form.takeaways)}
              style={{ fontSize:11.5, fontWeight:600, padding:'2px 10px', borderRadius:6, border:'1px solid var(--accent)', background:'var(--accent-soft)', color:'var(--accent)', cursor:'pointer', opacity:(!form.summary&&!form.takeaways)?0.45:1 }}>
              {genTags?'⏳ Generating…':'✦ Generate tags'}
            </button>
          </label>
          <input value={form.tags} onChange={(e) => set('tags', e.target.value)} placeholder="Click ✦ Generate tags or type manually" />
        </div>
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="submit" className="btn primary" disabled={saving}>{saving?'Saving…':'Save'}</button>
        </div>
      </form>
    </DraggableModal>
  )
}


function QuickFollowUpForm({ interview, person, onCancel, onSave }) {
  const [text,    setText]    = useState('')
  const [dueDate, setDueDate] = useState('')
  const [saving,  setSaving]  = useState(false)
  const [error,   setError]   = useState('')

  async function submit(e) {
    e.preventDefault(); setSaving(true); setError('')
    try {
      await onSave({ text, dueDate, personId:person.id, personName:person.name, sourceType:'interview', sourceId:interview.id, sourceTitle:interview.title||'(untitled)', done:false })
    } catch (err) { setError(err.message||'Save failed.'); setSaving(false) }
  }

  return (
    <DraggableModal title="Add follow-up" onClose={onCancel} maxWidth={440}>
      <form onSubmit={submit}>
        <div style={{ fontSize:13, color:'var(--text-faint)', marginBottom:16 }}>From: <strong style={{ color:'var(--text-dim)' }}>{interview.title||'(untitled)'}</strong></div>
        {error && <div style={{ color:'var(--bad)', fontSize:13, marginBottom:14, padding:'10px 12px', background:'rgba(217,113,106,0.1)', borderRadius:8 }}>⚠️ {error}</div>}
        <div className="field"><label>What needs to happen?</label><textarea required value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Share updated growth plan by end of month" style={{ minHeight:80 }} autoFocus /></div>
        <div className="field"><label>Due date</label><input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></div>
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="submit" className="btn primary" disabled={saving}>{saving?'Saving…':'Save follow-up'}</button>
        </div>
      </form>
    </DraggableModal>
  )
}
