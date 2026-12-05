#!/usr/bin/env node
// A paused clean can be completed (iClean, 2026-12-04).
//
// Crews tapped Pause and picked "Other" to leave cleans they had finished.
// Paused, the screen offered only Resume, so completing meant clocking back in
// first, and 109 cleans stayed open, some for weeks. Now:
//   • Complete shows beside Resume on a paused clean (after it, Resume first),
//     but not on one paused with "Can't finish today" (that one goes on another
//     day, by Resume);
//   • the Pause sheet's first choice is "I'm finished — complete the clean":
//     it closes the sheet, writes no pause, and asks the same Complete as the
//     button (which clocks out itself);
//   • both go through one askComplete (an inspection still opens its form);
//   • completing a paused clean writes no time entry: clockOutActive is a
//     no-op with no open entry, so the gap since the pause is not paid;
//   • the strings exist in English, Spanish and Portuguese.
//
// Usage: node scripts/test-paused-complete.mjs
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0, fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const screen = readFileSync(join(repo, 'src/screens/JobDetailScreen.tsx'), 'utf8')
const i18n = readFileSync(join(repo, 'src/lib/i18n.ts'), 'utf8')
const between = (from, to) => { const a = screen.indexOf(from); return a < 0 ? '' : screen.slice(a, screen.indexOf(to, a + from.length)) }

// ── when Complete shows ─────────────────────────────────────────────────────
check('paused, and not "Can\'t finish today": Complete may show',
  /const pausedCanComplete = isPaused && !unfinishedAt\n/.test(screen), true)
// The rule itself, as the screen writes it, over every state the row can be in.
const completeShows = ({ isClockedIn = false, isStrandedInProgress = false, isPaused = false, unfinishedAt = null, completeNotOnClean = false }) => {
  const pausedCanComplete = isPaused && !unfinishedAt
  return (isClockedIn || isStrandedInProgress || pausedCanComplete) && !completeNotOnClean
}
check('Complete: clocked in, stranded, paused → yes; paused for another day, not on the clean, not started → no', [
  completeShows({ isClockedIn: true }), completeShows({ isStrandedInProgress: true }), completeShows({ isPaused: true }),
  completeShows({ isPaused: true, unfinishedAt: '2026-12-04T18:00:00Z' }), completeShows({ isPaused: true, completeNotOnClean: true }), completeShows({}),
], [true, true, true, false, false, false])
const row = between('{/* Action buttons */}', '{/* Can\'t finish today / paused for another day')
check('the row writes that rule', /\{\(isClockedIn \|\| isStrandedInProgress \|\| pausedCanComplete\) && !completeNotOnClean && \(\s*<TouchableOpacity[^>]*onPress=\{askComplete\}/.test(row), true)
check('paused: Resume first, Complete after it', row.indexOf('onPress={handleResume}') > 0 && row.indexOf('onPress={handleResume}') < row.indexOf('onPress={askComplete}'), true)
check('Resume keeps its own rule (not on the clean: the note)', /\{isPaused && !notOnThisClean && \(\s*<TouchableOpacity[^>]*onPress=\{handleResume\}/.test(row), true)

// ── one Complete prompt ─────────────────────────────────────────────────────
const ask = between('function askComplete()', 'function finishFromPause()')
check('askComplete: an inspection opens its form, before any confirm',
  /if \(isInspection\) \{ setShowInspection\(true\); return \}/.test(ask) && ask.indexOf('setShowInspection(true)') < ask.indexOf('Alert.alert('), true)
check('askComplete: confirm, then completeJob', /\{ text: t\('complete_job'\), onPress: completeJob \}/.test(ask), true)
check('the timed row has no Complete of its own left inline', /onPress=\{\(\) => \{\s*if \(isInspection\) \{ setShowInspection\(true\); return \}\s*\/\/ elapsedMinutes/.test(row), false)

// ── the Pause sheet ─────────────────────────────────────────────────────────
const sheet = between('{/* Pause modal */}', '{/* Can\'t finish today (CKS 11/16) */}')
const finishedAt = sheet.indexOf('onPress={finishFromPause}')
check('"I\'m finished" is on the sheet, above the pause reasons', finishedAt > 0 && finishedAt < sheet.indexOf('PAUSE_REASONS.map'), true)
check('… hidden where Complete is ("not on this clean")', /\{!completeNotOnClean && \(\s*<TouchableOpacity[\s\S]{0,200}onPress=\{finishFromPause\}/.test(sheet), true)
check('… labelled, an inspection as its own Complete', /\{isInspection \? t\('insp_complete'\) : t\('pause_finished'\)\}/.test(sheet), true)
check('… and the reasons are introduced as coming back', /t\('pause_coming_back'\)/.test(sheet) && !/pause_subtitle/.test(screen), true)
const finish = between('function finishFromPause()', '\n  }\n')
check('finishFromPause closes the sheet, clears the reason, then asks the Complete after it has closed',
  [/setShowPauseModal\(false\)/.test(finish), /setPauseReason\(''\)/.test(finish), /setTimeout\(askComplete, \d{3,}\)/.test(finish)], [true, true, true])
check('finishFromPause writes nothing itself (no pause reason, no time entry)', /writeThrough|pause_reason|job_time_entries/.test(finish), false)

// ── completing a paused clean writes no time ────────────────────────────────
const clockOut = between('async function clockOutActive()', 'function finishFiledInspection')
check('clockOutActive: nothing to close with no open entry (a paused clean)', /if \(!activeEntry\) return true/.test(clockOut), true)
check('completeJobNoPhotoCheck clocks out through it, then completes',
  /if \(!\(await clockOutActive\(\)\)\) \{ setSaving\(false\); return \}\s*await sendComplete\(/.test(screen), true)
check('a paused clean has no open entry (the pause closed it)',
  /setActiveEntry\(null\)[\s\S]{0,120}setIsPaused\(!!last\?\.pause_reason && job\.status !== 'completed'\)/.test(screen), true)

// ── strings ─────────────────────────────────────────────────────────────────
for (const key of ['pause_finished', 'pause_coming_back'])
  check(`"${key}" in all three languages`, (i18n.match(new RegExp(`\\b${key}: ['"]`, 'g')) || []).length, 3)
check('pause_subtitle is gone from all three', /pause_subtitle/.test(i18n), false)

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
