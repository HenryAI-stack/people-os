import { CENTERS, getCenter, centerHoursForMonth, isWorked } from './scheduleGenerator.js'
import { leaveOn } from './leave.js'
import { getDaysInMonth, getHoliday } from './holidays.js'

// Fills mirror the app's own on-screen colors (--accent for an on-shift chip,
// --warn/--bad tints for weekend/holiday cells in styles.css) rather than the
// arbitrary palette in the reference sheet this was modeled on. Exported (with
// dayCode and EMPLOYEE_COLORS below) so scripts/send-schedule-email.mjs can
// render an identically-colored PDF without duplicating this classification
// logic — only the ARGB-to-RGB-hex conversion differs between the two renderers.
export const FILL_SHIFT   = 'FFF3D9BE' // light --accent tint — on shift this day
export const FILL_HOLIDAY = 'FFF3C7C2' // light --bad tint — public holiday, not on shift
export const FILL_DAYOFF  = 'FFEDEFF2' // neutral — day off, not on shift
export const FILL_LEAVE   = 'FFD5EDDA' // light green — vacation / sick / other leave (leave.js)
// Legend shows V only, as "Vacation" (on request: SL / L / NS are no longer explained in row 3).
const LEAVE_CODE = 'V'
export const LEAVE_LEGEND = [LEAVE_CODE, FILL_LEAVE, 'Vacation']
const HEADER_FILL  = 'FF497A7C'
const TITLE_COLOR  = 'FF1F2937'

// Cycling categorical palette for the "Employee name" cell only — purely to make
// adjacent rows easier to tell apart at a glance. Deliberately pastel/light so it
// never competes with the S/D/H fills used on the day cells further right.
export const EMPLOYEE_COLORS = [
  'FFDCE6F1', 'FFE2EFDA', 'FFFCE4D6', 'FFEAD1DC',
  'FFD9E1F2', 'FFDDEBF7', 'FFFFF2CC', 'FFE1D5E7',
]

function fill(argb) {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } }
}

function thinBorder(color = 'FFFFFFFF') {
  const side = { style: 'thin', color: { argb: color } }
  return { top: side, bottom: side, left: side, right: side }
}

/**
 * One [code, fill] per person per day, for the Excel file and the emailed PDF (both shared with
 * the team, so on request they don't reveal no-shows or sick leave):
 * - 'S' (on shift) when they have a non-cleared assignment that date/center — a no-show
 *   (`noShow`) included: the files show the plan, like the SharePoint On-duty calendar
 * - 'H' (holiday) when it's a public holiday for that center's country and
 *   they aren't on shift
 * - 'V' for any leave from `person.leave` (vacation, sick or other) when not on shift
 * - 'D' (day off) otherwise — including weekends and cleared assignments
 * `person` is optional; without it leave isn't shown. The app's own views still tell
 * no-shows and the leave types apart.
 */
export function dayCode(dateStr, center, personId, assignmentMap, person = null) {
  const mine = (assignmentMap[`${dateStr}|${center.id}`] || [])
    .filter((a) => a.personId === personId && !a.cleared)
  if (mine.length) return ['S', FILL_SHIFT]
  const leave = person && leaveOn(person, dateStr)
  if (leave) return [LEAVE_CODE, FILL_LEAVE]
  if (getHoliday(dateStr, center.country)) return ['H', FILL_HOLIDAY]
  return ['D', FILL_DAYOFF]
}

function addLegend(sheet, row, hours) {
  const items = [
    ['S', FILL_SHIFT,   `Shift ${hours}`],
    ['D', FILL_DAYOFF,  'Day Off'],
    ['H', FILL_HOLIDAY, 'Holiday'],
    LEAVE_LEGEND,
  ]
  let col = 2 // B
  for (const [code, argb, label] of items) {
    const codeCell = sheet.getCell(row, col)
    codeCell.value = code
    codeCell.font = { bold: true, size: 12 }
    codeCell.fill = fill(argb)
    codeCell.alignment = { horizontal: 'center', vertical: 'center' }
    const labelStart = col + 1
    const labelEnd = col + (label.length > 20 ? 5 : 3)
    sheet.mergeCells(row, labelStart, row, labelEnd)
    const labelCell = sheet.getCell(row, labelStart)
    labelCell.value = label
    labelCell.alignment = { vertical: 'center' }
    col = labelEnd + 2 // one gap column between legend items
  }
}

function buildCenterSheet(workbook, center, people, month, schedule) {
  const days = getDaysInMonth(month)
  const sheet = workbook.addWorksheet(center.id, {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 7 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1 },
  })

  const assignmentMap = {}
  for (const a of schedule?.assignments || []) {
    const key = `${a.date}|${a.center}`
    if (!assignmentMap[key]) assignmentMap[key] = []
    assignmentMap[key].push(a)
  }

  const monthLabel = new Date(`${month}-01`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

  // Row 1 — title, merged across every day column (A..last day column)
  const lastCol = 1 + days.length
  sheet.mergeCells(1, 1, 1, lastCol)
  const title = sheet.getCell(1, 1)
  const hours = centerHoursForMonth(center, month)
  title.value = `${center.label} | ${monthLabel} | Shift ${hours.label}`
  title.font = { bold: true, size: 16, color: { argb: TITLE_COLOR } }
  title.alignment = { horizontal: 'left' }
  sheet.getRow(1).height = 26

  // Row 3 — legend
  addLegend(sheet, 3, hours.mixed ? '(hours above)' : hours.label)
  sheet.getRow(3).height = 24

  // Row 6 — weekday abbreviations, Row 7 — "Employee name" + real dates (d-mmm)
  const weekdayRow = sheet.getRow(6)
  const dateRow = sheet.getRow(7)
  dateRow.getCell(1).value = 'Employee name'
  dateRow.getCell(1).font = { bold: true }
  dateRow.getCell(1).alignment = { vertical: 'center' }

  days.forEach((dateStr, i) => {
    const col = i + 2
    const d = new Date(dateStr)
    const wd = weekdayRow.getCell(col)
    wd.value = d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' })
    wd.font = { bold: true, size: 10 }
    wd.alignment = { horizontal: 'center' }

    const dc = dateRow.getCell(col)
    dc.value = d // real date, not a string — number format renders it as "1-Oct"
    dc.numFmt = 'd-mmm'
    dc.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    dc.fill = fill(HEADER_FILL)
    dc.alignment = { horizontal: 'center', vertical: 'center' }
  })
  weekdayRow.height = 18
  dateRow.height = 22

  // Rows 8+ — one per person
  people.forEach((person, i) => {
    const row = sheet.getRow(8 + i)
    row.height = 22
    const nameCell = row.getCell(1)
    nameCell.value = person.name
    nameCell.font = { bold: true }
    nameCell.alignment = { horizontal: 'left', vertical: 'center', indent: 1 }
    nameCell.fill = fill(EMPLOYEE_COLORS[i % EMPLOYEE_COLORS.length])

    days.forEach((dateStr, di) => {
      const [code, argb] = dayCode(dateStr, center, person.id, assignmentMap, person)
      const cell = row.getCell(di + 2)
      cell.value = code
      cell.fill = fill(argb)
      cell.alignment = { horizontal: 'center', vertical: 'center' }
      cell.border = thinBorder()
      cell.font = { bold: true }
    })
  })

  sheet.getColumn(1).width = 25
  // 7 rather than the ~5.5 that fits the 1-char S/D/H code alone: Excel renders a
  // numeric/date cell as '####' instead of truncating when the column is too
  // narrow for its formatted value, and the 'd-mmm' header (e.g. "30-Sep") needs
  // more room than the day letters below it.
  for (let i = 2; i <= lastCol; i++) sheet.getColumn(i).width = 7

  const footerRow = 9 + people.length
  const footer = sheet.getCell(footerRow, 1)
  sheet.mergeCells(footerRow, 1, footerRow, lastCol)
  footer.value = `Generated by PeopleOS on ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`
  footer.font = { italic: true, size: 9, color: { argb: 'FF666666' } }
}

/** Populates an existing (caller-constructed) ExcelJS workbook with one sheet
 * per support center — one row per person, S/D/H letter codes matching the
 * on-screen colors, a legend, and a weekday+date header row. Split out from
 * downloadScheduleExcel so scripts/send-schedule-email.mjs can build the exact
 * same workbook server-side (for emailing) without duplicating this layout
 * logic — that script constructs its own ExcelJS.Workbook (a plain top-level
 * import works fine in Node) and passes it in here. */
export function buildScheduleWorkbook(workbook, month, people, schedule) {
  for (const center of CENTERS) {
    const centerPeople = people.filter((p) => getCenter(p) === center.id)
    if (!centerPeople.length) continue
    buildCenterSheet(workbook, center, centerPeople, month, schedule)
  }
  return workbook
}

/** Builds and downloads the monthly schedule as a multi-sheet .xlsx — one sheet
 * per support center, styled to match the app's on-screen shift/day-off/holiday
 * colors, with a legend, weekday+date header row, and one row per person.
 * exceljs (~270KB gzipped) is dynamically imported here rather than at the top
 * of the file, so it's only ever downloaded when someone actually exports —
 * not added to every page's bundle. */
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** File name for a month's schedule — the same for the download and the SharePoint upload. */
export function scheduleFileName(month) { return `work-schedule-${month}.xlsx` }

/**
 * Builds the schedule .xlsx in the browser (exceljs dynamically imported — its own chunk).
 * Shared by "Export Excel" (download) and "Upload to SharePoint", so both produce the same file.
 */
export async function buildScheduleExcelFile(month, people, schedule) {
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'PeopleOS'
  workbook.created = new Date()

  buildScheduleWorkbook(workbook, month, people, schedule)

  const buffer = await workbook.xlsx.writeBuffer()
  return { buffer, filename: scheduleFileName(month), mimeType: XLSX_MIME }
}

export async function downloadScheduleExcel(month, people, schedule) {
  const { buffer, filename, mimeType } = await buildScheduleExcelFile(month, people, schedule)
  const blob = new Blob([buffer], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

// ── "Overtime holidays" export ─────────────────────────────────────────────
// Overtime payment request: everyone who worked a national holiday of their center's
// country in the month, one sheet per center. Modelled on the Mexico HR template
// ("Solicitud de pago de horas extra"), translated to English.
export const OVERTIME_HOURS_PER_SHIFT = 8
export const OVERTIME_COMMENT = '24/7 Ops duty'
const OT_RED   = 'FFC00000' // template's title/header fill
const OT_ROW   = 'FFFFF2CC' // template's data-row fill
const OT_FONT  = 'Calibri'

/** Pure: per center, the worked shifts (not cleared, not a no-show) on that center's national holidays this month,
 * filled from the person's profile (personalNumber, name). Date-sorted, then name. */
export function holidayOvertimeRows(month, schedule, allPeople) {
  const byId = new Map((allPeople || []).map((p) => [p.id, p]))
  const out = {}
  for (const center of CENTERS) out[center.id] = []
  for (const a of schedule?.assignments || []) {
    if (!isWorked(a) || !a.personId || !a.date?.startsWith(month)) continue
    const center = CENTERS.find((c) => c.id === a.center)
    if (!center) continue
    const holiday = getHoliday(a.date, center.country)
    if (!holiday) continue
    const p = byId.get(a.personId)
    out[center.id].push({
      personId: a.personId,
      id: (p?.personalNumber || '').trim(),
      name: p?.name || a.personName || '',
      date: a.date,
      holiday,
      hours: OVERTIME_HOURS_PER_SHIFT,
      comment: OVERTIME_COMMENT,
    })
  }
  for (const rows of Object.values(out)) rows.sort((x, y) => x.date.localeCompare(y.date) || x.name.localeCompare(y.name))
  return out
}

const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December']
/** "2026-11" → "ULS_Overtime_247_November2026.xlsx" (month name + year of the exported month). */
export function overtimeFileName(month) {
  const [y, m] = month.split('-').map(Number)
  return `ULS_Overtime_247_${MONTH_NAMES[m - 1]}${y}.xlsx`
}

function buildOvertimeSheet(workbook, center, rows) {
  const sheet = workbook.addWorksheet(center.id, {
    views: [{ state: 'frozen', ySplit: 2 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  })
  sheet.columns = [{ width: 14 }, { width: 30 }, { width: 19 }, { width: 20 }, { width: 34 }]

  sheet.mergeCells('A1:E1')
  const title = sheet.getCell('A1')
  title.value = `Overtime payment request - ${center.id}`
  title.font = { name: OT_FONT, bold: true, size: 15, color: { argb: 'FFFFFFFF' } }
  title.fill = fill(OT_RED)
  title.alignment = { horizontal: 'center', vertical: 'middle' }
  sheet.getRow(1).height = 28

  const header = sheet.getRow(2)
  header.values = ['ID', 'Full name', 'Overtime date', 'Overtime hours', 'Comments']
  header.height = 34
  header.eachCell((c) => {
    c.font = { name: OT_FONT, bold: true, size: 11, color: { argb: 'FFFFFFFF' } }
    c.fill = fill(OT_RED)
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
  })

  rows.forEach((r, i) => {
    const [y, m, d] = r.date.split('-').map(Number)
    const row = sheet.getRow(3 + i)
    // ID as text so leading zeros survive (as the template's instructions ask)
    row.values = [r.id, r.name, new Date(Date.UTC(y, m - 1, d)), r.hours, r.comment]
    row.eachCell({ includeEmpty: true }, (c, col) => {
      if (col > 5) return
      c.font = { name: OT_FONT, size: 11 }
      c.fill = fill(OT_ROW)
      c.alignment = { vertical: 'middle', wrapText: col === 5 }
    })
    row.getCell(3).numFmt = 'dd/mm/yyyy'
    row.getCell(4).numFmt = '0.00'
    if (!r.id) row.getCell(1).note = 'Personal number missing in PeopleOS profile'
  })
  if (!rows.length) {
    const c = sheet.getCell('A3')
    c.value = 'No shifts on national holidays this month.'
    c.font = { name: OT_FONT, italic: true, size: 11, color: { argb: 'FF6B7280' } }
  }
}

/** Builds the overtime .xlsx; returns the file plus who's missing a personal number. */
export async function buildOvertimeExcelFile(month, schedule, allPeople) {
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'PeopleOS'
  workbook.created = new Date()
  const rowsByCenter = holidayOvertimeRows(month, schedule, allPeople)
  for (const center of CENTERS) buildOvertimeSheet(workbook, center, rowsByCenter[center.id])
  const all = Object.values(rowsByCenter).flat()
  const missingId = [...new Set(all.filter((r) => !r.id).map((r) => r.name))]
  const buffer = await workbook.xlsx.writeBuffer()
  return { buffer, filename: overtimeFileName(month), mimeType: XLSX_MIME, count: all.length, missingId }
}

export async function downloadOvertimeExcel(month, schedule, allPeople) {
  const res = await buildOvertimeExcelFile(month, schedule, allPeople)
  const url = URL.createObjectURL(new Blob([res.buffer], { type: res.mimeType }))
  const a = document.createElement('a')
  a.href = url; a.download = res.filename
  document.body.appendChild(a); a.click(); a.remove()
  URL.revokeObjectURL(url)
  return res
}
