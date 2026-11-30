#!/usr/bin/env node
// The running clock on a job for day-shift companies (CKS, 2026-10-18: "they
// want to glance at the job and see the time spent ticking").
//
// Runs the REAL src/lib/jobTimer.ts under Node's type stripping (it is pure)
// and checks:
//   • a clean started at 9:24 AM reads "1h 12m" at 10:36, "0m" right after
//     Start, and whole minutes only (never "1h 60m");
//   • no clock for a job that isn't in progress, has no start, or a start that
//     can't be read; none past 16 h (a clean left open from yesterday);
//   • a start a little ahead of the phone's clock reads 0m, not a negative;
// and, in the screens, that the clock is day-shift only (per-job mode keeps
// its own timer), that Home's day read fetches started_at, that Home shows it
// on the Active job bar and on in-progress cards, and that the job screen runs
// it from the very tap it sends as started_at.
//
// Usage: node scripts/test-job-timer.mjs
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
const { jobClockMs, jobClockRuns, fmtJobClock, JOB_CLOCK_MAX_MS, readPausedSeconds, PAUSED_SECONDS_MAX_IDS } = await import(join(repo, 'src/lib/jobTimer.ts'))

const at = hm => Date.parse(`2026-10-19T${hm}:00-07:00`)   // America/Phoenix
const iso = hm => new Date(at(hm)).toISOString()
const clock = (job, hm) => { const ms = jobClockMs(job, at(hm)); return ms == null ? null : fmtJobClock(ms) }
const clean = { status: 'in_progress', started_at: iso('09:24') }

check('a clean started 9:24 reads 1h 12m at 10:36', clock(clean, '10:36'), '1h 12m')
check('right after Start: 0m', clock(clean, '09:24'), '0m')
check('under an hour: minutes only', clock(clean, '10:01'), '37m')
check('whole minutes: 119 min 59 s is 1h 59m, never 1h 60m',
  fmtJobClock(119 * 60000 + 59000), '1h 59m')
check('a typical STANDARD TURNOVER (101 min)', clock(clean, '11:05'), '1h 41m')
check('not started yet: no clock', clock({ status: 'scheduled', started_at: null }, '10:36'), null)
check('on the way: no clock', clock({ status: 'en_route', started_at: null }, '10:36'), null)
check('completed: no clock (the Time tab has Start → Complete)', clock({ ...clean, status: 'completed' }, '10:36'), null)
check('in progress but no start recorded: no clock', clock({ status: 'in_progress', started_at: null }, '10:36'), null)
check('a start that cannot be read: no clock', clock({ status: 'in_progress', started_at: 'not a time' }, '10:36'), null)
check('no job: no clock', [jobClockMs(null, at('10:36')), jobClockMs(undefined, at('10:36'))], [null, null])
check('16 h exactly still shows', fmtJobClock(jobClockMs(clean, at('09:24') + JOB_CLOCK_MAX_MS)), '16h 0m')
check('left open since yesterday (past 16 h): no clock',
  jobClockMs({ status: 'in_progress', started_at: new Date(at('09:24') - 86400000).toISOString() }, at('10:36')), null)
check('a start 2 min ahead of this phone reads 0m', clock({ status: 'in_progress', started_at: iso('10:38') }, '10:36'), '0m')
check('the cap is the server\'s 16 h', JOB_CLOCK_MAX_MS, 16 * 3600 * 1000)
// TRANQUIL #172 (CKS 11/29): paused at 1:42 PM ("Can't finish today"), and the
// clock was still counting at 3:30 PM.
const paused = { ...clean, unfinished_at: iso('10:30') }
check('a paused clean has no clock (the screen says ⏸ Paused)', [clock(paused, '10:36'), clock(paused, '15:30'), jobClockRuns(paused)], [null, null, false])
check('picked back up (Continue clears unfinished_at): the clock runs again', [clock({ ...paused, unfinished_at: null }, '10:36'), jobClockRuns(clean)], ['1h 12m', true])

// TRANQUIL #172 (CKS 11/30): started Sun 11/29 12:34:12 PM, paused 1:37:15 →
// 1:42:35 (picked back up), paused again 1:42:41 PM, Continue Mon 2:00 PM.
// Counted from the start it is 25 h (past the cap: no clock at all).
const tq = { status: 'in_progress', started_at: '2026-11-29T19:34:12Z' }
const MON = (hm) => Date.parse(`2026-11-30T${hm}:00-07:00`)
const tqPaused = 319 + Math.floor((MON('14:00') - Date.parse('2026-11-29T20:42:41Z')) / 1000)
const tqClock = (job, ms) => { const v = jobClockMs(job, ms); return v == null ? null : fmtJobClock(v) }
check('Continue the next day, counted from the start: past 16 h, no clock (the gap this fixes)', tqClock(tq, MON('14:00')), null)
check('…less the time it sat paused: 1h 3m at Continue, 1h 13m ten minutes later',
  [tqClock({ ...tq, paused_seconds: tqPaused }, MON('14:00')), tqClock({ ...tq, paused_seconds: tqPaused }, MON('14:10'))], ['1h 3m', '1h 13m'])
check('…only the short pause known (319 s): 5 minutes less than from the start',
  tqClock({ ...clean, paused_seconds: 319 }, at('10:36')), '1h 6m')
check('no, zero, negative or unreadable paused_seconds: counted from the start',
  [0, -60, null, undefined, 'x', NaN].map(p => tqClock({ ...clean, paused_seconds: p }, at('10:36'))), Array(6).fill('1h 12m'))
check('paused more than the time since the start (a bad clock): 0m, never negative', tqClock({ ...clean, paused_seconds: 99999 }, at('10:36')), '0m')
check('still paused: no clock, whatever paused_seconds says', tqClock({ ...tq, unfinished_at: '2026-11-29T20:42:41Z', paused_seconds: 319 }, MON('09:00')), null)

// readPausedSeconds: one ask, the cleans it may see; any error is "no pauses"
{
  const calls = []
  const db = (reply) => ({ rpc: async (fn, args) => { calls.push([fn, args]); if (reply instanceof Error) throw reply; return reply } })
  const ids = ['j1', 'j2', 'j1', '', 'j3']
  const m = await readPausedSeconds(db({ data: { j1: 319, j2: 0, j3: '87758', jx: -5 }, error: null }), ids)
  check('asks unfinished_clean_paused_seconds with p_job_ids, each id once', calls[0], ['unfinished_clean_paused_seconds', { p_job_ids: ['j1', 'j2', 'j3'] }])
  check('…keeps positive seconds only (numbers or numeric strings)', [...m.entries()], [['j1', 319], ['j3', 87758]])
  check('…no ids: no ask, nothing', [(await readPausedSeconds(db({ data: {} }), [])).size, calls.length], [0, 1])
  const many = Array.from({ length: 250 }, (_, i) => `id${i}`)
  await readPausedSeconds(db({ data: {} }), many)
  check('…at most 200 ids (the server refuses more)', [calls.at(-1)[1].p_job_ids.length, PAUSED_SECONDS_MAX_IDS], [200, 200])
  const bad = await Promise.all([
    readPausedSeconds(db({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }), ['j1']),
    readPausedSeconds(db(new Error('Network request failed')), ['j1']),
    readPausedSeconds(db({ data: [319], error: null }), ['j1']),
    readPausedSeconds(db({ data: 'x', error: null }), ['j1']),
  ])
  check('…a server without the function, no signal, or an odd answer: no pauses (the clock as before)', bad.map(b => b.size), [0, 0, 0, 0])
}

// ── The screens ─────────────────────────────────────────────────────────────
const read = p => readFileSync(join(repo, p), 'utf8')
const reads = read('src/lib/jobReads.ts')
const dash = read('src/screens/DashboardScreen.tsx')
const detail = read('src/screens/JobDetailScreen.tsx')
const comp = read('src/components/JobClock.tsx')
const between = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b, s.indexOf(a)))

// Home's select is HOME_DAY_SELECT since crew read scope stage 1 (crew send it through lib/crewScope).
check('Home\'s day read fetches started_at',
  /\.select\(jobSelectFor\(office, HOME_DAY_SELECT\)\)/.test(between(reads, 'export function dashTodayRead(', 'export function homeDayRows(')) &&
  /started_at/.test(between(reads, 'export const HOME_DAY_SELECT', '\n')), true)
check('Home: the Active job bar shows the clock, day shift only, stopped when paused',
  /\{dailyMode && <JobClock job=\{\{ \.\.\.activeJob, unfinished_at: pausedJobs\.get\(activeJob\.id\) \?\? null, paused_seconds: pausedSecs\.get\(activeJob\.id\) \?\? 0 \}\}/.test(dash), true)
check('Home: in-progress cards in Today\'s list show it, day shift only, stopped when paused',
  /\{dailyMode && isActive && <JobClock job=\{\{ \.\.\.job, unfinished_at: pausedJobs\.get\(job\.id\) \?\? null, paused_seconds: pausedSecs\.get\(job\.id\) \?\? 0 \}\}/.test(dash), true)
check('job screen: the header clock is day shift only, runs from jobStartAt, stopped when paused',
  /\{dailyMode && <JobClock job=\{\{ status: job\.status, started_at: jobStartAt, unfinished_at: unfinishedAt, paused_seconds: pausedSecs \}\}/.test(detail), true)
check('Home reads the paused seconds for started cleans, day shift only, again when one is paused or continued',
  /readPausedSeconds\(supabase, startedIds\.split\(','\)\)/.test(dash) && /\}, \[dailyMode, startedIds, pausedJobs\]\)/.test(dash), true)
check('job screen reads them for this clean, day shift and in progress only, again when it is paused or continued',
  /readPausedSeconds\(supabase, \[job\.id\]\)/.test(detail) && /\}, \[dailyMode, job\.id, job\.status, unfinishedAt\]\)/.test(detail), true)
check('job screen: per-job mode keeps its own timer',
  /\{!dailyMode && elapsedMinutes > 0 && \(/.test(detail), true)
const start = between(detail, 'async function startJobDaily()', 'async function handleOnMyWay()')
check('job screen: Start sends one tap time and the clock starts from it',
  /const at = new Date\(\)\.toISOString\(\)/.test(start) && /started_at: at \}/.test(start) && /setJobStartAt\(at\)/.test(start), true)
check('job screen: a delivered Start takes the server\'s start (a teammate may have started first)',
  /!res\.queued && !res\.error/.test(start) && /checkFirstStartRead\(job\.id\)/.test(start), true)
check('job screen: a queued Start still on this phone is laid over the saved read',
  /overlayPending\('jobs', \[\{ id: job\.id, started_at:/.test(detail), true)
check('JobClock ticks and renders only what jobClockMs allows',
  /setInterval\(/.test(comp) && /jobClockMs\(job, now\)/.test(comp) && /if \(ms == null\) return null/.test(comp), true)
check('JobClock only ticks while a clock runs (not while paused)', /const running = jobClockRuns\(job\)/.test(comp), true)

// ── The location tracker: a paused clean is not one they're on ───────────────
const tracker = read('src/lib/locationTracker.ts')
check('the tracker\'s clean read brings unfinished_at', /const JOB_FIELDS = '[^']*\bunfinished_at\b/.test(tracker), true)
check('workingOnClean: in progress and not paused', /export function workingOnClean\(j: any\): boolean \{\s*return j\?\.status === 'in_progress' && !j\?\.unfinished_at\s*\}/.test(tracker), true)
check('day shift: the active (fenced, on-the-map) clean skips a paused one', /const inProgress = todays\.filter\(workingOnClean\)\.sort\(byCrewDayOrder\)/.test(tracker), true)
check('day shift: a paused clean alone does not keep the phone reporting',
  /const working = todays\.some\(\(j: any\) => j\.status === 'en_route' \|\| \(daily && workingOnClean\(j\)\)\)/.test(tracker)
  && /daily && todays\.some\(workingOnClean\) \? 'clocked_in' : 'en_route'/.test(tracker), true)
check('no other in-progress test left in checkWork', (between(tracker, 'export async function checkWork(', '\nfunction inDay(').match(/status === 'in_progress'/g) || []).length, 0)

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
