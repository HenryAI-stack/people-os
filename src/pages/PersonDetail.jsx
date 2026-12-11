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
  const [followUps,      setFollowUps]      = useState([])
  const [loading,        setLoading]        = useState(true)
  const [error,          setError]          = useState('')
  const [expanded,       setExpanded]       = useState(null)
  const [addingIv,       setAddingIv]       = useState(false)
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
      setInterviews(allIvs.filter((iv) => {
        const nameMatch = iv.person?.trim().toLowerCase() === found.name?.trim().toLowerCase()
        const idMatch   = iv.personId === found.id
        return nameMatch || idMatch
      }).sort((a, b) => (b.date || '').localeCompare(a.date || '')))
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
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:12 }}>
        <div className="section-title" style={{ margin:0 }}>🗣️ Interviews & 1:1s ({interviews.length})</div>
        <button className="btn primary" style={{ fontSize:13, padding:'7px 14px' }} onClick={() => setAddingIv(true)}>+ Add interview</button>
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
