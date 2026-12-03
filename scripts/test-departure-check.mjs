#!/usr/bin/env node
// The departure check on the phone (Stellar Flips, 2026-12-03).
//
// rinse-base-app's job rule "Before each checkout clean" (before_turnover_clean)
// books a Task at each guest checkout, ahead of the cleaners, keyed
// <rule>:<stay>:departure. Runs the REAL src/lib/departureCheck.ts (pure) and
// checks:
//   • only a Task whose rule_key ends in :departure is one (not a clean, an
//     inspection, another rule's Task, a withdrawn one, or a Task with no key);
//   • the job's extras read (jobMetaRead) fetches rule_key, which the list
//     screens don't carry;
// and, in JobDetailScreen, that a departure check gets Supplies and the
// Lost & found / damage card like a clean, its hint line in every language,
// and nothing else of a clean (no checklist, no stay rating).
//
// Usage: node scripts/test-departure-check.mjs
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
const { isDepartureCheck, DEPARTURE_KEY_SUFFIX } = await import(join(repo, 'src/lib/departureCheck.ts'))

const RULE = 'a1b2c3d4-0000-4000-8000-000000000001', STAY = 'f9e8d7c6-0000-4000-8000-000000000002'
check('the suffix is the one apply-job-rules writes', DEPARTURE_KEY_SUFFIX, ':departure')
check('a Task keyed <rule>:<stay>:departure is a departure check', isDepartureCheck('task', `${RULE}:${STAY}:departure`), true)
check('an after-clean Task (:clean) is not', isDepartureCheck('task', `${RULE}:${STAY}:clean`), false)
check('a withdrawn one (:departure:withdrawn) is not', isDepartureCheck('task', `${RULE}:${STAY}:departure:withdrawn`), false)
check('a Task with no key (made by hand, or the key not read yet) is not', [isDepartureCheck('task', null), isDepartureCheck('task', undefined), isDepartureCheck('task', '')], [false, false, false])
check('a clean or an inspection with that key is not (the rule only makes Tasks)',
  [isDepartureCheck('clean', `${RULE}:${STAY}:departure`), isDepartureCheck('inspection', `${RULE}:${STAY}:departure`)], [false, false])

const reads = readFileSync(join(repo, 'src/lib/jobReads.ts'), 'utf8')
const meta = reads.slice(reads.indexOf('export const jobMetaRead'), reads.indexOf('export const jobCrewRead'))
check('the job\'s extras read fetches rule_key', /\.select\('[^']*\brule_key\b/.test(meta), true)

const screen = readFileSync(join(repo, 'src/screens/JobDetailScreen.tsx'), 'utf8')
check('the screen asks lib/departureCheck, with the job type and the rule_key it read',
  /departureCheckOf\(job\.job_type, ruleKey\)/.test(screen), true)
check('…and takes rule_key from the extras read when it comes', /'rule_key' in \(jr as any\)\) setRuleKey/.test(screen), true)
check('Supplies chip: cleans, inspections and departure checks',
  /\{\(!isTask \|\| isInspection \|\| isDepartureCheck\) && !readOnly && \(\s*<TouchableOpacity style=\{styles\.actionChip\} onPress=\{\(\) => setShowInventory\(true\)\}>/.test(screen), true)
check('Lost & found / damage card: cleans, inspections and departure checks, once started',
  /\{isStarted && \(!isTask \|\| isInspection \|\| isDepartureCheck\) && !readOnly && <IncidentReportCard /.test(screen), true)
check('no stay rating on it (still a Task)', /const stayShows = isStarted && !isTask && !isResidential/.test(screen), true)
check('the hint line shows on a departure check only', /\{isDepartureCheck && !readOnly && \(/.test(screen), true)

const i18n = readFileSync(join(repo, 'src/lib/i18n.ts'), 'utf8')
check('the hint is in all three languages', ['departure_hint:', 'departure_hint_started:'].map(k => i18n.split(k).length - 1), [3, 3])

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
