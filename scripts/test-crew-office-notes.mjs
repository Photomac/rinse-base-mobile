#!/usr/bin/env node
// A crew member's note for the office (CKS Perfections, Catherine 2026-12-17;
// rinsebase-app migration 20261218031638_crew_office_notes).
//
// Runs the REAL src/lib/crewOfficeNotes.ts under Node's type stripping and checks:
//   • every job but a task sends the box to the office; a task keeps the old
//     append to Job notes (its write-up, which the incident and return-visit
//     flows read);
//   • what is sent: trimmed, at most 2,000 characters, nothing for an empty
//     box; only the five columns the table takes from the crew, the id made on
//     the phone; a client portal or owner link is refused;
//   • sent notes list newest first, one still on the phone on top;
// and, in the job screen, that:
//   • Send writes through the offline queue as an insert that a replay can't
//     double (upsert on id, ignoreDuplicates), in the crew member's own name
//     and company;
//   • Complete (and a held clean) sends what's still in the box the same way,
//     before the Complete, and falls back to Job notes only if the office
//     can't take it; a task still appends;
//   • a portal link stops Complete before anything is written;
//   • the card says only the office reads them and shows the office's seen
//     mark; English, Spanish and Portuguese have the wording.
//
// Usage: node scripts/test-crew-office-notes.mjs
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(repo, p), 'utf8')
let pass = 0, fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}

const { OFFICE_NOTE_MAX, sendsToOffice, hasPortalLink, officeNoteText, officeNoteRow, sortSent } = await import(join(repo, 'src/lib/crewOfficeNotes.ts'))

console.log('\nwhich jobs send it to the office')
check('a clean, an inspection, a laundry run, a departure check: to the office',
  ['clean', 'inspection', 'laundry_run', 'departure_check'].map(t => sendsToOffice({ job_type: t })), [true, true, true, true])
check('a clean read without job_type (older rows)', sendsToOffice({}), true)
check('a task (repair visits included) keeps Job notes', sendsToOffice({ job_type: 'task' }), false)
check('no job', sendsToOffice(null), false)

console.log('\nwhat is sent')
check('trimmed', officeNoteText('  Put ornaments up \n'), 'Put ornaments up')
check('an empty or blank box sends nothing', [officeNoteText(''), officeNoteText('   \n '), officeNoteText(null)], [null, null, null])
check('2,000 characters at most (the table\'s limit)', [OFFICE_NOTE_MAX, officeNoteText('x'.repeat(2500)).length], [2000, 2000])
check('only the five columns the table takes from the crew',
  officeNoteRow({ id: 'job-1', tenant_id: 'ten-1' }, 'user-1', 'Hall bulb out', 'note-1'),
  { id: 'note-1', tenant_id: 'ten-1', job_id: 'job-1', author_id: 'user-1', note: 'Hall bulb out' })
check('a client portal or owner link is refused, a normal URL is not',
  [hasPortalLink('see https://cks.rinsebase.com/my-cleanings/abcDEF123456'), hasPortalLink('/my-property/xyz98765abc'), hasPortalLink('/enroll-autopay/AAAAbbbb1'),
   hasPortalLink('photo at https://example.com/pic.jpg'), hasPortalLink('my-cleanings later'), hasPortalLink(null)],
  [true, true, true, false, false, false])
check('newest first, one still on the phone on top', sortSent([
  { id: 'a', note: '', created_at: '2026-12-17T10:00:00Z', seen_at: null },
  { id: 'b', note: '', created_at: null, seen_at: null },
  { id: 'c', note: '', created_at: '2026-12-17T12:00:00Z', seen_at: '2026-12-17T13:00:00Z' },
]).map(r => r.id), ['b', 'c', 'a'])

console.log('\nthe job screen')
const screen = read('src/screens/JobDetailScreen.tsx')
const send = screen.slice(screen.indexOf('async function sendOfficeNote('), screen.indexOf('async function onSendOfficeNote('))
check('Send goes through the offline queue as an insert a replay can\'t double',
  /writeThrough\(\{\s*table: 'crew_office_notes', op: 'upsert', onConflict: 'id', ignoreDuplicates: true,/.test(send), true)
check('…in the crew member\'s own name and company, with an id made on the phone',
  [send.includes('const id = uuid4()'), send.includes('officeNoteRow({ id: job.id, tenant_id: user.tenant_id }, user.id, note, id)')], [true, true])
const box = screen.slice(screen.indexOf('async function boxNoteValues('), screen.indexOf('function noteValues('))
check('Complete sends what\'s left in the box to the office; a task appends to Job notes',
  [box.includes('if (!sendsToOffice(job)) return noteValues()'), box.includes('const r = await sendOfficeNote(notes)'), box.includes("if (r.ok) { setNotes(''); return {} }")], [true, true, true])
check('…and falls back to Job notes only when the office can\'t take it', box.includes("if (r.ok) { setNotes(''); return {} }\n    return noteValues()\n  }"), true)
check('the Complete write takes the box through boxNoteValues, before it writes',
  screen.includes('const mergedNotes = (await boxNoteValues()).internal_notes ?? (job.internal_notes ?? null)'), true)
check('a held clean too', screen.includes('const extra = { ...(await boxNoteValues()), ...returnVisitValues(job, needsReturn) }'), true)
check('no other caller appends the box to Job notes', (screen.match(/noteValues\(\)/g) || []).length, 3)
const complete = screen.slice(screen.indexOf('async function completeJob() {'), screen.indexOf('if (isTask) { await completeJobNoPhotoCheck(); return }'))
check('a portal link stops Complete before anything is written', complete.includes("if (hasPortalLink(notes)) {\n      Alert.alert(t('error'), t('office_note_portal_link'))\n      return"), true)
check('the card: who reads them, the Send button, the seen mark',
  [screen.includes("{sendsToOffice(job) && <Text style={{ fontSize: 11, color: '#6B7280', marginTop: 2, marginBottom: 6 }}>{t('office_note_hint')}</Text>}"),
   screen.includes("{sendingNote ? t('saving') : t('office_note_send')}"),
   screen.includes("{n.seen_at ? `✓ ${t('office_note_seen')}` : t('office_note_not_seen')}")], [true, true, true])
check('the box takes no more than the table does (a task\'s note, into Job notes, as before)', screen.includes('multiline numberOfLines={3} maxLength={sendsToOffice(job) ? OFFICE_NOTE_MAX : undefined} />'), true)
check('sent notes are read back: this person\'s own on this clean, queued ones overlaid',
  [/\.from\('crew_office_notes'\)\s*\.select\('id, note, created_at, seen_at'\)\s*\.eq\('job_id', job\.id\)\.eq\('author_id', user\.id\)/.test(screen),
   screen.includes("overlayPending('crew_office_notes'")], [true, true])

console.log('\nwording')
const i18n = read('src/lib/i18n.ts')
const keys = ['office_note_hint', 'office_note_send', 'office_note_sent_at', 'office_note_waiting', 'office_note_seen', 'office_note_not_seen', 'office_note_failed', 'office_note_portal_link']
check('English, Spanish and Portuguese', keys.map(k => (i18n.match(new RegExp(`\\b${k}: ['"]`, 'g')) || []).length), keys.map(() => 3))
check('{time} in every Sent line', (i18n.match(/office_note_sent_at: '[^']*\{time\}[^']*'/g) || []).length, 3)

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
