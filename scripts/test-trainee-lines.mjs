#!/usr/bin/env node
// Checklist lines for trainees only (Ensura Clean, 2026-12-12: "lines that
// only trainees see, which drop off when the person is moved from Trainee to
// Cleaner"; rinse-base-app job_checklist_items.trainee_only and
// address_checklist_templates.trainee_only).
//
// Runs the REAL src/lib/traineeLines.ts and src/lib/leftToDo.ts under Node's
// type stripping (both pure), and checks:
//   • who sees a trainee line: trainees and the office (owner, admin, manager,
//     dispatcher), by the role as it is now; nobody else (cleaners, lead
//     cleaners, inspectors, maintenance, laundry); the office list is
//     jobScope's OFFICE_ROLES;
//   • only an explicit trainee_only = true makes one (a row read before the
//     column, or saved without it, is a normal line);
//   • a trainee line never counts toward done: not in a room's count, its
//     green tick, its sign-off, the rooms total or "Left to do", so a trainee
//     (who sees the line) and a cleaner (who doesn't) get the same rooms state;
// and, in the source, that the checklist reads carry the column, the card
// filters by the viewer's role in one place after queued writes are laid
// over, the screen counts only what counts and marks the line, nothing on the
// phone writes the flag, and the chip label is in English, Spanish and
// Portuguese. The real card, by role, with no signal and on a clean never
// seeded, runs in scripts/test-offline-day-pack.mjs (checklistTraineeLinesByRole).
//
// Usage: node scripts/test-trainee-lines.mjs
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0, fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const read = p => readFileSync(join(repo, p), 'utf8')
const T = await import(join(repo, 'src/lib/traineeLines.ts'))
const L = await import(join(repo, 'src/lib/leftToDo.ts'))
const { OFFICE_ROLES } = await import(join(repo, 'src/lib/jobScope.ts'))

// ── Who sees a trainee line ─────────────────────────────────────────────────
const SEE = ['trainee', 'owner', 'admin', 'manager', 'dispatcher']
const DONT = ['cleaner', 'lead_cleaner', 'inspector', 'maintenance', 'laundry_attendant', 'Trainee', '', null, undefined]
check('trainees and the office see trainee lines', SEE.map(T.traineeLinesVisible), SEE.map(() => true))
check('…cleaners, lead cleaners, inspectors, maintenance, laundry and an unknown role don\'t', DONT.map(T.traineeLinesVisible), DONT.map(() => false))
check('the office part is jobScope\'s OFFICE_ROLES (one list of who the office is)',
  T.TRAINEE_LINE_VIEWERS.filter(r => r !== 'trainee').sort(), [...OFFICE_ROLES].sort())
check('only an explicit trainee_only = true is a trainee line',
  [{ trainee_only: true }, { trainee_only: false }, {}, { trainee_only: 'true' }, { trainee_only: 1 }, null, undefined].map(T.isTraineeLine),
  [true, false, false, false, false, false, false])

const lines = [
  { id: 'a', title: 'Wipe counters' },
  { id: 't1', title: 'Show your lead the oven first', trainee_only: true },
  { id: 'b', title: 'Mop floors', trainee_only: false },
  { id: 't2', title: 'Ask before using bleach', trainee_only: true },
]
check('a trainee sees every line, in order', T.linesForViewer(lines, 'trainee').map(i => i.id), ['a', 't1', 'b', 't2'])
check('…the owner too', T.linesForViewer(lines, 'owner').map(i => i.id), ['a', 't1', 'b', 't2'])
check('a cleaner the others, in order', T.linesForViewer(lines, 'cleaner').map(i => i.id), ['a', 'b'])
check('…the same person, moved from Trainee to Cleaner: the lines drop off at once (nothing stored per person)',
  [T.linesForViewer(lines, 'trainee').length, T.linesForViewer(lines, 'cleaner').length], [4, 2])
check('…a lead cleaner the others', T.linesForViewer(lines, 'lead_cleaner').map(i => i.id), ['a', 'b'])
check('only the other lines count toward done', T.countedLines(lines).map(i => i.id), ['a', 'b'])

// ── Rooms: a trainee line never counts ──────────────────────────────────────
const EXTRA = 'Extra tasks'
const rooms = [
  { id: 'k', name: 'Kitchen', room_type: 'kitchen', instance_no: 1 },
  { id: 'b1', name: '', room_type: 'bedroom', instance_no: 1, execution_mode: 'room_complete' },
  { id: 'tr', name: 'Trainee reminders', room_type: 'other', instance_no: 1 },
  { id: 'pa', name: 'Patio', room_type: 'outdoor', instance_no: 1 },
]
const items = [
  { id: 'k1', room_uid: 'k', item_kind: 'task' },
  { id: 'k2', room_uid: 'k', item_kind: 'verify', result: null },
  { id: 'kt', room_uid: 'k', item_kind: 'task', trainee_only: true },
  { id: 'kq', room_uid: 'k', item_kind: 'task', question: 'number', answer: null, trainee_only: true },
  { id: 'kv', room_uid: 'k', item_kind: 'verify', result: 'issue', trainee_only: true },
  { id: 'b1a', room_uid: 'b1', item_kind: 'task' },
  { id: 'b1q', room_uid: 'b1', item_kind: 'task', question: 'yes_no', answer: null, trainee_only: true },
  { id: 'tr1', room_uid: 'tr', item_kind: 'task', trainee_only: true },
  { id: 'tr2', room_uid: 'tr', item_kind: 'task', trainee_only: true },
  { id: 'pat', room_uid: 'pa', item_kind: 'task', trainee_only: true },
]
const evidence = [{ id: 'e1', room_id: 'pa', required: true, photo_url: null }]
const deps = (over = {}) => ({
  checked: {}, evidence, signoffs: {},
  notOwed: () => false,
  questionType: i => i.question ?? null,
  countsLine: T.countsTowardDone,
  ...over,
})
const asTrainee = L.groupRooms(rooms, T.linesForViewer(items, 'trainee'), evidence, 'detailed', EXTRA)
const asCleaner = L.groupRooms(rooms, T.linesForViewer(items, 'cleaner'), evidence, 'detailed', EXTRA)
check('a trainee sees the room of trainee lines; a cleaner doesn\'t (Patio stays for its photo)',
  [asTrainee.map(g => g.name), asCleaner.map(g => g.name)],
  [['Kitchen', 'Primary Bedroom', 'Trainee reminders', 'Patio'], ['Kitchen', 'Primary Bedroom', 'Patio']])
const kitchen = asTrainee.find(g => g.key === 'k')
check('a room\'s count leaves the trainee lines out (2 lines, not 5)', L.roomState(kitchen, deps()).lines, 2)
check('…its other lines done: green, with the trainee task, question and check untouched',
  L.roomState(kitchen, deps({ checked: { k1: true, k2: true } })).complete, true)
check('…a ticked trainee line isn\'t a done line', L.roomState(kitchen, deps({ checked: { kt: true } })).doneTasks, 0)
check('…an issue found on a trainee check still shows on the room', L.roomState(kitchen, deps()).issues, 1)
const bed = asTrainee.find(g => g.key === 'b1')
check('a room signed off as a whole: its unanswered trainee question doesn\'t hold it',
  [L.roomState(bed, deps()).complete, L.roomState(bed, deps({ signoffs: { b1: 'x' } })).complete, L.roomState(bed, deps({ signoffs: { b1: 'x' } })).questionsLeft],
  [false, true, 0])
const reminders = asTrainee.find(g => g.key === 'tr')
check('a room of trainee lines only: in no total, never green, whatever is ticked',
  [L.roomState(reminders, deps()).inTotals, L.roomState(reminders, deps({ checked: { tr1: true, tr2: true } })).complete, L.roomState(reminders, deps()).lines],
  [false, false, 0])
const patio = asTrainee.find(g => g.key === 'pa')
check('…but one with a photo to take is a photos-only room, as on a cleaner\'s phone',
  [L.roomState(patio, deps()).inTotals, L.roomState(patio, deps()).lines, L.roomState(patio, deps()).req], [true, 0, { total: 1, done: 0 }])

const summary = (shown, d) => {
  const left = L.leftToDo(shown, d)
  return { total: left.roomsTotal, done: left.roomsDone, photos: left.photosLeft,
    rooms: left.rooms.map(r => [r.name, r.itemsLeft, r.photosLeft, r.needsSignoff, r.questionsLeft]) }
}
check('Left to do: the trainee lines are never what\'s left; the trainee-only room isn\'t listed or counted',
  summary(asTrainee, deps()),
  { total: 3, done: 0, photos: 1, rooms: [['Kitchen', 2, 0, false, 0], ['Primary Bedroom', 0, 0, true, 0], ['Patio', 0, 1, false, 0]] })
for (const [name, d] of [
  ['nothing done', deps()],
  ['the other lines done', deps({ checked: { k1: true, k2: true }, signoffs: { b1: 'x' } })],
  ['the trainee lines done, the others not', deps({ checked: { kt: true, tr1: true, tr2: true, pat: true } })],
  ['everything done but the photo', deps({ checked: { k1: true, k2: true, kt: true, tr1: true, tr2: true }, signoffs: { b1: 'x' } })],
  ['everything done', deps({ checked: { k1: true, k2: true }, signoffs: { b1: 'x' }, evidence: [{ ...evidence[0], photo_url: 'p.jpg' }] })],
]) {
  check(`a trainee and a cleaner get the same rooms state: ${name}`, summary(asTrainee, d), summary(asCleaner, d))
}

// ── The source ──────────────────────────────────────────────────────────────
const reads = read('src/lib/jobReads.ts')
check('the clean\'s rows are read with the flag (one saved copy for every viewer)',
  reads.includes(".select('id, room, task, sort_order, completed, photo_required, room_id, item_kind, level, result, issue_note, trainee_only')"), true)
check('…and so are the property\'s lines (the fallback for a clean never seeded)',
  reads.includes(".select('id, room, title, sort_order, requires_photo, trainee_only')"), true)

const card = read('src/lib/checklistCard.ts')
check('the card carries the flag onto each line, from the rows and from the property\'s lines',
  [card.includes('trainee_only: r.trainee_only === true, photo_asked: '), card.includes('trainee_only: item.trainee_only === true }))')], [true, true])
const filterAt = card.indexOf('const shown = linesForViewer(items, role)')
check('…and drops what the viewer\'s role doesn\'t see in ONE place, after queued writes are laid over and after the fallbacks',
  [filterAt > card.indexOf("const rows = await overlayPending('job_checklist_items'"), filterAt > card.indexOf('defaults.map(d => ({ ...d }))'),
   (card.match(/linesForViewer\(/g) ?? []).length, (card.match(/viewOf\(parts\((?:reads|settled)\), job, user\?\.role, /g) ?? []).length],
  [true, true, 1, 2])
check('…a hidden line\'s tick goes with it', /for \(const id of Object\.keys\(checked\)\) if \(!ids\.has\(id\)\) delete checked\[id\]/.test(card), true)

const screen = read('src/screens/JobDetailScreen.tsx')
check('the screen\'s counts and bar are of the lines that count',
  [screen.includes('const countedChecklist = countedLines(checklist)'),
   screen.includes('const completedCount = countedChecklist.filter(i => checked[i.id]).length'),
   screen.includes('const allChecked = countedChecklist.every(i => checked[i.id])'),
   screen.includes('const progressPct = countedChecklist.length ? Math.round((completedCount / countedChecklist.length) * 100) : 0'),
   screen.includes('`${completedCount}/${countedLines(roomChecklist).length}`'),
   /Object\.values\(checked\)/.test(screen)],
  [true, true, true, true, true, false])
check('…both room readers (the card, the paused card\'s Left to do) pass the same rule',
  (screen.match(/questionType, countsLine: countsTowardDone \}/g) ?? []).length, 2)
check('…the rooms total and a room\'s count leave trainee-only rooms and lines out',
  [screen.includes('const counting = shown.filter(g => stateOf(g).inTotals)'),
   screen.includes('`${t(\'turnover_rooms_done\')} ${roomsDone}/${counting.length}`'),
   screen.includes('`${st.doneTasks + st.answered}/${st.lines}`'),
   screen.includes('/${g.items.length}`')],
  [true, true, true, false])
check('…and a check at Complete with no signal never asks a trainee line for a clip',
  screen.includes('videoLinesMissing(countedLines(checklist), lineClipStates(lineClipsServer, onPhone))'), true)
check('a trainee line is marked on all four kinds of row (task, Check, room-complete, question)',
  (screen.match(/\{traineeChip\(item\)\}/g) ?? []).length, 4)
check('…with the label in the crew\'s language', /function traineeChip\(item: any\) \{\s*if \(!isTraineeLine\(item\)\) return null[\s\S]{0,200}t\('trainee_line'\)/.test(screen), true)

// Crew never write the flag (the database refuses it). Only the reads, the
// card and lib/traineeLines name the column; no screen or write does.
const files = []
const walk = d => { for (const f of readdirSync(join(repo, d))) {
  const p = `${d}/${f}`
  if (statSync(join(repo, p)).isDirectory()) { if (f !== '__tests__') walk(p) } else if (/\.(ts|tsx)$/.test(f)) files.push(p)
} }
walk('src')
check('nothing on the phone but the reads, the card and lib/traineeLines names trainee_only (nothing writes it)',
  files.filter(f => read(f).includes('trainee_only')).sort(), ['src/lib/checklistCard.ts', 'src/lib/jobReads.ts', 'src/lib/traineeLines.ts'])
check('…App.tsx neither', read('App.tsx').includes('trainee_only'), false)

// i18n.ts imports AsyncStorage: copied with that one import stubbed out (as test-i18n does).
const work = mkdtempSync(join(tmpdir(), 'trainee-lines-test-'))
let translations
try {
  writeFileSync(join(work, 'i18n.ts'), read('src/lib/i18n.ts').replace(
    "import AsyncStorage from '@react-native-async-storage/async-storage'",
    'const AsyncStorage = { getItem: async (_k: string) => null, setItem: async (_k: string, _v: string) => {} }'))
  ;({ translations } = await import(join(work, 'i18n.ts')))
} finally {
  rmSync(work, { recursive: true, force: true })
}
check('the chip says Trainee / Aprendiz / Aprendiz', ['en', 'es', 'pt'].map(l => translations[l].trainee_line), ['Trainee', 'Aprendiz', 'Aprendiz'])

// ── A trainee line that asks for a photo (Ensura Clean, 2026-12-13) ────────
check('only a trainee line with photo_asked = true asks for a photo',
  [{ trainee_only: true, photo_asked: true }, { trainee_only: true, photo_asked: false }, { trainee_only: true },
   { trainee_only: false, photo_asked: true }, { photo_asked: true }, { trainee_only: true, photo_asked: 'true' }, null].map(T.asksForPhoto),
  [true, false, false, false, false, false, false])
check('a photo from a trainee line or a walkthrough line starts hidden from the client; any other line\'s, or no line\'s, shown',
  [{ trainee_only: true }, { trainee_only: true, photo_asked: true }, { walkthrough: true }, { trainee_only: false }, {}, null, undefined].map(T.photoStartsVisibleToClient),
  [false, false, false, true, true, true, true])
check('the ask is its own read of the clean\'s rows (a server without the column: none ask)',
  /photoAskRead = \(jobId: string\): CacheRead => \(\{\s*key: `photoask:\$\{jobId\}`,\s*q: \(\) => supabase\.from\('job_checklist_items'\)\s*\.select\('id'\)\s*\.eq\('job_id', jobId\)\.eq\('photo_asked', true\),/.test(reads), true)
check('…in the day pack for cleans, and pruned with its clean',
  [reads.includes('...(!isTask ? [photoAskRead(job.id)] : []),'), /'linevids',\s*\/\/ lib\/traineeLines: the clean's trainee lines that ask for a photo\s*'photoask',/.test(reads)], [true, true])
check('the card reads it beside the rows and marks only trainee lines that ask',
  [card.includes('readSoon(photoAskRead(job.id), wait),'), card.includes('photoAsks: r[10].data,'),
   card.includes("const photoAsked = new Set(list(p.photoAsks).map((r: any) => r?.id))"),
   card.includes('photo_asked: r.trainee_only === true && photoAsked.has(r.id) }')], [true, true, true, true])
check('the screen says Photo asked under the line until a photo is taken',
  /function traineeChip\(item: any\) \{[\s\S]{0,300}if \(!asksForPhoto\(item\) \|\| itemPhotos\[item\.id\] > 0\) return chip[\s\S]{0,250}t\('trainee_photo_asked'\)/.test(screen), true)
check('…and a Check line or a room done as a whole gets a photo button when it asks (a Do line and a question have one)',
  (screen.match(/\{askedPhotoButton\(item\)\}/g) ?? []).length, 2)
check('…a button that never blocks: no requires_photo, no alert, just the photo screen',
  /function askedPhotoButton\(item: any\) \{\s*if \(!asksForPhoto\(item\)\) return null[\s\S]{0,400}onPress=\{\(\) => \{ setActivePhotoItem\(item\); setShowPhotos\(true\) \}\}/.test(screen)
  && !/function askedPhotoButton[\s\S]{0,600}requires_photo/.test(screen), true)
const photosScreen = read('src/screens/JobPhotosScreen.tsx')
check('the photo screen starts a trainee line\'s photo hidden from the client (the crew member can still show it)',
  [photosScreen.includes('const [visibleToClient, setVisibleToClient] = useState(photoStartsVisibleToClient(preselectedItem))'),
   photosScreen.includes('setVisibleToClient(')], [true, true])
check('nothing on the phone but the reads, the card and lib/traineeLines names photo_asked (nothing writes it)',
  files.filter(f => /\bphoto_asked\b/.test(read(f))).sort(), ['src/lib/checklistCard.ts', 'src/lib/jobReads.ts', 'src/lib/traineeLines.ts'])
check('the ask says Photo asked / Foto pedida / Foto pedida', ['en', 'es', 'pt'].map(l => translations[l].trainee_photo_asked), ['Photo asked', 'Foto pedida', 'Foto pedida'])

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
