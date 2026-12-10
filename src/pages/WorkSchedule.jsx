import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { directReportsStore, schedulesStore } from '../lib/dataStore'
import { Avatar } from './DirectReports.jsx'
import { CENTERS, getCenter, generateSchedule, computeWorkHistory, weekStart, SHIFT_HOURS, MAX_WEEKLY_HOURS, centerHours, centerHoursForMonth,
  SCHEDULE_TEAM, scheduleMembers, defaultScheduleSelection, STANDARD_DAYS, regularWeek, nominalDays,
  OVERTIME_RULES, quarterMonths, quarterLabel, isWorked } from '../lib/scheduleGenerator.js'
import { downloadScheduleExcel, buildScheduleExcelFile, scheduleFileName, downloadOvertimeExcel } from '../lib/scheduleExcel.js'
import { uploadFileToSharePoint, checkMembersAccess, findSharePointFile, syncOnDutyCalendar } from '../lib/msGraph.js'
import { buildOnDutyEntries, calendarMarker } from '../lib/onDutyCalendar.js'
import { getDaysInMonth, isWeekend, getHoliday } from '../lib/holidays.js'
import { flagUrl } from '../lib/locationFlag.js'
import { isBirthdayOn } from '../lib/birthdays.js'
import { isArchived } from '../lib/archive.js'
import { sendScheduleEmailNow, SCHEDULE_ACTIONS_URL } from '../lib/githubActions.js'
import { DraggableModal } from '../components/DraggableModal.jsx'
import { leaveOn, leaveMap, leaveType, leaveList, addLeave, removeLeaveDay, nextDate, LEAVE_TYPES } from '../lib/leave.js'
import { fmtLeaveRange, blockedMessage, LeaveSavedModal } from '../components/LeaveEditor.jsx'
import { dutyConflicts } from '../lib/leaveCoverage.js'

// "Upload to SharePoint" target: this site's default document library (Shared Documents) → "Work schedule" folder.
const SHAREPOINT_SITE   = 'https://ul.sharepoint.com/sites/GRPGlobal247CoreOperations'
const SHAREPOINT_FOLDER = 'Work schedule'
// The team's On-duty calendar page on that site; its calendar is updated on every upload too.
const ONDUTY_CALENDAR_PAGE = 'On-Duty-Calendar.aspx'

// ── Helpers ──────────────────────────────────────────────────────────────────
// dateStr is a plain 'YYYY-MM-DD' calendar date with no timezone of its own.
// `new Date(dateStr)` parses it as UTC midnight, so every read-back below
// passes timeZone:'UTC' (or avoids Date entirely) rather than using the
// browser's local getters/formatting — otherwise the displayed day can shift
// by one depending on the viewer's UTC offset.
function fmtDate(dateStr) {
  const d = new Date(dateStr)
  return d.toLocaleDateString('en-GB', { weekday:'short', day:'numeric', month:'short', timeZone:'UTC' })
}
function fmtDay(dateStr) {
  return Number(dateStr.split('-')[2])
}
// Day tile label in the calendar: "12 December"
function fmtDayMonth(dateStr) {
  const month = new Date(dateStr).toLocaleDateString('en-GB', { month:'long', timeZone:'UTC' })
  return `${fmtDay(dateStr)} ${month}`
}
function fmtWeekday(dateStr) {
  return new Date(dateStr).toLocaleDateString('en-GB', { weekday:'short', timeZone:'UTC' })
}
function prevMonth(ym) {
  const [y, m] = ym.split('-').map(Number)
  return m === 1 ? `${y-1}-12` : `${y}-${String(m-1).padStart(2,'0')}`
}
function nextMonth(ym) {
  const [y, m] = ym.split('-').map(Number)
  return m === 12 ? `${y+1}-01` : `${y}-${String(m+1).padStart(2,'0')}`
}
function todayMonth() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`
}
// The viewer's local date as 'YYYY-MM-DD' (local getters, like todayMonth — not toISOString()).
function todayDate() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
}

// ── Main page ─────────────────────────────────────────────────────────────────
export default function WorkSchedule() {
  // Opened from the vacation confirmation (LeaveSavedModal): { month, uploadReminder } in the route state.
  const location = useLocation()
  const navigate = useNavigate()
  const navState = location.state || {}
  const navMonth = /^\d{4}-\d{2}$/.test(navState.month || '') ? navState.month : null
  const [month,       setMonth]       = useState(navMonth || todayMonth())
  // "Upload the changed schedule to SharePoint" banner after leave took someone off their duty days.
  const [uploadReminder, setUploadReminder] = useState(() => navMonth && navState.uploadReminder
    ? { month: navMonth, text: navState.uploadReminder } : null)
  const [leaveDone,   setLeaveDone]   = useState(null)  // LeaveSavedModal after 🌴/🤒 in ShiftModal
  const [allPeople,   setAllPeople]   = useState([])  // every direct report; the schedule's own are `people` below
  const [schedule,    setSchedule]    = useState(null)  // { id, month, assignments, fairnessSnapshot }
  const [loading,     setLoading]     = useState(true)
  const [saving,      setSaving]      = useState(false)
  const [generating,  setGenerating]  = useState(false)
  const [activeCenter,setActiveCenter]= useState(CENTERS[0].id)
  const [error,       setError]       = useState('')
  const [autoSaved,   setAutoSaved]   = useState('')  // '' | 'saving' | 'saved'
  const autoSaveTimer = useRef(null)
  const lastSaved     = useRef(null)  // the schedule object as loaded/last saved — auto-save skips it
  const pendingSave   = useRef(null)  // an edited schedule waiting for its auto-save
  const [dragSrc,     setDragSrc]     = useState(null)  // { date, center }
  const [commentModal,setCommentModal]= useState(null)  // { date, center, text }
  const [shiftModal,  setShiftModal]  = useState(null)  // { date, center, personId } — click-to-swap/remove
  const [exportingExcel, setExportingExcel] = useState(false)
  const [exportingOt,  setExportingOt]  = useState(false)
  const [sendingEmail, setSendingEmail] = useState(false)
  const [uploadingSp, setUploadingSp] = useState(false)
  const [replaceAsk,  setReplaceAsk]  = useState(null)  // existing SharePoint file → "Replace it?" modal
  const [quarterOther, setQuarterOther] = useState([]) // the quarter's other saved months (Bangalore overtime)
  const [adjacent,    setAdjacent]    = useState([])    // last + next month's assignments (boundary weeks)
  const [personStats, setPersonStats] = useState(null)  // employee stats modal: { person, schedules } (schedules null = loading)
  const [overview,    setOverview]    = useState(null)  // "Overview" modal: { schedules } (null = closed, schedules null = loading)
  const [picker,      setPicker]      = useState(null)  // "Select employees" step before generating: { initial: [ids], scope }
  const [scopePick,   setScopePick]   = useState(false) // "Regenerate which center?" step (only when a schedule exists)
  const [teamsPost,   setTeamsPost]   = useState(null)  // after an upload: { text, html, webUrl, name, replaced, access, copied }
  const [toast, setToast] = useState(null)  // { msg, href?, linkLabel?, tone?: 'warn' }

  function showToast(msg, opts) {
    setToast({ msg, ...opts })
    setTimeout(() => setToast(null), opts?.tone === 'warn' ? 15000 : opts?.href ? 9000 : 4000)
  }

  // Auto-save 1.5s after an edit in the calendar. Opening a month (load), generating and the manual
  // Save store the schedule themselves and mark it in lastSaved, so they don't trigger a second write.
  // Every edit builds a new schedule object, so "not the one last saved" = "changed".
  useEffect(() => {
    if (!schedule || schedule === lastSaved.current) return
    pendingSave.current = schedule
    clearTimeout(autoSaveTimer.current)
    setAutoSaved('saving')
    autoSaveTimer.current = setTimeout(flushAutoSave, 1500)
    return () => clearTimeout(autoSaveTimer.current)
  }, [schedule])

  async function flushAutoSave() {
    const s = pendingSave.current
    if (!s) return
    pendingSave.current = null
    clearTimeout(autoSaveTimer.current)
    try {
      await schedulesStore.upsert(s)
      lastSaved.current = s
      setAutoSaved('saved')
      setTimeout(() => setAutoSaved(''), 2500)
    } catch (e) { setAutoSaved(''); setError(`Auto-save failed: ${e.message}`) }
  }

  async function load() {
    setLoading(true); setError('')
    try {
      await flushAutoSave()  // an edit still waiting when the month changed is saved, not dropped
      setAllPeople(await directReportsStore.list())

      // Load schedule for this month (+ the months before/after, for weeks that run across)
      const schedules = await schedulesStore.list()
      const found = schedules.find((s) => s.month === month)
      lastSaved.current = found || null
      setSchedule(found || null)
      const qMonths = quarterMonths(month)
      setQuarterOther(schedules.filter((s) => s.month !== month && qMonths.includes(s.month)).flatMap((s) => s.assignments || []))
      setAdjacent(schedules.filter((s) => s.month === prevMonth(month) || s.month === nextMonth(month))
        .flatMap((s) => s.assignments || []))
    } catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }

  useEffect(() => { load() }, [month])
  useEffect(() => {
    if (location.state) navigate(location.pathname, { replace: true, state: null })
  }, [])

  // ── Auto-generate ────────────────────────────────────────────────────────
  // Step 0 (regenerate only, on request): which center — one of CENTERS or 'all' (RegenerateScopeModal).
  // A first generation always covers every center.
  function handleGenerate() {
    setError('')
    if (schedule) setScopePick(true)
    else openPicker('all')
  }

  // Step 1: pick who's on this month's schedule (SchedulePeopleModal), preselected from this month's
  // schedule when regenerating, else last month's (see defaultScheduleSelection) — limited to `scope`'s
  // people when regenerating a single center.
  async function openPicker(scope) {
    setScopePick(false); setError('')
    try {
      const schedules = await schedulesStore.list()
      const ref = schedule || schedules.find((s) => s.month === prevMonth(month))
      const initial = defaultScheduleSelection(allPeople, ref)
        .filter((id) => scope === 'all' || getCenter(allPeople.find((p) => p.id === id) || {}) === scope)
      setPicker({ initial, scope })
    } catch (e) { setError(e.message) }
  }

  // Step 2: generate for the ticked people. The choice is saved on the schedule (memberIds), and
  // the unticked ones (excludedIds) so next month starts from the same choice.
  // scope = a center id: only that center's shifts, balances and member choice are replaced; every
  // other center keeps its assignments exactly as they are on screen, manual changes included.
  // (The generator plans each center on its own, so this is the same result as a full run there.)
  async function generateFor(memberIds, scope = 'all') {
    setPicker(null)
    setGenerating(true); setError('')
    // The merged record below is built from the on-screen schedule, so a pending auto-save is
    // already in it; drop the timer so it can't later write the older version over this one.
    clearTimeout(autoSaveTimer.current); pendingSave.current = null; setAutoSaved('')
    try {
      // Every saved schedule = everyone's work history (the generator only uses months before this one)
      const schedules = await schedulesStore.list()
      const prev = schedules.find((s) => s.month === prevMonth(month))
      const fairness = prev?.fairnessSnapshot || {}

      const chosen = new Set(memberIds)
      const members = allPeople.filter((p) => chosen.has(p.id))
      // Last month's shifts let the 40h/week cap see weeks that straddle the month boundary.
      const { assignments, fairnessSnapshot, balances } =
        generateSchedule(month, members, fairness, prev?.assignments || [], schedules, allPeople)
      let record
      if (scope === 'all' || !schedule) {
        record = {
          id:                `schedule-${month}`,
          month,
          assignments,
          fairnessSnapshot,
          balances,
          memberIds:         members.map((p) => p.id),
          excludedIds:       candidates.filter((p) => !chosen.has(p.id)).map((p) => p.id),
        }
      } else {
        const inScope = (p) => !!p && getCenter(p) === scope
        const otherIds = (ids) => (ids || []).filter((id) => !inScope(allPeople.find((p) => p.id === id)))
        // Schedules saved before memberIds existed meant "the whole 24/7 team" (scheduleMembers).
        const baseMembers = Array.isArray(schedule.memberIds) ? schedule.memberIds : scheduleMembers(allPeople, schedule).map((p) => p.id)
        record = {
          ...schedule,
          assignments: [
            ...schedule.assignments.filter((a) => a.center !== scope),
            ...assignments.filter((a) => a.center === scope),
          ],
          balances: {
            ...Object.fromEntries(Object.entries(schedule.balances || {}).filter(([, b]) => b?.center !== scope)),
            ...balances,
          },
          fairnessSnapshot: { ...(schedule.fairnessSnapshot || {}), ...fairnessSnapshot },
          memberIds:   [...otherIds(baseMembers), ...members.map((p) => p.id)],
          excludedIds: [...otherIds(schedule.excludedIds), ...candidates.filter((p) => inScope(p) && !chosen.has(p.id)).map((p) => p.id)],
        }
      }
      await schedulesStore.upsert(record)
      lastSaved.current = record
      setSchedule(record)
    } catch (e) { setError(e.message) }
    finally { setGenerating(false) }
  }

  // ── Save ─────────────────────────────────────────────────────────────────
  async function handleSave() {
    if (!schedule) return
    setSaving(true); setError('')
    clearTimeout(autoSaveTimer.current); pendingSave.current = null; setAutoSaved('')
    try { await schedulesStore.upsert(schedule); lastSaved.current = schedule }
    catch (e) { setError(e.message) }
    finally { setSaving(false) }
  }

  // ── Drag & drop ──────────────────────────────────────────────────────────
  function onDragStart(date, center, personId) { setDragSrc({ date, center, personId }) }

  function onDrop(tgtDate, tgtCenter) {
    if (!dragSrc || !schedule) return
    if (dragSrc.date === tgtDate && dragSrc.center === tgtCenter) { setDragSrc(null); return }

    setSchedule((prev) => {
      const next = prev.assignments.map((a) => {
        // Move the dragged person to the new date
        if (a.date === dragSrc.date && a.center === dragSrc.center && a.personId === dragSrc.personId) {
          const we = isWeekend(tgtDate)
          const hol = getHoliday(tgtDate, CENTERS.find(c=>c.id===tgtCenter)?.country||'')
          return { ...a, date: tgtDate, center: tgtCenter, isWeekend: we, isHoliday: !!hol, holidayName: hol||'', dayOffGranted: we || !!hol }
        }
        return a
      })
      return { ...prev, assignments: next }
    })
    setDragSrc(null)
  }

  // ── Comment ──────────────────────────────────────────────────────────────
  function clearAssignment(date, center, personId) {
    setSchedule((prev) => ({
      ...prev,
      assignments: prev.assignments.map((a) =>
        a.date === date && a.center === center && a.personId === personId
          ? { ...a, cleared: true, noShow: false }
          : a
      ),
    }))
  }

  function restoreAssignment(date, center, personId) {
    setSchedule((prev) => ({
      ...prev,
      assignments: prev.assignments.map((a) =>
        a.date === date && a.center === center && a.personId === personId
          ? { ...a, cleared: false }
          : a
      ),
    }))
  }

  // No-show: the person was scheduled but didn't turn up. The shift stays on the calendar (marked),
  // but it isn't a worked day anywhere (hours, history, overtime, exports) and no leave is recorded.
  function setNoShow(date, center, personId, noShow) {
    setSchedule((prev) => ({
      ...prev,
      assignments: prev.assignments.map((a) =>
        a.date === date && a.center === center && a.personId === personId
          ? { ...a, noShow, cleared: false }
          : a
      ),
    }))
  }

  // Replace one person's shift with another person (same date + center). Any *cleared* entry the
  // replacement already had on that day is dropped, so they don't end up listed twice.
  function swapAssignment(date, center, fromId, toPerson) {
    setSchedule((prev) => ({
      ...prev,
      assignments: prev.assignments
        .filter((a) => !(a.date === date && a.center === center && a.personId === toPerson.id && a.cleared))
        .map((a) =>
          a.date === date && a.center === center && a.personId === fromId
            ? { ...a, personId: toPerson.id, personName: toPerson.name, cleared: false, noShow: false }
            : a
        ),
    }))
  }

  // Add a person to a day (empty day, or an extra person on a short-staffed one). Same fields
  // the generator's makeAssignment writes; drops any cleared entry they had that day.
  function addAssignment(date, center, person) {
    const hol = getHoliday(date, CENTERS.find((x) => x.id === center)?.country || '')
    const we  = isWeekend(date)
    setSchedule((prev) => ({
      ...prev,
      assignments: [
        ...prev.assignments.filter((a) => !(a.date === date && a.center === center && a.personId === person.id && a.cleared)),
        { date, center, personId: person.id, personName: person.name, isWeekend: we, isHoliday: !!hol,
          holidayName: hol || '', dayOffGranted: we || !!hol, cleared: false, comment: '' },
      ],
    }))
  }

  // ── Leave (vacation / sick) ──────────────────────────────────────────────
  // Leave lives on the direct report (`leave`, see leave.js), so it's saved straight away and also
  // shows in their profile. Marking a shift as leave removes the shift (restorable with ↩).
  const [leaveSaving, setLeaveSaving] = useState(false)
  async function savePersonLeave(personId, nextLeave) {
    const person = allPeople.find((p) => p.id === personId)
    if (!person) return false
    setLeaveSaving(true); setError('')
    try {
      const saved = await directReportsStore.upsert({ ...person, leave: nextLeave })
      setAllPeople((list) => list.map((p) => p.id === personId ? saved : p))
      return true
    } catch (e) { setError(e.message); return false }
    finally { setLeaveSaving(false) }
  }
  async function markLeave(date, center, personId, type) {
    const person = allPeople.find((p) => p.id === personId)
    if (!person) return false
    clearAssignment(date, center, personId)
    return savePersonLeave(personId, addLeave(person, { from: date, to: date, type }))
  }
  // ShiftModal's 🌴 / 🤒: vacation needs someone else on duty that day (leaveCoverage.js), else the
  // modal stays open with the error. Otherwise the shift is cleared, the leave saved, and
  // LeaveSavedModal confirms it with the reminder to upload the new schedule to SharePoint.
  async function requestLeave(m, type) {
    const person = allPeople.find((p) => p.id === m.personId)
    if (!person || !schedule) return
    const conflicts = dutyConflicts(person, [{ date: m.date, type }], [schedule], allPeople)
      .filter((c) => c.center === m.center)
    const blocked = conflicts.filter((c) => c.blocked)
    if (blocked.length) { setShiftModal({ ...m, error: blockedMessage(person, blocked) }); return }
    setShiftModal(null)
    if (!(await markLeave(m.date, m.center, m.personId, type))) return
    setUploadReminder({ month, text: `${leaveType(type).label.toLowerCase()} for ${person.name}` })
    setLeaveDone({ person, added: [{ date: m.date, type }], conflicts })
  }
  async function unmarkLeaveDay(date, personId) {
    const person = allPeople.find((p) => p.id === personId)
    if (person) await savePersonLeave(personId, removeLeaveDay(person, date))
  }

  function openComment(date, center, personId) {
    const a = schedule?.assignments.find((x) => x.date === date && x.center === center && x.personId === personId)
    setCommentModal({ date, center, personId, text: a?.comment || '' })
  }

  function saveComment() {
    if (!commentModal) return
    setSchedule((prev) => ({
      ...prev,
      assignments: prev.assignments.map((a) =>
        a.date === commentModal.date && a.center === commentModal.center && a.personId === commentModal.personId
          ? { ...a, comment: commentModal.text }
          : a
      ),
    }))
    setCommentModal(null)
  }

  // ── Delete schedule ──────────────────────────────────────────────────────
  async function handleDelete() {
    if (!schedule) return
    if (!confirm(`Delete the schedule for ${month}? This cannot be undone.`)) return
    setSaving(true); setError('')
    try {
      clearTimeout(autoSaveTimer.current); pendingSave.current = null; setAutoSaved('')
      await schedulesStore.remove(schedule.id)
      lastSaved.current = null
      setSchedule(null)
    } catch (e) { setError(e.message) }
    finally { setSaving(false) }
  }

  // ── Print / PDF ───────────────────────────────────────────────────────────
  function handlePrint() { window.print() }

  // ── Excel export ─────────────────────────────────────────────────────────
  // Worked days / weekends / holidays per person: this month and all saved months up to it.
  async function openOverview() {
    setOverview({ schedules: null })
    try { setOverview({ schedules: await schedulesStore.list() }) }
    catch (e) { setOverview(null); setError(e.message) }
  }

  // Employee stats (click a stat chip): needs every saved schedule for the year/all-time columns.
  async function openPersonStats(person) {
    setPersonStats({ person, schedules: null })
    try { const schedules = await schedulesStore.list(); setPersonStats((cur) => cur?.person.id === person.id ? { person, schedules } : cur) }
    catch (e) { setPersonStats(null); setError(e.message) }
  }

  async function handleExportExcel() {
    setExportingExcel(true); setError('')
    try { await downloadScheduleExcel(month, people, schedule) }
    catch (e) { setError(e.message) }
    finally { setExportingExcel(false) }
  }

  // "Overtime holidays": everyone who worked a national holiday this month (on-screen schedule,
  // unsaved edits included), one sheet per center, ID = the profile's personal number.
  async function handleExportOvertime() {
    setExportingOt(true); setError('')
    try {
      const res = await downloadOvertimeExcel(month, schedule, allPeople)
      const base = res.count ? `🏖️ Overtime holidays: ${res.count} holiday shift${res.count === 1 ? '' : 's'} exported.` : '🏖️ No shifts on national holidays this month — file has empty sheets.'
      res.missingId.length ? showToast(`${base} ⚠ No personal number in profile: ${res.missingId.join(', ')}`, { tone: 'warn' }) : showToast(base)
    } catch (e) { setError(e.message) }
    finally { setExportingOt(false) }
  }

  // ── Send via Email ───────────────────────────────────────────────────────
  // Fires schedule-email.yml (GitHub Actions), which rebuilds the same PDF +
  // Excel server-side (from the saved schedule) and emails both as attachments
  // via Resend — the actual send always happens server-side so no mail key
  // ships in the browser bundle. See src/lib/githubActions.js.
  async function handleSendEmail() {
    setSendingEmail(true); setError('')
    try {
      await sendScheduleEmailNow(month)
      showToast(`📧 Schedule email for ${month} queued — check your inbox in a minute.`, { href: SCHEDULE_ACTIONS_URL, linkLabel: 'View run →' })
    } catch (e) { setError(e.message) }
    finally { setSendingEmail(false) }
  }

  // ── Upload to SharePoint ─────────────────────────────────────────────────
  // Builds the same .xlsx as "Export Excel" and PUTs it into the 24/7 site's Shared Documents
  // via Microsoft Graph (token from the Settings page). Re-uploading a month replaces the file;
  // SharePoint keeps the previous one in its version history.
  // If that month's file is already on SharePoint, ask before replacing it (ReplaceScheduleModal);
  // otherwise upload straight away.
  async function handleUploadSharePoint() {
    setUploadingSp(true); setError(''); setToast(null)
    try {
      const existing = await findSharePointFile({ siteUrl: SHAREPOINT_SITE, folder: SHAREPOINT_FOLDER, filename: scheduleFileName(month) })
      if (existing) { setReplaceAsk(existing); return }
      await uploadToSharePoint()
    } catch (e) { setError(e.message) }
    finally { setUploadingSp(false) }
  }

  async function confirmReplace() {
    setReplaceAsk(null); setUploadingSp(true); setError('')
    try { await uploadToSharePoint() }
    catch (e) { setError(e.message) }
    finally { setUploadingSp(false) }
  }

  async function uploadToSharePoint() {
    const { buffer, filename, mimeType } = await buildScheduleExcelFile(month, people, schedule)
    const res = await uploadFileToSharePoint({ siteUrl: SHAREPOINT_SITE, folder: SHAREPOINT_FOLDER, filename, data: buffer, contentType: mimeType })
    // Members should only be able to view: that comes from the folder's own permissions (one-time
    // setup, see INSTALLATION.md) — here we just verify it and warn if it isn't so.
    const access = await checkMembersAccess(res)
    // On-duty calendar: sync this month's PeopleOS entries (one per center per day), changing only
    // the days that differ. Never fails
    // the upload — the result (or the reason it didn't work) is shown in the Teams modal.
    let calendar
    try {
      const entries = buildOnDutyEntries(month, schedule)
      calendar = { ok: true, ...(await syncOnDutyCalendar({ siteUrl: SHAREPOINT_SITE, pageName: ONDUTY_CALENDAR_PAGE, month, marker: calendarMarker(month), entries })) }
    } catch (e) { calendar = { ok: false, error: e.message } }
    // Ready-to-paste Teams announcement → clipboard. Copying can be refused this long after the
    // click (Safari/iOS especially); the "Share in Teams" modal then offers a Copy button.
    const msg = teamsMessage(month, res, calendar.ok && calendar.failed === 0)
    const copied = await copyRichText(msg.html, msg.text)
    setTeamsPost({ ...msg, webUrl: res.webUrl, name: res.name, replaced: res.replaced, access: access.status, calendar, copied })
    setUploadReminder((r) => r?.month === month ? null : r)  // uploaded: the reminder is done
  }

  // ── Derived data ─────────────────────────────────────────────────────────
  const days = useMemo(() => getDaysInMonth(month), [month])

  // Current week (Mon–Sun around the viewer's today), framed in the calendar like the Overview's
  // "this month". Grid mode: header = row 1, then one row per week after the leading blanks; list
  // mode (one column, headers/blanks hidden): one row per day. Null when this month has none of it.
  const [today, setToday] = useState(todayDate)
  useEffect(() => {
    const t = setInterval(() => setToday(todayDate()), 60000)  // move on at midnight if left open
    return () => clearInterval(t)
  }, [])
  const curWeek = useMemo(() => {
    const mon = weekStart(today)
    const idx = days.flatMap((d, i) => (weekStart(d) === mon ? [i] : []))
    if (!idx.length) return null
    const pos = (new Date(days[0]).getUTCDay() + 6) % 7 + idx[0]  // grid position of its first day
    const col = pos % 7 + 1
    return {
      dates: new Set(idx.map((i) => days[i])),
      style: {
        // explicit span: an absolutely positioned grid item's missing end line means "container edge"
        '--cw-grid-row': `${2 + Math.floor(pos / 7)} / span 1`,
        '--cw-grid-col': `${col} / ${col + idx.length}`,
        '--cw-list-row': `${idx[0] + 1} / span ${idx.length}`,
      },
    }
  }, [days, today])

  // Who's on this month's schedule (picked when it was generated), and who could be picked.
  const people = useMemo(() => scheduleMembers(allPeople, schedule), [allPeople, schedule])
  // Who can be picked for a new schedule. Archived people (lib/archive.js) never are; past schedules
  // still show them (`people` above comes from the schedule's own memberIds).
  const candidates = useMemo(() => allPeople.filter((p) => getCenter(p) && !isArchived(p)), [allPeople])
  const peopleById = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p])), [people])
  const centerPeople = useMemo(() => {
    const map = {}
    for (const c of CENTERS) map[c.id] = people.filter((p) => getCenter(p) === c.id)
    return map
  }, [people])

  const assignmentMap = useMemo(() => {
    const m = {}
    for (const a of (schedule?.assignments || [])) {
      const key = `${a.date}|${a.center}`
      if (!m[key]) m[key] = []
      m[key].push(a)
    }
    return m
  }, [schedule])

  // Leave this month: `${date}|${center}` → [{ person, entry }], and leave weekdays per person
  // (those count as worked, like in the generator).
  const leaveInfo = useMemo(() => {
    const byDay = {}, workdays = {}
    for (const p of people) {
      const c = CENTERS.find((x) => x.id === getCenter(p))
      if (!c) continue
      for (const [d, entry] of Object.entries(leaveMap(p, days))) {
        (byDay[`${d}|${c.id}`] ||= []).push({ person: p, entry })
        if (!isWeekend(d) && !getHoliday(d, c.country)) workdays[p.id] = (workdays[p.id] || 0) + 1
      }
    }
    return { byDay, workdays }
  }, [people, days])

  // Weekly hours per person vs their regular week (40h − holidays − leave), including the parts of
  // boundary weeks that fall in the previous/next month.
  const weekRows = useMemo(() => {
    const all = [...(schedule?.assignments || []), ...adjacent]
    return Object.fromEntries(people.map((p) => [p.id, personWeekRows(p, all, month)]))
  }, [schedule, adjacent, people, month])

  // 24/7 coverage: days with nobody, per center that has people on this schedule.
  const coverageGaps = useMemo(() => {
    if (!schedule) return []
    return CENTERS.filter((c) => (centerPeople[c.id] || []).length).map((c) => ({
      center: c,
      days: days.filter((d) => !(assignmentMap[`${d}|${c.id}`] || []).some(isWorked)),
    })).filter((g) => g.days.length)
  }, [schedule, centerPeople, days, assignmentMap])

  // Overtime limits (OVERTIME_RULES): Bangalore = weekend/holiday shifts per calendar quarter (this
  // month on screen + the quarter's other saved months); Warsaw = hours above the regular week.
  const quarterOt = useMemo(() => {
    const out = {}
    const all = [...(schedule?.assignments || []), ...quarterOther]
    for (const p of people) {
      const c = CENTERS.find((x) => x.id === getCenter(p))
      const rule = c && OVERTIME_RULES[c.id]
      if (rule?.kind !== 'special') continue
      const shifts = all.filter((a) => isWorked(a) && a.personId === p.id && a.center === c.id
        && (isWeekend(a.date) || getHoliday(a.date, c.country))).length
      out[p.id] = { hours: shifts * SHIFT_HOURS, max: rule.maxHours, shifts }
    }
    return out
  }, [schedule, quarterOther, people])

  const overtimeBreaches = useMemo(() => {
    if (!schedule) return []
    const list = []
    for (const p of people) {
      const q = quarterOt[p.id]
      if (q && q.hours > q.max) list.push({ person: p, text: `${q.hours}h overtime in ${quarterLabel(month)} (max ${q.max}h)` })
      for (const r of weekRows[p.id] || []) {
        if (r.overOt) list.push({ person: p, text: `+${r.hours - r.regular}h overtime in the week of ${fmtShort(r.monday)} (max ${r.otLimit}h)` })
      }
    }
    return list
  }, [schedule, people, quarterOt, weekRows, month])

  // Summary stats per person for this month
  const stats = useMemo(() => {
    const s = {}
    for (const a of (schedule?.assignments || [])) {
      if (a.cleared) continue
      if (!s[a.personId]) s[a.personId] = { total:0, weekend:0, holiday:0, noShows:0, weeks:{} }
      if (a.noShow) { s[a.personId].noShows++; continue } // not worked
      s[a.personId].total++
      const w = weekStart(a.date)
      s[a.personId].weeks[w] = (s[a.personId].weeks[w] || 0) + 1
      // From the date, not the stored isWeekend/isHoliday flags: those are stale after a
      // drag-and-drop move or a holiday added to the table after the schedule was generated.
      if (isWeekend(a.date)) s[a.personId].weekend++
      if (getHoliday(a.date, CENTERS.find((x) => x.id === a.center)?.country || '')) s[a.personId].holiday++
    }
    return s
  }, [schedule])

  // ── Render ────────────────────────────────────────────────────────────────
  const center = CENTERS.find((c) => c.id === activeCenter)

  return (
    <div className="work-schedule-page">
      {/* ── Header ── */}
      <div className="page-header no-print">
        <h1>Work Schedule — {SCHEDULE_TEAM}</h1>
        <p>Monthly scheduling for all OPS centers. Click a name to swap or remove, click an empty day or + to assign, drag to move, click 💬 to comment.</p>
      </div>

      {/* ── Controls ── */}
      <div className="ws-controls no-print">
        <div style={{ display:'flex', alignItems:'center', gap:10 }}>
          <button className="btn ghost" onClick={() => setMonth(prevMonth(month))}>‹</button>
          <span style={{ fontWeight:600, fontSize:15, minWidth:90, textAlign:'center' }}>
            {new Date(month+'-01').toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'})}
          </span>
          <button className="btn ghost" onClick={() => setMonth(nextMonth(month))}>›</button>
          <button className="btn ghost" onClick={() => setMonth(todayMonth())} style={{ fontSize:12 }}>Today</button>
        </div>
        <div style={{ display:'flex', gap:8 }}>
          {error && <span style={{ color:'var(--bad)', fontSize:13, alignSelf:'center' }}>⚠️ {error}</span>}
          {schedule ? (
            <ScheduleActionsMenu busy={generating || exportingExcel || sendingEmail}
              label={generating ? '⏳ Generating…' : exportingExcel ? '⏳ Exporting…' : sendingEmail ? '⏳ Queuing…' : '⚙️ Schedule Action'}
              items={[
                { key: 'regen', label: '↻ Regenerate Schedule', onClick: handleGenerate, disabled: generating || loading || candidates.length===0 },
                { key: 'delete', label: '🗑️ Delete Schedule', onClick: handleDelete, disabled: saving, danger: true },
                { key: 'print', label: '🖨️ Print PDF', onClick: handlePrint },
                { key: 'excel', label: '📊 Export Excel', onClick: handleExportExcel, disabled: exportingExcel },
                { key: 'email', label: '📧 Email Schedule', onClick: handleSendEmail, disabled: sendingEmail,
                  title: `Email the ${month} schedule (PDF + Excel) — recipient set by SCHEDULE_EMAIL_TO in schedule-email.yml` },
              ]} />
          ) : (
            <button className="btn" onClick={handleGenerate} disabled={generating || loading || candidates.length===0}
              style={{ fontSize:13 }}>
              {generating ? '⏳ Generating…' : '✦ Generate schedule'}
            </button>
          )}
          {schedule && (
            <div style={{ display:'flex', alignItems:'center', gap:8 }}>
              {autoSaved === 'saving' && <span style={{ fontSize:12, color:'var(--text-faint)' }}>⏳ Auto-saving…</span>}
              {autoSaved === 'saved'  && <span style={{ fontSize:12, color:'var(--good)' }}>✓ Auto-saved</span>}
              <button className="btn primary" onClick={handleSave} disabled={saving} style={{ fontSize:13 }}>
                {saving ? 'Saving…' : '💾 Save'}
              </button>
            </div>
          )}
          {schedule && (
            <button className="btn" onClick={handleExportOvertime} disabled={exportingOt} style={{ fontSize:13 }}
              title="Excel overtime request: everyone who worked a national holiday this month, one sheet per center">
              {exportingOt ? '⏳ Exporting…' : '🏖️ Overtime holidays'}
            </button>
          )}
          {schedule && (
            <button className="btn" onClick={openOverview} style={{ fontSize:13 }}
              title="Worked days, weekends and holidays per person: this month and in total">
              📈 Overview
            </button>
          )}
          {schedule && (
            <button className="btn" onClick={handleUploadSharePoint} disabled={uploadingSp} style={{ fontSize:13 }}
              title="Upload this month's Excel file to the 24/7 Core Operations SharePoint (Shared Documents › Work schedule)">
              {uploadingSp ? '⏳ Uploading…' : '☁️ Upload to SharePoint'}
            </button>
          )}
        </div>
      </div>

      {uploadReminder?.month === month && schedule && !loading && (
        <div className="app-banner warn no-print">
          <span>☁️ <strong>Schedule changed</strong> ({uploadReminder.text}). Upload the new schedule to our SharePoint site so the team sees it.</span>
          <span style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
            <button className="btn primary" onClick={handleUploadSharePoint} disabled={uploadingSp}>
              {uploadingSp ? '⏳ Uploading…' : '☁️ Upload to SharePoint'}
            </button>
            <button className="btn ghost" onClick={() => setUploadReminder(null)}>Dismiss</button>
          </span>
        </div>
      )}

      {loading && <div className="empty-state">Loading…</div>}
      {!loading && candidates.length === 0 && (
        <div className="empty-state">
          <div className="icon">👥</div>
          No direct reports at a support center yet. Set their location to Bangalore, Warsaw or Mexico City
          (and their team to "{SCHEDULE_TEAM}" to have them preselected).
        </div>
      )}
      {!loading && candidates.length > 0 && !schedule && (
        <div className="empty-state">
          <div className="icon">📅</div>
          No schedule for this month yet. Click "✦ Generate schedule" to create one automatically.
        </div>
      )}

      {schedule && (
        <>
          {overtimeBreaches.length > 0 && (
            <CollapsibleBanner id="overtime" title="⚠ Overtime limit exceeded"
              summary={`${overtimeBreaches.length} ${overtimeBreaches.length === 1 ? 'issue' : 'issues'}`}>
              <div>The generator only does this when nobody else can cover the day; manual changes can too:</div>
              {overtimeBreaches.map((b, i) => (
                <div key={i}><strong style={{ color: 'var(--text)' }}>{b.person.name}</strong> ({getCenter(b.person)}): {b.text}</div>
              ))}
              <div className="ws-gap-hint">Swap one of their weekend/holiday or extra shifts to a colleague with time left.</div>
            </CollapsibleBanner>
          )}

          {coverageGaps.length > 0 && (
            <CollapsibleBanner id="gaps" title="⚠ No one on duty"
              summary={(() => { const n = coverageGaps.reduce((t, g) => t + g.days.length, 0); return `${n} ${n === 1 ? 'day' : 'days'} · ${coverageGaps.map((g) => g.center.id).join(', ')}` })()}>
              <div>24/7 coverage needs at least 1 person every day:</div>
              {coverageGaps.map((g) => (
                <div key={g.center.id}>
                  <button type="button" className="ws-gap-center" onClick={() => setActiveCenter(g.center.id)}>
                    <img className="ws-tab-flag" src={flagUrl(g.center.country)} alt={g.center.country} /> {g.center.id}
                  </button>{' '}
                  {g.days.map(fmtDate).join(' · ')}
                </div>
              ))}
              <div className="ws-gap-hint">Click an empty day's "—" to assign someone, or regenerate.</div>
            </CollapsibleBanner>
          )}

          {/* ── Center tabs ── */}
          <div className="ws-tabs no-print">
            {CENTERS.map((c) => (
              <button key={c.id}
                className={`ws-tab ${activeCenter===c.id?'active':''}`}
                onClick={() => setActiveCenter(c.id)}>
                <img className="ws-tab-flag" src={flagUrl(c.country)} alt={c.country} />
                {c.label}
                <span className="ws-tab-hours">{centerHoursForMonth(c, month).label}</span>
              </button>
            ))}
          </div>

          {/* ── Stats row ── */}
          <div className="ws-stats no-print">
            {(centerPeople[activeCenter]||[]).map((p) => {
              const s = stats[p.id] || { total:0, weekend:0, holiday:0, weeks:{} }
              const prev = schedule.fairnessSnapshot?.[p.id]
              const bal  = schedule.balances?.[p.id]
              const hrs  = s.total * SHIFT_HOURS
              const rows = weekRows[p.id] || []
              const maxWeek = Math.max(0, ...rows.map((r) => r.hours))
              const extra = rows.reduce((n, r) => n + Math.max(0, r.hours - r.regular), 0)
              const over = rows.some((r) => r.hours > r.ceiling) // above 40h (leave counted)
              const otRow = rows.find((r) => r.overOt)             // Warsaw: > 8h overtime in a week
              const q = quarterOt[p.id]                            // Bangalore: quarter overtime
              const weekTitle = rows.map(weekRowText).join('\n')
              return (
                <div key={p.id} className="ws-stat-chip is-clickable" style={{ borderColor: over || otRow || (q && q.hours > q.max) ? 'var(--bad)' : extra ? 'var(--warn)' : undefined }}
                  role="button" tabIndex={0} title={`${p.name}: click for stats`}
                  onClick={() => openPersonStats(p)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPersonStats(p) } }}>
                  <Avatar photo={p.photo} name={p.name} size={22} />
                  <strong>{p.name}</strong>
                  <span title={`${s.total} days × ${SHIFT_HOURS}h`}>{hrs}h</span>
                  <span style={{ color: over || otRow ? 'var(--bad)' : extra ? 'var(--warn)' : 'var(--text-faint)', fontSize:11 }} title={weekTitle || 'No shifts'}>
                    {over ? `⚠ over ${MAX_WEEKLY_HOURS}h/wk` : otRow ? `⚠ +${otRow.hours - otRow.regular}h overtime/wk (max ${otRow.otLimit}h)`
                      : extra ? `⚠ +${extra}h above regular` : `max ${maxWeek}h/wk`}
                  </span>
                  {q && (
                    <span style={{ color: q.hours > q.max ? 'var(--bad)' : q.hours + SHIFT_HOURS > q.max ? 'var(--warn)' : 'var(--text-faint)', fontSize:11 }}
                      title={`${OVERTIME_RULES[getCenter(p)].label}.\n${quarterLabel(month)}: ${q.shifts} weekend/holiday shift${q.shifts === 1 ? '' : 's'} = ${q.hours}h (all saved months of the quarter)`}>
                      {q.hours > q.max ? '⚠ ' : ''}OT {q.hours}/{q.max}h {quarterLabel(month).split(' ')[0]}
                    </span>
                  )}
                  <span style={{ color:'var(--text-faint)', fontSize:11 }}>{s.total}d</span>
                  {leaveInfo.workdays[p.id] > 0 && (
                    <span style={{ color:'var(--text-faint)', fontSize:11 }} title={`${leaveInfo.workdays[p.id]} leave weekdays this month (count as worked)`}>
                      +{leaveInfo.workdays[p.id]}🌴
                    </span>
                  )}
                  {s.noShows > 0 && <span style={{ color:'var(--bad)' }} title={`${s.noShows} no-show${s.noShows === 1 ? '' : 's'} this month (not counted as worked)`}>🚷{s.noShows}</span>}
                  {s.weekend > 0 && <span style={{ color:'var(--warn)' }} title="Weekend days">🏖️{s.weekend}</span>}
                  {s.holiday > 0 && <span style={{ color:'var(--bad)' }} title="Holiday days">📅{s.holiday}</span>}
                  {bal ? (
                    (() => { const nom = bal.nominalDays ?? STANDARD_DAYS; return (
                    <span style={{ color: bal.targetDays !== nom ? 'var(--accent)' : 'var(--text-faint)', fontSize:10 }}
                      title={balanceTitle(bal)}>
                      🎯{bal.targetDays}d{bal.targetDays !== nom ? ` (${bal.targetDays > nom ? '+' : ''}${bal.targetDays - nom})` : ''}
                    </span>) })()
                  ) : prev && <span style={{ color:'var(--text-faint)', fontSize:10 }} title="Cumulative weekend days all months">∑{prev.weekendTotal}we</span>}
                </div>
              )
            })}
          </div>

          {/* ── Calendar grid ── */}
          {CENTERS.map((c) => (
            <div key={c.id} className={`ws-center-block ${activeCenter===c.id?'':'hidden-screen'}`}>
              {/* Print header per center */}
              <div className="print-only ws-print-header">
                <h2><img className="ws-tab-flag" src={flagUrl(c.country)} alt={c.country} /> {c.label} — {centerHoursForMonth(c, month).label}</h2>
                <p>{new Date(month+'-01').toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'})}</p>
              </div>

              <div className="ws-calendar">
                {/* 6 vertical separator lines between the weekday columns, through the whole calendar.
                    Absolutely positioned, so it takes no grid cell (and doesn't shift the day cells). */}
                <div className="ws-col-lines" aria-hidden="true">
                  {Array.from({ length: 7 }).map((_, i) => <span key={i} />)}
                </div>
                {/* Orange frame around the current week (also absolutely positioned: its grid area
                    comes from the --cw-* variables, so it takes no cell either). Screen only. */}
                {curWeek && <div className="ws-cur-week no-print" aria-hidden="true" style={curWeek.style} />}
                {/* Week header */}
                {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map((d, i) => (
                  <div key={d} className={`ws-day-header ${i === 0 ? 'is-first' : i === 6 ? 'is-last' : ''}`}>{d}</div>
                ))}

                {/* Empty cells before first day */}
                {Array.from({ length: (new Date(days[0]).getUTCDay()+6)%7 }).map((_,i) => (
                  <div key={`empty-${i}`} className="ws-day-cell ws-day-empty" />
                ))}

                {/* Day cells */}
                {days.map((dateStr) => {
                  const a    = assignmentMap[`${dateStr}|${c.id}`]
                  const we   = isWeekend(dateStr)
                  const hol  = getHoliday(dateStr, c.country)
                  const drag = dragSrc?.date===dateStr && dragSrc?.center===c.id

                  return (
                    <div key={dateStr}
                      className={`ws-day-cell ${we?'ws-weekend':''} ${hol?'ws-holiday':''} ${drag?'ws-dragging':''} ${curWeek?.dates.has(dateStr)?'ws-cur-week-day':''}`}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => onDrop(dateStr, c.id)}>
                      <div className="ws-day-num">
                        <span className="ws-day-wd">{fmtWeekday(dateStr)}</span>
                        <span className="ws-day-date">{fmtDayMonth(dateStr)}</span>
                        {hol && <span className="ws-hol-label" title={hol}>🗓️</span>}
                        {hol && <span className="ws-hol-name">{hol}</span>}
                        <button className="ws-add-btn no-print" title="Assign someone to this day"
                          onClick={() => setShiftModal({ date: dateStr, center: c.id, personId: null })}>+</button>
                      </div>
                      {(() => {
                        const onLeave = leaveInfo.byDay[`${dateStr}|${c.id}`] || []
                        const leaveIds = new Set(onLeave.map((x) => x.person.id))
                        const dayAssignments = (assignmentMap[`${dateStr}|${c.id}`] || [])
                          .filter((a) => !(a.cleared && leaveIds.has(a.personId)))
                        const leaveChips = onLeave.map(({ person, entry }) => {
                          const t = leaveType(entry.type)
                          return (
                            <div key={`leave-${person.id}`} className="ws-chip ws-chip-leave"
                              title={`${person.name}: ${t.label}${entry.note ? ` (${entry.note})` : ''}`}>
                              <span>{t.icon} {person.name.split(' ')[0]}</span>
                              <button className="ws-clear-btn no-print" disabled={leaveSaving}
                                onClick={() => { if (confirm(`Remove ${t.label.toLowerCase()} on ${fmtDate(dateStr)} for ${person.name}?`)) unmarkLeaveDay(dateStr, person.id) }}
                                title="Remove this leave day">✕</button>
                            </div>
                          )
                        })
                        if (dayAssignments.length === 0) return (<>
                          <div className="ws-chip ws-chip-empty" style={{ cursor:'pointer' }} title="Click to assign someone"
                            onClick={() => setShiftModal({ date: dateStr, center: c.id, personId: null })}>—</div>
                          {leaveChips}
                        </>)
                        return [...dayAssignments.map((a) => a.cleared ? (
                          <div key={a.personId} className="ws-chip ws-chip-cleared"
                            onClick={() => restoreAssignment(dateStr, c.id, a.personId)}>
                            <span style={{ fontSize:10 }}>🚫 {a.personName.split(' ')[0]}</span>
                            <button className="ws-clear-btn" onClick={(e) => { e.stopPropagation(); restoreAssignment(dateStr, c.id, a.personId) }}>↩</button>
                          </div>
                        ) : a.noShow ? (
                          <div key={a.personId} className="ws-chip ws-chip-noshow"
                            onClick={() => setShiftModal({ date: dateStr, center: c.id, personId: a.personId })}
                            title={`${a.personName}: no-show — didn't turn up (not counted as worked). Click to change.`}>
                            <Avatar photo={peopleById[a.personId]?.photo} name={a.personName} size={18} />
                            <span className="ws-chip-name">{a.personName}</span>
                            <div className="ws-chip-actions">
                              <span className="ws-noshow-tag">🚷</span>
                              <button className="ws-comment-btn"
                                onClick={(e) => { e.stopPropagation(); openComment(dateStr, c.id, a.personId) }}
                                title={a.comment || 'Add comment'} aria-label={a.comment ? 'Edit comment' : 'Add comment'}>
                                <NoteIcon filled={!!a.comment} />
                              </button>
                              <button className="ws-clear-btn"
                                onClick={(e) => { e.stopPropagation(); setNoShow(dateStr, c.id, a.personId, false) }}
                                title="Undo no-show">↩</button>
                            </div>
                          </div>
                        ) : (
                          <div key={a.personId} className="ws-chip"
                            draggable
                            onDragStart={() => onDragStart(dateStr, c.id, a.personId)}
                            onClick={() => setShiftModal({ date: dateStr, center: c.id, personId: a.personId })}
                            title="Click to swap or remove · drag to move">
                            <Avatar photo={peopleById[a.personId]?.photo} name={a.personName} size={18} />
                            <span className="ws-chip-name" title={a.personName}>{a.personName}</span>
                            <div className="ws-chip-actions">
                              {leaveIds.has(a.personId) && <span title={`${a.personName} is on leave this day — swap or remove`}>⚠️</span>}
                              {isBirthdayOn(peopleById[a.personId]?.birthday, dateStr) && <span title={`${a.personName}'s birthday — consider swapping`}>🎂</span>}
                              {(we || hol) && <span title="Day-off credit">💤</span>}
                              <button className="ws-comment-btn"
                                onClick={(e) => { e.stopPropagation(); openComment(dateStr, c.id, a.personId) }}
                                title={a.comment || 'Add comment'} aria-label={a.comment ? 'Edit comment' : 'Add comment'}>
                                <NoteIcon filled={!!a.comment} />
                              </button>
                              <button className="ws-clear-btn"
                                onClick={(e) => { e.stopPropagation(); clearAssignment(dateStr, c.id, a.personId) }}
                                title="Remove from this day">✕</button>
                            </div>
                          </div>
                        )), ...leaveChips]
                      })()}
                    </div>
                  )
                })}
              </div>

              {/* Legend */}
              <div className="ws-legend no-print">
                <span className="ws-legend-item ws-weekend-sample">Weekend</span>
                <span className="ws-legend-item ws-holiday-sample">Public holiday</span>
                <span className="ws-legend-item">💤 Day-off credit</span>
                <span className="ws-legend-item">💬 Has comment</span>
                <span className="ws-legend-item">🎂 Birthday shift (avoided — consider swapping)</span>
                <span className="ws-legend-item">🌴 Vacation · 🤒 Sick · 📌 Other leave (⚠️ = shift during leave)</span>
                <span className="ws-legend-item">🚷 No-show (didn't turn up — not counted as worked)</span>
                <span className="ws-legend-item" style={{ color:'var(--text-faint)' }}>Click a name to swap or remove · click an empty day or + to assign · drag to move</span>
              </div>
            </div>
          ))}
        </>
      )}

      {/* ── Swap / remove modal ── */}
      {shiftModal && (
        <ShiftModal
          shift={shiftModal}
          center={CENTERS.find((x) => x.id === shiftModal.center)}
          candidates={centerPeople[shiftModal.center] || []}
          assignments={schedule?.assignments || []}
          stats={stats}
          onClose={() => setShiftModal(null)}
          onSwap={(toPerson) => {
            if (shiftModal.personId) swapAssignment(shiftModal.date, shiftModal.center, shiftModal.personId, toPerson)
            else addAssignment(shiftModal.date, shiftModal.center, toPerson)
            setShiftModal(null)
          }}
          onRemove={() => { clearAssignment(shiftModal.date, shiftModal.center, shiftModal.personId); setShiftModal(null) }}
          onLeave={(type) => requestLeave(shiftModal, type)}
          onNoShow={(value) => { setNoShow(shiftModal.date, shiftModal.center, shiftModal.personId, value); setShiftModal(null) }}
        />
      )}

      {leaveDone && (
        <LeaveSavedModal {...leaveDone} onClose={() => setLeaveDone(null)} onUpload={handleUploadSharePoint} />
      )}

      {/* ── Comment modal ── */}
      {replaceAsk && (
        <ReplaceScheduleModal existing={replaceAsk} month={month} onReplace={confirmReplace} onCancel={() => setReplaceAsk(null)} />
      )}

      {personStats && (
        <EmployeeStatsModal person={personStats.person} month={month} schedule={schedule} weekRows={weekRows[personStats.person.id] || []}
          quarterOt={quarterOt[personStats.person.id]}
          schedules={personStats.schedules} allPeople={allPeople} onClose={() => setPersonStats(null)} />
      )}

      {overview && (
        <ShiftOverviewModal month={month} people={people} schedule={schedule} schedules={overview.schedules}
          onClose={() => setOverview(null)} />
      )}

      {scopePick && (
        <RegenerateScopeModal month={month} schedule={schedule} activeCenter={activeCenter}
          onPick={openPicker} onCancel={() => setScopePick(false)} />
      )}

      {picker && (
        <SchedulePeopleModal month={month} scope={picker.scope}
          candidates={picker.scope === 'all' ? candidates : candidates.filter((p) => getCenter(p) === picker.scope)}
          initial={picker.initial} replacing={!!schedule}
          unplaced={picker.scope === 'all' ? allPeople.filter((p) => p.team === SCHEDULE_TEAM && !getCenter(p) && !isArchived(p)) : []}
          onGenerate={(ids) => generateFor(ids, picker.scope)} onCancel={() => setPicker(null)} />
      )}

      {teamsPost && (
        <TeamsPostModal post={teamsPost} folder={SHAREPOINT_FOLDER}
          onCopy={async () => { const ok = await copyRichText(teamsPost.html, teamsPost.text); setTeamsPost((p) => ({ ...p, copied: ok, copyFailed: !ok })) }}
          onClose={() => setTeamsPost(null)} />
      )}

      {commentModal && (
        <div className="overlay no-print" onMouseDown={(e) => e.target===e.currentTarget&&setCommentModal(null)}>
          <div className="modal" style={{ maxWidth:400 }}>
            <h2>Comment — {fmtDate(commentModal.date)}</h2>
            <div className="field">
              <label>Note</label>
              <textarea value={commentModal.text}
                onChange={(e) => setCommentModal((m) => ({ ...m, text:e.target.value }))}
                placeholder="Leave-request, training, swap agreement…"
                style={{ minHeight:100 }} autoFocus />
            </div>
            <div className="modal-actions">
              <button className="btn ghost" onClick={() => setCommentModal(null)}>Cancel</button>
              <button className="btn primary" onClick={saveComment}>Save</button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="no-print" style={{ position: 'fixed', bottom: 28, left: '50%', transform: 'translateX(-50%)', background: 'var(--bg-card)', border: `1px solid ${toast.tone === 'warn' ? 'var(--warn)' : 'var(--good)'}`, color: toast.tone === 'warn' ? 'var(--warn)' : 'var(--good)', borderRadius: 10, padding: '11px 20px', fontSize: 13.5, fontWeight: 500, boxShadow: '0 4px 20px rgba(0,0,0,0.2)', zIndex: 100, maxWidth: '90vw' }}>
          {toast.msg}{' '}
          {toast.href && <a href={toast.href} target="_blank" rel="noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>{toast.linkLabel}</a>}
        </div>
      )}
    </div>
  )
}

// ── Swap / remove modal ──────────────────────────────────────────────────────
function prevDateStr(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)
}

const daysLabel = (n) => `${n} ${n === 1 ? 'day' : 'days'} this month`

function ShiftModal({ shift, center, candidates, assignments, stats, onClose, onSwap, onRemove, onLeave, onNoShow }) {
  const [toId, setToId] = useState('')
  // personId null = assign mode (empty day or "+"): no current person, no remove button.
  const current = shift.personId
    ? assignments.find((a) => a.date === shift.date && a.center === shift.center && a.personId === shift.personId)
    : null
  if ((shift.personId && !current) || !center) return null

  const sameDay = (a) => a.date === shift.date && a.center === shift.center && !a.cleared
  const onThisDay = new Set(assignments.filter(sameDay).map((a) => a.personId))

  // Mirrors the generator's rest rule: working a Sunday or public holiday earns the next day off.
  const prev = prevDateStr(shift.date)
  const [py, pm, pd] = prev.split('-').map(Number)
  const prevWasSunday  = new Date(Date.UTC(py, pm - 1, pd)).getUTCDay() === 0
  const prevHoliday    = getHoliday(prev, center.country)
  const restDay = new Set(
    prevWasSunday || prevHoliday
      ? assignments.filter((a) => a.date === prev && a.center === shift.center && isWorked(a)).map((a) => a.personId)
      : []
  )

  const options  = candidates.filter((p) => p.id !== shift.personId && !isArchived(p))
  const toPerson = options.find((p) => p.id === toId)
  const hol = getHoliday(shift.date, center.country)
  const tag = hol ? `🗓️ ${hol}` : isWeekend(shift.date) ? 'Weekend' : null

  return (
    <DraggableModal title={current ? 'Change shift' : 'Assign shift'} onClose={onClose} maxWidth={440}>
      {shift.error && <div className="leave-check is-blocked" style={{ marginTop:0, marginBottom:14 }}>⛔ <strong>{shift.error}</strong></div>}
      <div style={{ display:'flex', alignItems:'center', gap:6, fontSize:13, color:'var(--text-dim)', marginBottom:14, flexWrap:'wrap' }}>
        <img className="ws-tab-flag" src={flagUrl(center.country)} alt={center.country} />
        <strong style={{ color:'var(--text)' }}>{center.label}</strong>
        <span>· {fmtDate(shift.date)} · {centerHours(center, shift.date)}</span>
        {tag && <span className="badge warn" style={{ fontSize:11 }}>{tag}</span>}
      </div>

      {current && <div style={{ display:'flex', alignItems:'center', gap:10, padding:'10px 12px', border:'1px solid var(--border)', borderRadius:8, marginBottom:16 }}>
        <Avatar photo={candidates.find((p) => p.id === current.personId)?.photo} name={current.personName} size={32} />
        <div>
          <div style={{ fontWeight:600, fontSize:14 }}>{current.personName}</div>
          <div style={{ fontSize:12, color: current.noShow ? 'var(--bad)' : 'var(--text-faint)' }}>
            {current.noShow ? '🚷 No-show on this shift' : 'Currently on this shift'} · {daysLabel(stats[current.personId]?.total || 0)}
          </div>
        </div>
      </div>}

      <div className="field">
        <label>{current ? 'Swap with' : 'Assign'}</label>
        {options.length === 0
          ? <div style={{ fontSize:13, color:'var(--text-faint)' }}>No {current ? 'other ' : ''}team members at this center.</div>
          : (
            <select value={toId} onChange={(e) => setToId(e.target.value)} autoFocus>
              <option value="">{current ? '— Select a replacement —' : '— Select a person —'}</option>
              {options.map((p) => {
                const busy = onThisDay.has(p.id)
                return (
                  <option key={p.id} value={p.id} disabled={busy}>
                    {p.name}{busy ? ' (already on this day)' : leaveOn(p, shift.date) ? ` ${leaveType(leaveOn(p, shift.date).type).icon} on leave` : restDay.has(p.id) ? ' ⚠ rest day' : ''}{!busy && isBirthdayOn(p.birthday, shift.date) ? ' 🎂 birthday' : ''}
                  </option>
                )
              })}
            </select>
          )}
        {toPerson && restDay.has(toPerson.id) && (
          <div style={{ fontSize:12, color:'var(--warn)', marginTop:6 }}>
            ⚠ {toPerson.name} worked the {prevHoliday ? `holiday (${prevHoliday})` : 'Sunday'} before — the schedule rules give them this day off. You can still swap.
          </div>
        )}
        {toPerson && leaveOn(toPerson, shift.date) && (
          <div style={{ fontSize:12, color:'var(--warn)', marginTop:6 }}>
            {leaveType(leaveOn(toPerson, shift.date).type).icon} {toPerson.name} is on {leaveType(leaveOn(toPerson, shift.date).type).label.toLowerCase()} that day. You can still {current ? 'swap' : 'assign'}.
          </div>
        )}
        {toPerson && isBirthdayOn(toPerson.birthday, shift.date) && (
          <div style={{ fontSize:12, color:'var(--warn)', marginTop:6 }}>
            🎂 It's {toPerson.name}'s birthday — the schedule avoids giving people a shift that day. You can still {current ? 'swap' : 'assign'}.
          </div>
        )}
      </div>

      {current?.noShow && (
        <div className="ws-noshow-note">
          <div>
            🚷 <strong>{current.personName}</strong> didn't turn up for this shift. It isn't counted as a worked day
            (hours, history, overtime, exports show <strong>NS</strong>). To record a replacement, assign them with <strong>+</strong> on this day.
          </div>
          <button type="button" className="btn ghost" style={{ fontSize:12.5 }} onClick={() => onNoShow(false)}>↩ Undo no-show</button>
        </div>
      )}

      {current && (
        <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', marginBottom:4 }}>
          <span style={{ fontSize:12.5, color:'var(--text-dim)' }}>Not working that day?</span>
          {['vacation', 'sick'].map((k) => (
            <button key={k} type="button" className="btn ghost" style={{ fontSize:12.5 }} onClick={() => onLeave(k)}
              title={`Removes the shift and records ${LEAVE_TYPES[k].label.toLowerCase()} in ${current.personName}'s profile (counts as a worked day)${k === 'vacation' ? '. Needs someone else on duty that day.' : ''}`}>
              {LEAVE_TYPES[k].icon} {LEAVE_TYPES[k].label}
            </button>
          ))}
          {!current.noShow && (
            <button type="button" className="btn ghost danger" style={{ fontSize:12.5 }} onClick={() => onNoShow(true)}
              title={`${current.personName} didn't turn up: keeps the shift on the calendar marked as a no-show. Not counted as a worked day, no leave recorded.`}>
              🚷 No-show
            </button>
          )}
        </div>
      )}

      <div className="modal-actions" style={{ justifyContent: current ? 'space-between' : 'flex-end' }}>
        {current && <button className="btn ghost danger" onClick={onRemove} title="Mark as removed — can be restored with ↩">🚫 Remove from this day</button>}
        <div style={{ display:'flex', gap:10 }}>
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!toPerson} onClick={() => onSwap(toPerson)}>{current ? 'Swap' : 'Assign'}</button>
        </div>
      </div>
    </DraggableModal>
  )
}

// ── Teams announcement after "Upload to SharePoint" ─────────────────────────────
function monthLabel(month) {
  return new Date(month + '-01').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
}

/** Short channel post: plain text (any app) + HTML (Teams keeps the bold title and the link). */
/** "📅 On-duty calendar updated in “…”: 2 changed, 1 added, 90 unchanged ✓" (only the non-zero parts). */
function calendarSummary(c) {
  const parts = [[c.updated, 'changed'], [c.created, 'added'], [c.deleted, 'removed'], [c.failed, 'failed']]
    .filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`)
  if (!parts.length) return `📅 On-duty calendar already up to date in “${c.listName}” (${c.unchanged} ${c.unchanged === 1 ? 'entry' : 'entries'}, nothing changed) ✓`
  if (c.unchanged) parts.push(`${c.unchanged} unchanged`)
  return `📅 On-duty calendar updated in “${c.listName}”: ${parts.join(', ')}${c.failed ? '' : ' ✓'}`
}

function teamsMessage(month, { webUrl, replaced }, calendarUpdated = false) {
  const m = monthLabel(month)
  const title = replaced ? `📅 24/7 work schedule updated: ${m}` : `📅 New 24/7 work schedule published: ${m}`
  const cal = calendarUpdated ? ' The On-duty calendar is updated as well.' : ''
  const body = replaced
    ? `The work schedule for ${m} has been updated on SharePoint.${cal} Please check the latest version:`
    : `The work schedule for ${m} is now available on SharePoint.${cal} Open it here:`
  return {
    text: `${title}\n${body}\n${webUrl}`,
    html: `<p><strong>${escapeHtml(title)}</strong></p><p>${escapeHtml(body)} <a href="${escapeHtml(webUrl)}">Open the ${escapeHtml(m)} schedule</a></p>`,
  }
}

/** Copies HTML + plain text where supported, plain text otherwise. Resolves true/false, never throws. */
async function copyRichText(html, text) {
  try {
    if (window.ClipboardItem && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html':  new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' }),
      })])
      return true
    }
  } catch { /* fall through to plain text */ }
  try { await navigator.clipboard.writeText(text); return true } catch { return false }
}

function TeamsPostModal({ post, folder, onCopy, onClose }) {
  const statusLine = post.access === 'readOnly' ? <span style={{ color: 'var(--good)' }}>Members can view only ✓</span>
    : post.access === 'canEdit' ? <span style={{ color: 'var(--warn)' }}>⚠ Site Members can still edit this file. Make the "{folder}" folder view-only for Members (one-time, see INSTALLATION.md).</span>
    : <span style={{ color: 'var(--text-faint)' }}>Couldn't verify Members' permissions.</span>
  const [title, ...rest] = post.text.split('\n')
  return (
    <DraggableModal title="📣 Share in Teams" onClose={onClose} maxWidth={500}>
      <div style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 14, lineHeight: 1.6 }}>
        ☁️ <strong style={{ color: 'var(--text)' }}>{post.name}</strong> {post.replaced ? 'updated' : 'uploaded'} on SharePoint.<br />{statusLine}
        {post.calendar && <><br />{post.calendar.ok
          ? <span style={{ color: post.calendar.failed ? 'var(--warn)' : 'var(--good)' }}>{calendarSummary(post.calendar)}</span>
          : <span style={{ color: 'var(--warn)' }}>⚠ On-duty calendar not updated: {post.calendar.error}</span>}</>}
      </div>
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: post.copied ? 'var(--good)' : 'var(--text-dim)' }}>
        {post.copied ? '✓ Teams message copied: paste it into your channel (Ctrl+V / ⌘V).'
          : post.copyFailed ? 'Copying was blocked by the browser. Select the text below and copy it manually.'
          : 'Click "Copy message", then paste it into your Teams channel.'}
      </div>
      <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '10px 12px', background: 'var(--bg)', fontSize: 13.5, lineHeight: 1.55, userSelect: 'text', overflowWrap: 'anywhere' }}>
        <div style={{ fontWeight: 700 }}>{title}</div>
        <div>{rest[0]}</div>
        <a href={post.webUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)', fontSize: 12.5 }}>{rest[1]}</a>
      </div>
      <div className="modal-actions">
        <a className="btn ghost" href={post.webUrl} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>Open file</a>
        <button className="btn" onClick={onCopy}>{post.copied ? '✓ Copied: copy again' : '📋 Copy message'}</button>
        <button className="btn primary" onClick={onClose}>Done</button>
      </div>
    </DraggableModal>
  )
}

// Asked before "Upload to SharePoint" replaces a month that's already there.
/**
 * "Regenerate which center?" (on request): asked first when a month already has a schedule. Picking
 * one center replaces only its shifts; "All centers" replaces the whole month, as before.
 */
function RegenerateScopeModal({ month, schedule, activeCenter, onPick, onCancel }) {
  const shiftsAt = (id) => (schedule?.assignments || []).filter((a) => a.center === id && !a.cleared).length
  return (
    <DraggableModal title={`Regenerate ${monthLabel(month)}`} onClose={onCancel} maxWidth={460}>
      <p style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.6, margin: '0 0 14px' }}>
        Which OPS center should get a new schedule? Only that center's shifts are replaced, including manual
        changes there. The other centers stay exactly as they are.
      </p>
      <div className="ws-scope-list">
        {CENTERS.map((c) => (
          <button key={c.id} type="button" className={`ws-scope-btn${c.id === activeCenter ? ' is-current' : ''}`} onClick={() => onPick(c.id)}>
            <img className="ws-tab-flag" src={flagUrl(c.country)} alt={c.country} />
            <span className="ws-scope-name">{c.label}</span>
            <span className="ws-scope-meta">{shiftsAt(c.id)} shifts now</span>
          </button>
        ))}
        <button type="button" className="ws-scope-btn ws-scope-all" onClick={() => onPick('all')}>
          <span className="ws-scope-globe" aria-hidden="true">🌍</span>
          <span className="ws-scope-name">All centers at once</span>
          <span className="ws-scope-meta">replaces the whole month</span>
        </button>
      </div>
      <div className="modal-actions">
        <button className="btn ghost" onClick={onCancel}>Cancel</button>
      </div>
    </DraggableModal>
  )
}

/**
 * "Select employees" step before generating: everyone at a support center, grouped by center, with
 * a checkbox each. 24/7 team members start ticked (see defaultScheduleSelection); people from other
 * teams or not active show that next to their name.
 */
function SchedulePeopleModal({ month, scope = 'all', candidates, initial, replacing, unplaced, onGenerate, onCancel }) {
  const scopeCenter = CENTERS.find((c) => c.id === scope)
  const monthDays = getDaysInMonth(month)
  const leaveDaysOf = (p) => {
    const c = CENTERS.find((x) => x.id === getCenter(p))
    return Object.keys(leaveMap(p, monthDays)).filter((d) => !isWeekend(d) && !(c && getHoliday(d, c.country))).length
  }
  const [selected, setSelected] = useState(() => new Set(initial))
  const toggle = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const setMany = (ids, on) => setSelected((s) => { const n = new Set(s); ids.forEach((id) => on ? n.add(id) : n.delete(id)); return n })
  const byName = (a, b) => (a.name || '').localeCompare(b.name || '')
  return (
    <DraggableModal title={`Select employees · ${scopeCenter ? `${scopeCenter.id} · ` : ''}${monthLabel(month)}`} onClose={onCancel} maxWidth={520}>
      <p style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.6, margin: '0 0 12px' }}>
        Tick who should be on the work schedule. Members of {SCHEDULE_TEAM} are preselected; anyone you
        untick stays unticked next month too. Vacation and sick days from their profiles are kept free.
      </p>
      <div className="ws-pick-list">
        {CENTERS.map((c) => {
          const list = candidates.filter((p) => getCenter(p) === c.id).sort(byName)
          if (!list.length) return null
          const count = list.filter((p) => selected.has(p.id)).length
          const allOn = count === list.length
          return (
            <div key={c.id} className="ws-pick-center">
              <div className="ws-pick-head">
                <img className="ws-tab-flag" src={flagUrl(c.country)} alt={c.country} />
                <strong>{c.label}</strong>
                <span className={count < 2 ? 'ws-pick-warn' : 'ws-pick-count'}>{count} of {list.length}</span>
                <button type="button" className="btn ghost ws-pick-all" onClick={() => setMany(list.map((p) => p.id), !allOn)}>
                  {allOn ? 'None' : 'All'}
                </button>
              </div>
              {list.map((p) => (
                <label key={p.id} className="ws-pick-row">
                  <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                  <Avatar photo={p.photo} name={p.name} size={24} />
                  <span className="ws-pick-name">{p.name}</span>
                  {p.team !== SCHEDULE_TEAM && <span className="badge" style={{ fontSize: 11 }}>{p.team || 'no team'}</span>}
                  {(p.status || 'active') !== 'active' && <span className="badge warn" style={{ fontSize: 11 }}>{p.status}</span>}
                  {leaveDaysOf(p) > 0 && <span className="badge" style={{ fontSize: 11 }} title="Leave weekdays this month — kept free and counted as worked">🌴 {leaveDaysOf(p)}d</span>}
                </label>
              ))}
              {count > 0 && count < 2 && (
                <div className="ws-pick-note">Weekdays need 2 people, so with {count} some days stay short-staffed.</div>
              )}
            </div>
          )
        })}
      </div>
      {unplaced.length > 0 && (
        <p style={{ fontSize: 12.5, color: 'var(--text-faint)', margin: '12px 0 0', lineHeight: 1.5 }}>
          Not listed, because their location isn't Bangalore, Warsaw or Mexico City:{' '}
          {unplaced.map((p) => p.name).join(', ')}. Update their location under Direct Reports to schedule them.
        </p>
      )}
      {replacing && (
        <p style={{ fontSize: 12.5, color: 'var(--warn)', margin: '12px 0 0' }}>
          {scopeCenter
            ? <>⚠ This replaces the {scopeCenter.id} shifts of {monthLabel(month)}, including manual changes there.{' '}
                {CENTERS.filter((c) => c.id !== scope).map((c) => c.id).join(' and ')} stay as they are.</>
            : <>⚠ This replaces the existing {monthLabel(month)} schedule at all centers, including manual changes.</>}
        </p>
      )}
      <div className="modal-actions">
        <button className="btn ghost" onClick={onCancel}>Cancel</button>
        <button className="btn primary" disabled={selected.size === 0}
          onClick={() => onGenerate(candidates.filter((p) => selected.has(p.id)).map((p) => p.id))}>
          ✦ Generate for {selected.size} {selected.size === 1 ? 'person' : 'people'}
        </button>
      </div>
    </DraggableModal>
  )
}

function plusDaysStr(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}
const fmtShort = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

/**
 * Every Mon–Sun week touching `month` for one person → [{ monday, hours, regular, ceiling, holidays,
 * leave }]: hours = shifts × 8 across the whole week (pass the neighbouring months' assignments too);
 * regular = 40h − 8h per national holiday Mon–Sat and per leave weekday (regularWeek); ceiling = 40h
 * minus leave (coverage may go above `regular`, never above this).
 */
function personWeekRows(person, assignments, month) {
  const center = CENTERS.find((c) => c.id === getCenter(person))
  if (!center) return []
  const mondays = [...new Set(getDaysInMonth(month).map(weekStart))]
  return mondays.map((monday) => {
    const end = plusDaysStr(monday, 6)
    const shifts = assignments.filter((a) => isWorked(a) && a.personId === person.id && a.date >= monday && a.date <= end).length
    const reg = regularWeek(monday, center, person)
    const rule = OVERTIME_RULES[center.id]
    const otLimit = rule?.kind === 'aboveRegular' ? rule.maxHours : null
    const hours = shifts * SHIFT_HOURS
    return { monday, hours, regular: reg.hours, ceiling: MAX_WEEKLY_HOURS - reg.leave * SHIFT_HOURS,
      holidays: reg.holidays, leave: reg.leave, otLimit, overOt: otLimit != null && hours - reg.hours > otLimit }
  })
}

function weekRowText(r) {
  const why = [r.holidays && `${r.holidays} holiday${r.holidays > 1 ? 's' : ''}`, r.leave && `${r.leave} leave day${r.leave > 1 ? 's' : ''}`].filter(Boolean).join(', ')
  const base = `Week of ${fmtShort(r.monday)}: ${r.hours}h of ${r.regular}h regular${why ? ` (${why})` : ''}`
  if (r.hours > r.ceiling) return `${base} — ⚠ above ${MAX_WEEKLY_HOURS}h`
  if (r.overOt) return `${base} — ⚠ ${r.hours - r.regular}h overtime, above the ${r.otLimit}h/week limit`
  if (r.hours > r.regular) return `${base} — ${r.hours - r.regular}h above regular, needed for 24/7 coverage`
  return base
}

/**
 * Comment icon on a shift chip: an outlined speech bubble ("add comment") or a filled one (has a
 * comment). Inline SVG in currentColor, so it looks the same everywhere — the old "○" placeholder
 * read as an empty, not-loaded icon on iOS.
 */
function NoteIcon({ filled }) {
  return (
    <svg className="ws-note-icon" width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true"
      fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2.2"
      strokeLinejoin="round" strokeLinecap="round">
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4h0A1.5 1.5 0 0 1 4 14.5z" />
    </svg>
  )
}

/**
 * Red warning banner above the center tabs (coverage gaps, overtime) that can be collapsed to its
 * title line. The title row is one button (works on phones); collapsed shows a short summary.
 * Collapsed ids persist per browser (`peopleos.ws.collapsedBanners`, try/catch like the Dashboard).
 */
const BANNER_KEY = 'peopleos.ws.collapsedBanners'
function CollapsibleBanner({ id, title, summary, children }) {
  const [collapsed, setCollapsed] = useState(() => {
    try { return !!JSON.parse(localStorage.getItem(BANNER_KEY) || '{}')[id] } catch { return false }
  })
  function toggle() {
    setCollapsed((c) => {
      try {
        const all = JSON.parse(localStorage.getItem(BANNER_KEY) || '{}')
        if (c) delete all[id]; else all[id] = true
        localStorage.setItem(BANNER_KEY, JSON.stringify(all))
      } catch { /* private mode etc. — just don't remember */ }
      return !c
    })
  }
  return (
    <div className={`ws-gap-banner no-print ${collapsed ? 'is-collapsed' : ''}`}>
      <button type="button" className="ws-banner-head" aria-expanded={!collapsed} onClick={toggle}>
        <strong>{title}</strong>
        {collapsed && summary && <span className="ws-banner-summary">{summary}</span>}
        <span className="ws-banner-chevron" aria-hidden="true">▾</span>
      </button>
      {!collapsed && <div className="ws-banner-body">{children}</div>}
    </div>
  )
}

/**
 * "⚙️ Schedule Action" dropdown in the toolbar: groups Regenerate / Delete / Print / Export / Email.
 * Opens on click (works on phones), closes on an item click, a click outside or Escape.
 */
function ScheduleActionsMenu({ label, items, busy }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div className="ws-menu" ref={ref}>
      <button className="btn" style={{ fontSize:13 }} aria-haspopup="menu" aria-expanded={open}
        disabled={busy} onClick={() => setOpen((o) => !o)}>
        {label} <span className={`ws-menu-caret ${open ? 'open' : ''}`}>▾</span>
      </button>
      {open && (
        <div className="ws-menu-list" role="menu">
          {items.map((it) => (
            <button key={it.key} role="menuitem" className={`ws-menu-item ${it.danger ? 'danger' : ''}`}
              disabled={it.disabled} title={it.title}
              onClick={() => { setOpen(false); it.onClick() }}>
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Stat-chip tooltip for the history a schedule was generated with (schedule.balances[personId]). */
function balanceTitle(b) {
  const fmt = (n, unit) => n === 0 ? 'level with colleagues'
    : `${Math.abs(n)} ${unit} ${n < 0 ? 'fewer' : 'more'} than colleagues`
  const nom = b.nominalDays ?? STANDARD_DAYS
  const plan = `Planned: ${b.targetDays} days · regular time this month ${nom} days (${nom * SHIFT_HOURS}h = 40h/week minus national holidays)`
  if (!b.months) return `${plan}\nNo earlier full month at this center yet`
  return [
    plan,
    `Before this month (${b.months} month${b.months === 1 ? '' : 's'} at this center):`,
    `• Days: ${fmt(b.dayBalance, 'days')}`,
    `• Weekends/holidays: ${fmt(b.specialBalance, 'days')}`,
  ].join('\n')
}

/**
 * Shift counts per person from a list of assignments → { [personId]: { days, weekends, holidays } }.
 * Cleared assignments and no-shows don't count. Weekend/holiday come from the date and the center's country
 * (not the stored flags, which a drag to another day doesn't update). A shift on a holiday that
 * falls on a weekend counts only as a holiday (Wknd = weekend days that aren't a holiday), like the
 * location row's calendarDays().
 */
function countShifts(assignments) {
  const out = {}
  for (const a of assignments || []) {
    if (!isWorked(a)) continue
    const c = (out[a.personId] ||= { days: 0, weekends: 0, holidays: 0 })
    c.days++
    if (getHoliday(a.date, CENTERS.find((x) => x.id === a.center)?.country || '')) c.holidays++
    else if (isWeekend(a.date)) c.weekends++
  }
  return out
}

/**
 * Calendar days at a center from `from` to `to` (inclusive, 'YYYY-MM-DD'), split so the three add up
 * to the number of days: public holidays of `country` (any day of the week), weekend days that aren't
 * a holiday, and workdays (Mon–Fri, not a holiday). A holiday on a Saturday/Sunday counts only as a
 * holiday — counting it in both made e.g. Poland's December 21 + 8 + 3 = 32 (26 Dec is a Saturday).
 * Pure string math via nextDate.
 */
function calendarDays(from, to, country) {
  const out = { workdays: 0, weekends: 0, holidays: 0 }
  for (let d = from; d <= to; d = nextDate(d)) {
    if (getHoliday(d, country)) out.holidays++
    else if (isWeekend(d)) out.weekends++
    else out.workdays++
  }
  return out
}

/**
 * "📈 Overview": everyone on this month's schedule, grouped by center, with worked days / weekends /
 * holidays for last month (saved schedule), this month (the on-screen schedule, unsaved edits
 * included; framed) and this year (Jan → this month). Periods are cut by assignment date.
 */
function ShiftOverviewModal({ month, people, schedule, schedules, onClose }) {
  const loading = !schedules
  const prev = prevMonth(month)
  const year = month.slice(0, 4)
  const monthEnd = lastDayOf(month)
  const all = [...(schedules || []).filter((s) => s.month < month).flatMap((s) => s.assignments || []), ...(schedule?.assignments || [])]
  const inRange = (from, to) => all.filter((a) => a.date >= from && a.date <= to)
  const groups = [
    { key: 'prev', label: monthLabel(prev), title: `${monthLabel(prev)} (last month)`, from: `${prev}-01`, to: lastDayOf(prev), counts: countShifts(inRange(`${prev}-01`, lastDayOf(prev))) },
    { key: 'cur', label: monthLabel(month), title: `${monthLabel(month)} (this month)`, from: `${month}-01`, to: monthEnd, counts: countShifts(schedule?.assignments), cur: true },
    { key: 'year', label: year, title: `January – ${monthLabel(month)}`, from: `${year}-01-01`, to: monthEnd, counts: countShifts(inRange(`${year}-01-01`, monthEnd)) },
  ]
  const zero = { days: 0, weekends: 0, holidays: 0 }
  const byName = (a, b) => (a.name || '').localeCompare(b.name || '')
  const cls = (g, i) => `ws-ov-num ${i === 0 ? 'ws-ov-first' : ''} ${g.cur ? `ws-ov-cur ${i === 0 ? 'ws-ov-cur-l' : ''} ${i === 3 ? 'ws-ov-cur-r' : ''}` : ''}${i === 3 ? ' ws-ov-total' : ''}`
  const cells = (id) => groups.map((g) => {
    const c = g.counts[id] || zero
    return (
      <React.Fragment key={g.key}>
        <td className={cls(g, 0)}>{c.days - c.weekends - c.holidays}</td>
        <td className={cls(g, 1)}>{c.weekends}</td>
        <td className={cls(g, 2)}>{c.holidays}</td>
        <td className={cls(g, 3)}>{c.days}</td>
      </React.Fragment>
    )
  })
  return (
    <DraggableModal title={`Overview · ${monthLabel(month)}`} onClose={onClose} maxWidth={900} className="ws-ov-modal">
      {loading ? <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>⏳ Loading all schedules…</div> : (<>
        <div className="ws-ov-wrap ws-ov-full">
          <table className="ws-ov ws-ov-3">
            <thead>
              <tr>
                <th rowSpan={2} className="ws-ov-name">Employee</th>
                {groups.map((g) => (
                  <th key={g.key} colSpan={4} title={g.title}
                    className={`ws-ov-group ${g.cur ? 'ws-ov-cur ws-ov-cur-l ws-ov-cur-r ws-ov-cur-top' : ''}`}>{g.label}</th>
                ))}
              </tr>
              <tr>
                {groups.map((g) => (
                  <React.Fragment key={g.key}>
                    <th className={cls(g, 0)} title="Shifts on workdays (Mon–Fri, not a public holiday)">Days</th>
                    <th className={cls(g, 1)} title="Shifts on a Saturday or Sunday that isn't a public holiday">Wknd</th>
                    <th className={cls(g, 2)} title="Shifts on a public holiday of the person's country (also on weekends)">Hol</th>
                    <th className={cls(g, 3)} title="All shifts = Days + Wknd + Hol">Total</th>
                  </React.Fragment>
                ))}
              </tr>
            </thead>
            <tbody>
              {CENTERS.map((c) => {
                const list = people.filter((p) => getCenter(p) === c.id).sort(byName)
                if (!list.length) return null
                return (
                  <React.Fragment key={c.id}>
                    <tr className="ws-ov-center">
                      <td className="ws-ov-name">
                        <span><img className="ws-tab-flag" src={flagUrl(c.country)} alt={c.country} /> {c.label}</span>
                      </td>
                      {groups.map((g) => {
                        const d = calendarDays(g.from, g.to, c.country)
                        const where = `${c.label}, ${g.title}`
                        return (
                          <React.Fragment key={g.key}>
                            <td className={`${cls(g, 0)} ws-ov-ref`} title={`Workdays (Mon–Fri, not a public holiday) — ${where}`}>{d.workdays}</td>
                            <td className={`${cls(g, 1)} ws-ov-ref`} title={`Weekend days (Sat + Sun) that aren't a public holiday — ${where}`}>{d.weekends}</td>
                            <td className={`${cls(g, 2)} ws-ov-ref`} title={`Public holidays (any day of the week, incl. weekends) — ${where}`}>{d.holidays}</td>
                            <td className={`${cls(g, 3)} ws-ov-ref`} title={`Calendar days in the period — ${where}`}>{d.workdays + d.weekends + d.holidays}</td>
                          </React.Fragment>
                        )
                      })}
                    </tr>
                    {list.map((p) => (
                      <tr key={p.id}>
                        <td className="ws-ov-name">
                          <span className="ws-ov-person"><Avatar photo={p.photo} name={p.name} size={20} /> {p.name}</span>
                        </td>
                        {cells(p.id)}
                      </tr>
                    ))}
                  </React.Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </>)}
      <div className="modal-actions">
        <button className="btn primary" onClick={onClose}>Close</button>
      </div>
    </DraggableModal>
  )
}

/**
 * Stats for one person over a set of assignments and a date range → shifts, weekend/holiday shifts
 * (from the date + center country, like countShifts) and leave weekdays per type (Mon–Fri
 * non-holidays at their center, the days that count as worked). Pure, page-local.
 */
function personPeriodStats(person, assignments, from, to) {
  const c = { shifts: 0, weekends: 0, holidays: 0, noShows: 0, vacation: 0, sick: 0, other: 0 }
  for (const a of assignments) {
    if (a.cleared || a.personId !== person.id || a.date < from || a.date > to) continue
    if (a.noShow) { c.noShows++; continue } // scheduled, didn't turn up: not worked, not credited
    c.shifts++
    if (getHoliday(a.date, CENTERS.find((x) => x.id === a.center)?.country || '')) c.holidays++
    else if (isWeekend(a.date)) c.weekends++  // a holiday on a weekend counts only as a holiday
  }
  const center = CENTERS.find((x) => x.id === getCenter(person))
  for (const l of leaveList(person)) {
    const start = l.from > from ? l.from : from, end = l.to < to ? l.to : to
    for (let d = start; d <= end; d = nextDate(d)) {
      if (isWeekend(d) || (center && getHoliday(d, center.country))) continue
      c[l.type in c ? l.type : 'other']++
    }
  }
  c.credited = c.shifts + c.vacation + c.sick + c.other
  return c
}

function lastDayOf(month) {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

/**
 * One person's on-duty days in the last finished week **Sunday → Saturday** before `today` (on
 * request: it's checked against a US system, whose weeks start on Sunday — the only Sun–Sat week in
 * the app; everything else stays Mon–Sun). Only days with a worked shift (`isWorked`: not cleared,
 * not a no-show) are listed, no clock times (on request). Each row carries the holiday/weekend flag,
 * any leave on the same day and the shifts' comments. `unsaved` = days of the week whose month has
 * no saved schedule (so an empty list isn't mistaken for "didn't work"). Pure, page-local.
 */
function lastUsWeek(person, assignments, savedMonths, today) {
  const [y, m, d] = today.split('-').map(Number)
  const from = plusDaysStr(today, -new Date(Date.UTC(y, m - 1, d)).getUTCDay() - 7) // the Sunday before this week's Sunday
  const days = Array.from({ length: 7 }, (_, i) => plusDaysStr(from, i))
  const to = days[6]
  const home = CENTERS.find((c) => c.id === getCenter(person))
  const mine = assignments.filter((a) => a.personId === person.id && !a.cleared && a.date >= from && a.date <= to)
  const rows = days.map((date) => {
    const shifts = mine.filter((a) => a.date === date && isWorked(a))
    if (!shifts.length) return null
    const center = CENTERS.find((c) => c.id === shifts[0].center) || home
    return {
      date, shifts,
      leave: leaveOn(person, date),
      holiday: center ? getHoliday(date, center.country) : null,
      weekend: isWeekend(date),
    }
  }).filter(Boolean)
  const worked = rows.reduce((n, r) => n + r.shifts.length, 0)
  return {
    from, to, rows, worked, hours: worked * SHIFT_HOURS,
    noShows: mine.filter((a) => a.noShow).length,
    unsaved: days.filter((date) => !savedMonths.has(date.slice(0, 7))),
  }
}

function LastWeekSection({ week }) {
  const notesOf = (r) => {
    const s = []
    if (r.holiday) s.push(<span key="h">🎉 {r.holiday}</span>)
    else if (r.weekend) s.push(<span key="w">Weekend</span>)
    if (r.shifts.length > 1) s.push(<span key="n">{r.shifts.length} shifts</span>)
    if (r.leave) s.push(<span key="l" style={{ color: 'var(--warn)' }}>⚠️ also {leaveType(r.leave.type).label.toLowerCase()} that day</span>)
    const out = s.length ? [<div key="f" className="ws-lw-sub">{s.reduce((acc, x, i) => (i ? [...acc, ' · ', x] : [x]), [])}</div>] : []
    r.shifts.filter((a) => a.comment).forEach((a, i) => out.push(<div key={`m${i}`} className="ws-lw-sub">💬 {a.comment}</div>))
    return out
  }
  const days = week.rows.length
  return (
    <div className="ws-ps-section" style={{ marginTop: 0, marginBottom: 16 }}>
      <h4>On duty last week · Sun {fmtShort(week.from)} – Sat {fmtShort(week.to)}</h4>
      {days ? (
        <div className="ws-ov-wrap ws-ov-full">
          <table className="ws-ov ws-lw">
            <thead>
              <tr>
                <th className="ws-ov-name">Day</th>
                <th className="ws-ov-num">Hours</th>
              </tr>
            </thead>
            <tbody>
              {week.rows.map((r) => (
                <tr key={r.date}>
                  <td className="ws-ov-name">{fmtDate(r.date)}{notesOf(r)}</td>
                  <td className="ws-ov-num">{r.shifts.length * SHIFT_HOURS}h</td>
                </tr>
              ))}
              <tr className="ws-ps-total">
                <td className="ws-ov-name">
                  {days} day{days === 1 ? '' : 's'} on duty
                  {week.noShows > 0 && <span style={{ color: 'var(--bad)', fontWeight: 400 }}> · 🚷 {week.noShows} no-show{week.noShows === 1 ? '' : 's'} (not listed)</span>}
                </td>
                <td className="ws-ov-num">{week.hours}h</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ fontSize: 13, color: 'var(--text-dim)', padding: '4px 0' }}>
          Not on duty in this week.
          {week.noShows > 0 && <span style={{ color: 'var(--bad)' }}> 🚷 {week.noShows} no-show{week.noShows === 1 ? '' : 's'}.</span>}
        </div>
      )}
      {week.unsaved.length > 0 && (
        <div className="ws-ps-note" style={{ color: 'var(--warn)' }}>
          ⚠️ No schedule saved for {week.unsaved.length === 7 ? 'this week' : `${fmtShort(week.unsaved[0])}${week.unsaved.length > 1 ? ` – ${fmtShort(week.unsaved[week.unsaved.length - 1])}` : ''}`}, so those days can't be listed.
        </div>
      )}
      <div className="ws-ps-note">Week runs Sunday to Saturday (US week) — only here; everything else in the app uses Monday to Sunday.</div>
    </div>
  )
}

/**
 * Employee stats (click a stat chip under the center tabs): worked shifts, weekend and holiday
 * shifts, vacation/sick/other leave days and credited days for last month, this month (framed)
 * and this year (Jan → this month). This month uses the on-screen
 * schedule (unsaved edits included); earlier months use saved schedules — same as the Overview.
 * Below: this month's weekend/holiday shift dates, leave, weekly hours, and the balance against
 * colleagues at the same center (computeWorkHistory, same numbers the generator plans with).
 */
function EmployeeStatsModal({ person, month, schedule, weekRows = [], quarterOt = null, schedules, allPeople, onClose }) {
  const loading = !schedules
  const center = CENTERS.find((x) => x.id === getCenter(person))
  const year = month.slice(0, 4)
  const monthEnd = lastDayOf(month)

  const data = useMemo(() => {
    if (!schedules) return null
    const past = schedules.filter((s) => s.month < month)
    const all = [...past.flatMap((s) => s.assignments || []), ...(schedule?.assignments || [])]
    const prev = prevMonth(month)
    const mine = (schedule?.assignments || []).filter((a) => a.personId === person.id && !a.cleared).sort((a, b) => a.date.localeCompare(b.date))
    const worked = mine.filter(isWorked)
    const history = center ? computeWorkHistory(schedules, month, allPeople)[center.id]?.[person.id] : null
    // Last Sun–Sat week before today: every saved month, with the on-screen schedule (unsaved edits) for this one
    const others = schedules.filter((s) => s.month !== month)
    const lastWeek = lastUsWeek(person, [...others.flatMap((s) => s.assignments || []), ...(schedule?.assignments || [])],
      new Set([...others.map((s) => s.month), ...(schedule ? [month] : [])]), todayDate())
    return {
      lastWeek,
      cols: [
        personPeriodStats(person, all, `${prev}-01`, lastDayOf(prev)),
        personPeriodStats(person, all, `${month}-01`, monthEnd),
        personPeriodStats(person, all, `${year}-01-01`, monthEnd),
      ],
      special: worked.filter((a) => isWeekend(a.date) || getHoliday(a.date, CENTERS.find((x) => x.id === a.center)?.country || '')),
      leave: leaveList(person).filter((l) => l.from <= monthEnd && l.to >= `${month}-01`),
      noShows: mine.filter((a) => a.noShow),
      history,
    }
  }, [schedules, schedule, person, month, allPeople])

  const bal = schedule?.balances?.[person.id]
  const rows = [
    ['Shifts worked', 'shifts', (n) => `${n * SHIFT_HOURS}h`],
    ['Weekend shifts', 'weekends'],
    ['National holiday shifts', 'holidays'],
    ['🚷 No-shows', 'noShows'],
    [`${LEAVE_TYPES.vacation.icon} Vacation days`, 'vacation'],
    [`${LEAVE_TYPES.sick.icon} Sick days`, 'sick'],
    [`${LEAVE_TYPES.other.icon} Other leave`, 'other'],
    ['Credited days', 'credited', null, true],
  ]
  const fmtBal = (n, unit) => {
    const v = Math.round(n * 10) / 10
    if (Math.abs(v) < 0.5) return <span style={{ color: 'var(--good)' }}>level with colleagues</span>
    return <span style={{ color: 'var(--warn)' }}>{Math.abs(v)} {unit} {v < 0 ? 'fewer' : 'more'} than colleagues</span>
  }

  return (
    <DraggableModal title={`${person.name} · ${monthLabel(month)}`} onClose={onClose} maxWidth={560} closeButton>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' }}>
        <Avatar photo={person.photo} name={person.name} size={36} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>{person.name}</div>
          <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>
            {center && <><img className="ws-tab-flag" src={flagUrl(center.country)} alt={center.country} /> {center.label}</>}
            {person.role ? ` · ${person.role}` : ''}
          </div>
        </div>
        {bal && <span className="badge" title="Planned when this month was generated: shifts + leave weekdays">🎯 {bal.targetDays} days planned</span>}
      </div>

      {loading ? <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>⏳ Loading all schedules…</div> : (<>
        <LastWeekSection week={data.lastWeek} />

        <div className="ws-ov-wrap">
          <table className="ws-ov ws-ps">
            <thead>
              <tr>
                <th className="ws-ov-name" />
                <th className="ws-ov-num ws-ov-first" title={monthLabel(prevMonth(month))}>{monthLabel(prevMonth(month)).split(' ')[0].slice(0, 3)}</th>
                <th className="ws-ov-num ws-ps-cur" title={`${monthLabel(month)} (this month)`}>{monthLabel(month).split(' ')[0].slice(0, 3)}</th>
                <th className="ws-ov-num" title={`January – ${monthLabel(month)}`}>{year}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, key, sub, strong]) => (
                <tr key={key} className={strong ? 'ws-ps-total' : ''}>
                  <td className="ws-ov-name">{label}</td>
                  {data.cols.map((c, i) => (
                    <td key={i} className={`ws-ov-num ${i === 0 ? 'ws-ov-first' : ''} ${i === 1 ? 'ws-ps-cur' : ''}`}>
                      {c[key] || <span style={{ color: 'var(--text-faint)' }}>0</span>}
                      {sub && c[key] > 0 && <div className="ws-ps-sub">{sub(c[key])}</div>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="ws-ps-section">
          <h4>This month</h4>
          {center && (
            <div className="ws-ps-line">
              <span>Regular time</span>
              <span>{nominalDays(month, center)} days · {nominalDays(month, center) * SHIFT_HOURS}h <span style={{ color: 'var(--text-faint)', fontSize: 12 }}>(40h/week minus national holidays)</span></span>
            </div>
          )}
          {center && OVERTIME_RULES[center.id] && (
            <div className="ws-ps-line">
              <span>Overtime</span>
              {quarterOt ? (
                <span style={{ color: quarterOt.hours > quarterOt.max ? 'var(--bad)' : undefined }}>
                  {quarterOt.hours > quarterOt.max ? '⚠ ' : ''}{quarterLabel(month)}: {quarterOt.hours}h of max {quarterOt.max}h{' '}
                  <span style={{ color: 'var(--text-faint)', fontSize: 12 }}>({quarterOt.shifts} weekend/holiday shift{quarterOt.shifts === 1 ? '' : 's'})</span>
                </span>
              ) : (
                <span>{weekRows.some((r) => r.overOt)
                  ? <span style={{ color: 'var(--bad)' }}>⚠ above {OVERTIME_RULES[center.id].maxHours}h in a week</span>
                  : `max ${OVERTIME_RULES[center.id].maxHours}h per week above regular time`}</span>
              )}
            </div>
          )}
          <div className="ws-ps-line" style={{ alignItems: 'flex-start' }}>
            <span title="40h per week minus 8h per national holiday (Mon–Sat) and per leave weekday">Hours per week</span>
            <span className="ws-ps-tags">
              {weekRows.map((r) => (
                <span key={r.monday} className={`badge ${r.hours > r.ceiling || r.overOt ? 'bad' : r.hours > r.regular ? 'warn' : 'ws-week-ok'}`} title={weekRowText(r)}>
                  {fmtShort(r.monday)}: {r.hours}/{r.regular}h
                </span>
              ))}
            </span>
          </div>
          <div className="ws-ps-line" style={{ alignItems: 'flex-start' }}>
            <span>Weekend &amp; holiday shifts</span>
            <span className="ws-ps-tags">
              {data.special.length === 0 ? <span style={{ color: 'var(--text-faint)' }}>none</span>
                : data.special.map((a) => {
                  const hol = getHoliday(a.date, CENTERS.find((x) => x.id === a.center)?.country || '')
                  return <span key={a.date} className={`badge ${hol ? 'bad' : 'warn'}`} title={hol || 'Weekend'}>{fmtDate(a.date)}{hol ? ` · ${hol}` : ''}</span>
                })}
            </span>
          </div>
          {data.noShows.length > 0 && (
            <div className="ws-ps-line" style={{ alignItems: 'flex-start' }}>
              <span>No-shows</span>
              <span className="ws-ps-tags">
                {data.noShows.map((a) => (
                  <span key={a.date} className="badge bad" title={a.comment || "Didn't turn up — not counted as worked"}>🚷 {fmtDate(a.date)}</span>
                ))}
              </span>
            </div>
          )}
          <div className="ws-ps-line" style={{ alignItems: 'flex-start' }}>
            <span>Leave</span>
            <span className="ws-ps-tags">
              {data.leave.length === 0 ? <span style={{ color: 'var(--text-faint)' }}>none</span>
                : data.leave.map((l) => (
                  <span key={l.id} className="badge" title={l.note || leaveType(l.type).label}>{leaveType(l.type).icon} {fmtLeaveRange(l)}</span>
                ))}
            </span>
          </div>
        </div>

        <div className="ws-ps-section">
          <h4>Compared with {center ? `${center.id} colleagues` : 'colleagues'} (before {monthLabel(month)})</h4>
          {data.history?.months ? (<>
            <div className="ws-ps-line"><span>Days (incl. leave)</span>{fmtBal(data.history.dayBalance, 'days')}</div>
            <div className="ws-ps-line"><span>Weekends &amp; holidays</span>{fmtBal(data.history.specialBalance, 'days')}</div>
            <div className="ws-ps-note">
              Over {data.history.months} full month{data.history.months === 1 ? '' : 's'}
              {data.history.partialMonths ? ` (+${data.history.partialMonths} partial, not counted)` : ''}.
              The schedule evens these out over the next months.
            </div>
          </>) : <div className="ws-ps-note">No earlier full month at this center yet.</div>}
        </div>

        <p className="ws-ps-note" style={{ marginTop: 12 }}>
          Leave counts weekdays only (not weekends or holidays); credited days = shifts + leave days (no-shows aren't credited).
          A holiday on a weekend counts only as a holiday shift, not as a weekend shift. Framed column = this month (unsaved edits included);
          {' '}{year} = Jan – {monthLabel(month).split(' ')[0]}.
        </p>
      </>)}
      <div className="modal-actions">
        <button className="btn primary" onClick={onClose}>Close</button>
      </div>
    </DraggableModal>
  )
}

function ReplaceScheduleModal({ existing, month, onReplace, onCancel }) {
  const when = existing.lastModified?.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  return (
    <DraggableModal title="Replace existing schedule?" onClose={onCancel} maxWidth={460}>
      <p style={{ fontSize: 13.5, lineHeight: 1.6, margin: '0 0 10px' }}>
        A work schedule for <strong>{monthLabel(month)}</strong> is already on SharePoint:{' '}
        <a href={existing.webUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>{existing.name}</a>
        {when && <> — last changed {when}{existing.lastModifiedBy && <> by {existing.lastModifiedBy}</>}</>}.
      </p>
      <p style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text-dim)', margin: 0 }}>
        Replacing it uploads the current version from PeopleOS. The previous file stays in SharePoint's
        version history, where it can be restored.
      </p>
      <div className="modal-actions">
        <button className="btn ghost" onClick={onCancel}>Cancel</button>
        <button className="btn primary" onClick={onReplace} autoFocus>Replace</button>
      </div>
    </DraggableModal>
  )
}
