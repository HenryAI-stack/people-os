import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { directReportsStore, interviewsStore, deleteFile } from '../lib/dataStore'
import { lastOneOnOne, cadenceBadge } from '../lib/cadence.js'
import { resizeImage } from '../lib/imageUtils'
import { getCountryCode, flagUrl } from '../lib/locationFlag.js'
import { parseBirthday, formatBirthdayValue } from '../lib/birthdays.js'
import { DraggableModal } from '../components/DraggableModal.jsx'
import { isArchived, archivedPerson, syncArchivedAt, fmtArchivedAt } from '../lib/archive.js'

const EMPTY = { name:'', role:'', team:'', startDate:'', birthday:'', level:'', location:'', status:'active', personalNumber:'', email:'', notes:'', photo:'' }
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December']

export default function DirectReports() {
  const [items,   setItems]   = useState([])
  const [interviews, setInterviews] = useState([])
  const [loading, setLoading] = useState(true)
  const [error,   setError]   = useState('')
  const [query,   setQuery]   = useState('')
  const [editing, setEditing] = useState(null)
  const location = useLocation()
  // Archive view: people who left, kept with all their history (see lib/archive.js). Opened from
  // the toolbar, or from an archived profile's "← Archive" link.
  const [showArchive, setShowArchive] = useState(() => !!location.state?.archive)
  const [restoring, setRestoring] = useState(null)
  const [moved,     setMoved]     = useState(null)  // { name, archived }: status change moved someone in/out of the archive
  const navigate = useNavigate()

  async function load() {
    setLoading(true); setError('')
    try {
      const [r, iv] = await Promise.all([directReportsStore.list(), interviewsStore.list()])
      setItems(r); setInterviews(iv)
    }
    catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }

  useEffect(() => { load() }, [])

  const filtered = useMemo(() => {
    const q = query.toLowerCase()
    return items
      .filter((i) => isArchived(i) === showArchive)
      .filter((i) => [i.name, i.role, i.team, i.location].join(' ').toLowerCase().includes(q))
  }, [items, query, showArchive])
  const archivedCount = items.filter(isArchived).length

  const grouped = useMemo(() => {
    const map = {}
    filtered.forEach((p) => { const key = p.team?.trim() || ''; if (!map[key]) map[key] = []; map[key].push(p) })
    const teams = Object.keys(map).sort((a, b) => { if (!a) return 1; if (!b) return -1; return a.localeCompare(b) })
    return teams.map((team) => ({ team, members: map[team].sort((a, b) => a.name.localeCompare(b.name)) }))
  }, [filtered])

  // A status change to/from "Archived" in the form moves the person (status is what puts them in the
  // archive, lib/archive.js); the confirmation line says where they went.
  async function handleSave(record) {
    const before = items.find((i) => i.id === record.id)
    await directReportsStore.upsert(record); setEditing(null)
    setMoved(before && isArchived(before) !== isArchived(record) ? { name: record.name, archived: isArchived(record) } : null)
    load()
  }

  async function handleDelete(id) {
    const p = items.find((i) => i.id === id)
    const msg = isArchived(p)
      ? `Delete ${p.name} permanently? The profile is gone for good; their interviews stay, but without a profile.`
      : `Delete ${p?.name || 'this direct report'} permanently?\n\nIf they left the team, use "🗄️ Archive" on their profile instead: it keeps the profile and all interviews, and you can restore them later.`
    if (!confirm(msg)) return
    setError('')
    try {
      await directReportsStore.remove(id)
      // A CV handed over from RecruitOS lives in its own file — don't leave it behind
      if (p?.cv?.path) await deleteFile(p.cv.path, `chore: delete CV of ${id}`).catch((e) => console.warn('CV delete failed', e))
      load()
    }
    catch (e) { setError('Delete failed: ' + e.message) }
  }

  // Re-read the person first so a profile edit made elsewhere isn't overwritten.
  async function handleRestore(p) {
    setError(''); setRestoring(p.id)
    try {
      const fresh = (await directReportsStore.list({ fresh: true })).find((i) => i.id === p.id) || p
      await directReportsStore.upsert(archivedPerson(fresh, false))
      await load()
    } catch (e) { setError('Restore failed: ' + e.message) }
    finally { setRestoring(null) }
  }

  return (
    <>
      <div className="page-header"><h1>Direct Reports</h1><p>The people on your team — roles, tenure, and quick context at a glance.</p></div>
      <div className="toolbar">
        <input className="search-input" placeholder={showArchive ? 'Search the archive…' : 'Search by name, role, or team…'} value={query} onChange={(e) => setQuery(e.target.value)} />
        <button className="btn ghost" onClick={() => setShowArchive((s) => !s)}
          title={showArchive ? 'Back to your current team' : 'People who left, with all their history'}>
          {showArchive ? '👥 Current team' : `🗄️ Archive${archivedCount ? ` (${archivedCount})` : ''}`}
        </button>
        {!showArchive && <button className="btn primary" onClick={() => setEditing({ ...EMPTY })}>+ Add direct report</button>}
      </div>
      {showArchive && (
        <div className="archive-note">
          🗄️ Archived people are hidden from the Dashboard, the Work Schedule and every people dropdown. Their profile,
          interviews and follow-ups are kept — open a profile to read them. <strong>♻️ Restore</strong> brings everything back.
        </div>
      )}
      {moved && (
        <div className="app-banner">
          <span>{moved.archived ? `🗄️ ${moved.name} was moved to the archive.` : `♻️ ${moved.name} is back in your current team.`}</span>
          <span style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
            {moved.archived !== showArchive && (
              <button className="btn" onClick={() => { setShowArchive(moved.archived); setMoved(null) }}>{moved.archived ? '🗄️ Open archive' : '👥 Current team'}</button>
            )}
            <button className="btn ghost" onClick={() => setMoved(null)}>Dismiss</button>
          </span>
        </div>
      )}
      {error && <div style={{ color:'var(--bad)', fontSize:13, marginBottom:16, padding:'10px 14px', background:'rgba(217,113,106,0.1)', borderRadius:8 }}>⚠️ {error}</div>}
      {loading && <div className="empty-state">Loading…</div>}
      {!loading && filtered.length === 0 && !error && (
        <div className="empty-state"><div className="icon">{showArchive ? '🗄️' : '👥'}</div>
          {showArchive ? (query ? 'No archived people match.' : 'The archive is empty. Archive someone from their profile when they leave.') : query ? 'No one matches.' : 'No direct reports yet.'}
        </div>
      )}

      {grouped.map(({ team, members }) => (
        <div key={team || '__none__'} style={{ marginBottom:28 }}>
          <div className="section-title" style={{ marginTop:0, display:'flex', justifyContent:'space-between', alignItems:'center' }}>
            <span>{team || 'No team assigned'}
            <span style={{ marginLeft:8, fontWeight:400, color:'var(--text-faint)', textTransform:'none', fontSize:12, letterSpacing:0 }}>
              {members.length} {members.length === 1 ? 'person' : 'people'}
            </span></span>
            {team === '24/7 Core Operations' && !showArchive && (
              <button className="btn" style={{ fontSize:12, padding:'4px 12px' }} onClick={() => navigate('/work-schedule')}>🗓️ Work Schedule</button>
            )}
          </div>
          <div className="list">
            {members.map((p) => {
              const fc = getCountryCode(p.location)
              return (
                <div className="row-card" key={p.id} onClick={() => navigate(`/direct-reports/${p.id}`)} style={{ cursor:'pointer' }}>
                  <div className="row-main">
                    <Avatar photo={p.photo} name={p.name} size={38} />
                    <div>
                      <div className="row-title">{p.name}</div>
                      <div className="row-sub">
                        {p.role}
                        {p.location && <> · {p.location}{fc && <img src={flagUrl(fc)} alt={fc} style={{ width:20, height:15, objectFit:'cover', borderRadius:2, verticalAlign:'middle', marginLeft:4 }} />}</>}
                        {isArchived(p) && p.archivedAt && <> · archived {fmtArchivedAt(p.archivedAt)}</>}
                      </div>
                    </div>
                  </div>
                  <div className="row-actions" style={{ display:'flex', alignItems:'center', gap:10 }}>
                    {p.status === 'active' && (() => {
                      const last = lastOneOnOne(p, interviews)
                      const b = cadenceBadge(last)
                      return <span className={`badge ${b.cls}`} title={last ? `Last 1:1 on ${last.date}` : 'No 1:1 logged yet'}>{b.label}</span>
                    })()}
                    <StatusBadge status={p.status} />
                    {isArchived(p) ? (
                      <button className="btn" disabled={restoring === p.id} title="Move back to your current team, with all interviews"
                        onClick={(e) => { e.stopPropagation(); handleRestore(p) }}>{restoring === p.id ? 'Restoring…' : '♻️ Restore'}</button>
                    ) : (
                      <button className="btn primary btn-edit" style={{ fontSize:13, padding:'7px 14px' }} onClick={(e) => { e.stopPropagation(); setEditing({ ...p }) }}>Edit</button>
                    )}
                    <button className="btn ghost danger" onClick={(e) => { e.stopPropagation(); handleDelete(p.id) }}>{isArchived(p) ? 'Delete' : 'Remove'}</button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ))}

      {editing !== null && (
        <ReportForm key={editing.id||'new'} initial={editing} onCancel={() => setEditing(null)} onSave={handleSave} />
      )}
    </>
  )
}

/** Status badge shared with PersonDetail.jsx: green when active, neutral 🗄️ when archived, amber otherwise. */
export function StatusBadge({ status, style }) {
  if (isArchived({ status })) return <span className="badge" style={style}>🗄️ archived</span>
  return <span className={`badge ${status === 'active' ? 'good' : 'warn'}`} style={style}>{status}</span>
}

export function Avatar({ photo, name, size = 30 }) {
  const initials = (name||'?').split(' ').map((w) => w[0]).slice(0,2).join('').toUpperCase()
  if (photo) return <img src={photo} alt={name} style={{ width:size, height:size, borderRadius:'50%', objectFit:'cover', flexShrink:0, border:'1px solid var(--border)' }} />
  return (
    <div style={{ width:size, height:size, borderRadius:'50%', background:'var(--accent-soft)', color:'var(--accent)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:size*0.36, fontWeight:700, flexShrink:0, border:'1px solid var(--border)', userSelect:'none' }}>
      {initials}
    </div>
  )
}

function PhotoPicker({ value, onChange }) {
  const inputRef = useRef(null)
  const [processing, setProcessing] = useState(false)

  async function handleFile(e) {
    const file = e.target.files?.[0]; if (!file) return
    setProcessing(true)
    try { onChange(await resizeImage(file, 200, 0.82)) }
    catch { alert('Could not process image.') }
    finally { setProcessing(false); e.target.value = '' }
  }

  return (
    <div style={{ display:'flex', alignItems:'center', gap:16, marginBottom:18 }}>
      <div onClick={() => inputRef.current?.click()} style={{ width:72, height:72, borderRadius:'50%', overflow:'hidden', border:'2px dashed var(--border)', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', background:'var(--bg)', flexShrink:0 }}>
        {value ? <img src={value} alt="preview" style={{ width:'100%', height:'100%', objectFit:'cover' }} /> : <span style={{ fontSize:26, opacity:0.4 }}>📷</span>}
      </div>
      <div style={{ display:'flex', flexDirection:'column', gap:6 }}>
        <button type="button" className="btn" style={{ fontSize:12.5, padding:'6px 12px' }} onClick={() => inputRef.current?.click()} disabled={processing}>
          {processing ? 'Processing…' : value ? 'Change photo' : 'Upload photo'}
        </button>
        {value && <button type="button" className="btn ghost danger" style={{ fontSize:12.5, padding:'6px 12px' }} onClick={() => onChange('')}>Remove</button>}
        <span style={{ fontSize:11.5, color:'var(--text-faint)' }}>JPG, PNG, WebP — auto-cropped square</span>
      </div>
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" style={{ display:'none' }} onChange={handleFile} />
    </div>
  )
}

export function ReportForm({ initial, onCancel, onSave }) {
  const [form,   setForm]   = useState({ ...initial })
  const [bday,   setBday]   = useState(() => parseBirthday(initial.birthday) || { month:'', day:'', year:'' })
  const [saving, setSaving] = useState(false)
  const [error,  setError]  = useState('')
  const isNew = !initial.id

  function set(key, value) { setForm((f) => ({ ...f, [key]: value })) }
  function setBdayField(key, value) { setBday((b) => ({ ...b, [key]: value ? Number(value) : '' })) }

  async function submit(e) {
    e.preventDefault(); setSaving(true); setError('')
    const payload = syncArchivedAt({ ...form, birthday: formatBirthdayValue(bday) })
    try { await onSave(payload) }
    catch (err) { setError(err.message || 'Save failed.'); setSaving(false) }
  }

  return (
    <DraggableModal title={isNew ? 'Add direct report' : 'Edit direct report'} onClose={onCancel}>
      <form onSubmit={submit}>
        {error && <div style={{ color:'var(--bad)', fontSize:13, marginBottom:14, padding:'10px 12px', background:'rgba(217,113,106,0.1)', borderRadius:8 }}>⚠️ {error}</div>}
        <PhotoPicker value={form.photo} onChange={(v) => set('photo', v)} />
        <div className="field"><label>Full name</label><input required value={form.name} onChange={(e) => set('name', e.target.value)} /></div>
        <div className="field"><label>Role / title</label><input value={form.role} onChange={(e) => set('role', e.target.value)} /></div>
        <div className="field"><label>Team</label><input value={form.team} onChange={(e) => set('team', e.target.value)} /></div>
        <div className="field"><label>Email</label><input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} /></div>
        <div className="field"><label>Level / seniority</label><input value={form.level} onChange={(e) => set('level', e.target.value)} placeholder="e.g. Senior, L4, IC3" /></div>
        <div className="field"><label>Location</label><input value={form.location} onChange={(e) => set('location', e.target.value)} placeholder="e.g. Vienna, Austria" /></div>
        <div className="field"><label>Start date</label><input type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} /></div>
        <div className="field">
          <label>Birthday</label>
          <div style={{ display:'flex', gap:8 }}>
            <select value={bday.month} onChange={(e) => setBdayField('month', e.target.value)} style={{ flex:2 }}>
              <option value="">Month</option>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </select>
            <select value={bday.day} onChange={(e) => setBdayField('day', e.target.value)} style={{ flex:1 }}>
              <option value="">Day</option>
              {Array.from({ length:31 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <input type="number" placeholder="Year (optional)" value={bday.year}
              onChange={(e) => setBdayField('year', e.target.value)} style={{ flex:1 }} />
          </div>
          <span style={{ fontSize:11.5, color:'var(--text-faint)' }}>Year is optional — leave it blank if you don't know it.</span>
        </div>
        <div className="field">
          <label>Status</label>
          <select value={form.status} onChange={(e) => set('status', e.target.value)}>
            <option value="active">Active</option>
            <option value="leave">On leave</option>
            <option value="offboarding">Offboarding</option>
            <option value="archived">Archived</option>
          </select>
        </div>
        <div className="field"><label>Personal number</label><input value={form.personalNumber || ''} onChange={(e) => set('personalNumber', e.target.value)} placeholder="e.g. 104523" /></div>
        <div className="field"><label>Notes</label><textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Strengths, growth areas, context…" /></div>
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="submit" className="btn primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </DraggableModal>
  )
}
