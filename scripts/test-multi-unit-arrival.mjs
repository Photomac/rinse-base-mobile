#!/usr/bin/env node
// Several cleans in one building, on one map pin (Busy Bees, Taber Hill,
// 2026-12-07): one arrival crosses every unit's fence at once.
//
// Runs the REAL src/lib/arrivalRules.ts under Node's type stripping (pure) and
// checks:
//   • a Clock in backdated to the arrival never starts inside the person's own
//     time on another clean: no earlier than its end, or now while its clock
//     runs; day shifts, the same clean and time that ended before the arrival
//     don't count (the server's trigger trg_zx_backdate_after_last_clean, same
//     rule);
//   • one prompt for the building, from the unit that's theirs first; the
//     others stay quiet, and so does every unit while a clock runs at another
//     unit there; Auto clock-in punches only when it's plain which clean
//     they've come to, else the prompt asks;
// and, in the source:
//   • the arrival handler keeps the arrival but marks nothing as prompted when
//     quiet, and takes no fix unless Auto clock-in may punch;
//   • Clock in reads the person's other time alongside the fix and says why the
//     start moved, in English, Spanish and Portuguese;
//   • Complete asks with the clean's name.
//
// Usage: node scripts/test-multi-unit-arrival.mjs
//   From a worktree, point the server check at the web repo:
//   RINSEBASE_WEB_REPO=/path/to/rinsebase-app node scripts/test-multi-unit-arrival.mjs
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0, fail = 0
function check(name, got, want = true) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const read = f => readFileSync(join(repo, f), 'utf8')

const R = await import(join(repo, 'src/lib/arrivalRules.ts'))

// ── The start of a backdated Clock in ───────────────────────────────────────
const T = h => new Date(Date.UTC(2026, 11, 7, 14) + h * 3600_000) // 14:00Z + h hours
const iso = h => T(h).toISOString()
const NOW = T(3)
const floor = (candidateH, others) => {
  const r = R.backdateFloor(T(candidateH), others, 'U2', NOW)
  return [r.lifted, (r.at.getTime() - T(0).getTime()) / 3600_000]
}
check('nothing else that day: the arrival stands', floor(0, []), [false, 0])
check('Unit 1 ran 0:00–2:00, Unit 2 backdated to 0:00: starts at 2:00', floor(0, [{ job_id: 'U1', clocked_out_at: iso(2) }]), [true, 2])
check('Unit 1 ended before the arrival: the arrival stands', floor(1, [{ job_id: 'U1', clocked_out_at: iso(0.5) }]), [false, 1])
check('Unit 1 ended exactly at the arrival: stands', floor(1, [{ job_id: 'U1', clocked_out_at: iso(1) }]), [false, 1])
check('Unit 1\'s clock still runs: starts now', floor(0, [{ job_id: 'U1', clocked_out_at: null }]), [true, 3])
check('the latest end of several counts', floor(0, [{ job_id: 'U1', clocked_out_at: iso(1) }, { job_id: 'U3', clocked_out_at: iso(2.5) }]), [true, 2.5])
check('running beats an end', floor(0, [{ job_id: 'U1', clocked_out_at: iso(1) }, { job_id: 'U3', clocked_out_at: null }]), [true, 3])
check('an end later than now: never in the future', floor(0, [{ job_id: 'U1', clocked_out_at: iso(5) }]), [true, 3])
check('the same clean\'s earlier time (a pause) doesn\'t count', floor(0, [{ job_id: 'U2', clocked_out_at: iso(2) }, { job_id: 'U2', clocked_out_at: null }]), [false, 0])
check('a day shift (no clean) doesn\'t count', floor(0, [{ job_id: null, entry_type: 'shift', clocked_out_at: null }]), [false, 0])
check('a non-work entry doesn\'t count', floor(0, [{ job_id: 'U1', entry_type: 'travel', clocked_out_at: iso(2) }]), [false, 0])
check('no entry_type reads as work', floor(0, [{ job_id: 'U1', entry_type: null, clocked_out_at: iso(2) }]), [true, 2])
check('a start already at now stays', floor(3, [{ job_id: 'U1', clocked_out_at: null }]), [false, 3])

// ── Crossing a fence (0.001° lat ≈ 111 m) ───────────────────────────────────
const PIN = { lat: 44.45951303, lng: -72.66757007 }
const at = (m, precision = 'exact') => ({ lat: PIN.lat + m / 111_195, lng: PIN.lng, geocode_precision: precision })
const now = T(0).getTime()
const due = (id, h, place = at(0), name = `Taber Hill ${id.replace('U', 'Unit ')}`) => ({ id, scheduled_start: iso(h), name, place })
const call = (o) => R.arrivalCall({ jobId: 'U2', centre: PIN, runningElsewhere: [], startable: [due('U2', 0.25)], autoAllowed: true, now, ...o })
const building = (ids, o = {}) => ids.map(id => R.arrivalCall({ jobId: id, centre: PIN, runningElsewhere: [], autoAllowed: true, now,
  startable: ids.map(u => due(u, 0.25)), ...o }))

check('one clean in the building, Auto clock-in on: it punches', call({}), 'auto')
check('Auto clock-in off: the prompt', call({ autoAllowed: false }), 'prompt')
check('Taber Hill: five units due at once on one pin: Unit 1 asks (no guess, no punch), the others are quiet',
  building(['U1', 'U2', 'U3', 'U4', 'U5']), ['prompt', 'quiet', 'quiet', 'quiet', 'quiet'])
check('the same with Auto clock-in off: one prompt for the building',
  building(['U1', 'U2', 'U3', 'U4', 'U5'], { autoAllowed: false }), ['prompt', 'quiet', 'quiet', 'quiet', 'quiet'])
check('in whatever order the fences fire', building(['U5', 'U3', 'U1', 'U4', 'U2']), ['quiet', 'quiet', 'prompt', 'quiet', 'quiet'])
check('Unit 1 done, Units 2-5 left: Unit 2 asks next', building(['U2', 'U3', 'U4', 'U5']), ['prompt', 'quiet', 'quiet', 'quiet'])
check('Unit 5 left alone: it punches', building(['U5']), ['auto'])
check('another unit due later (window not open): this one punches, that one is quiet',
  [call({ startable: [due('U2', 0.25), due('U3', 4)] }), R.arrivalCall({ jobId: 'U3', centre: PIN, runningElsewhere: [], autoAllowed: true, now, startable: [due('U2', 0.25), due('U3', 4)] })], ['auto', 'quiet'])
check('another unit due 20 min after this one: this one comes first, but the prompt asks which', call({ startable: [due('U2', 0.25), due('U3', 0.5)] }), 'prompt')
check('a unit of theirs overdue since this morning, same building: that one asks', call({ startable: [due('U2', 0.25), due('U1', -3)] }), 'quiet')
check('another clean 300 m away (next building) due too: this one punches', call({ startable: [due('U2', 0.25), due('X', 0.25, at(300))] }), 'auto')
check('another unit on a town-centre pin can\'t be said to be here: punches', call({ startable: [due('U2', 0.25), due('U1', 0.25, at(0, 'approximate'))] }), 'auto')
check('the day couldn\'t be read: the prompt', call({ startable: null }), 'prompt')
check('this clean missing from the day\'s list: no one comes first, the prompt', call({ startable: [due('U3', 0.25)] }), 'prompt')
check('first: the earlier start, whatever the name', R.comesFirst(due('U9', 0), due('U1', 1)), true)
check('first at one start: "Unit 2" before "Unit 10"', [R.comesFirst(due('A', 0, at(0), 'Unit 2'), due('B', 0, at(0), 'Unit 10')), R.comesFirst(due('B', 0, at(0), 'Unit 10'), due('A', 0, at(0), 'Unit 2'))], [true, false])
check('first at one start and name: by id, so every fence agrees', [R.comesFirst(due('a', 0, at(0), 'X'), due('b', 0, at(0), 'X')), R.comesFirst(due('b', 0, at(0), 'X'), due('a', 0, at(0), 'X'))], [true, false])
check('on the clock at Unit 1 in this building: quiet (auto on)', call({ runningElsewhere: [{ job_id: 'U1', place: at(0) }] }), 'quiet')
check('on the clock at Unit 1 in this building: quiet (auto off)', call({ autoAllowed: false, runningElsewhere: [{ job_id: 'U1', place: at(40) }] }), 'quiet')
check('a clock still running across town: no punch, the prompt', call({ runningElsewhere: [{ job_id: 'A', place: at(3000) }] }), 'prompt')
check('a clock running at a clean that can\'t be placed: the prompt, not quiet', call({ runningElsewhere: [{ job_id: 'A', place: null }] }), 'prompt')
check('running clocks couldn\'t be read: as before (the server refuses a second clock)', call({ runningElsewhere: null }), 'auto')
check('PostgREST numeric strings are read', R.atSameSpot(PIN, { lat: String(PIN.lat), lng: String(PIN.lng) }), true)
check('a pin at 0,0 is a real place', R.atSameSpot({ lat: 0, lng: 0 }, { lat: 0, lng: 0 }), true)
check('no pin is never here', R.atSameSpot(PIN, { lat: null, lng: null }), false)

// ── The arrival handler ─────────────────────────────────────────────────────
const fence = read('src/lib/arrivalGeofence.ts')
const quietAt = fence.indexOf("=== 'quiet') {")
const quiet = fence.slice(quietAt, fence.indexOf('\n    }\n', quietAt))
check('quiet: keeps an earlier arrival, else records this one; marks nothing prompted; returns',
  [quietAt > 0, /if \(!\(await getPendingArrival\(jobId\)\)\) \{\s*await AsyncStorage\.setItem\(ARRIVAL_KEY\(jobId\)/.test(quiet), !/PROMPTED_KEY/.test(quiet), /\n\s+return$/.test(quiet)], [true, true, true, true])
check('quiet reads the running clocks and the day together, once; Auto clock-in reuses them',
  [/const \[runningElsewhere, startable\] = await Promise\.all\(\[runningOnOtherCleans\(user\.id, jobId\), startableToday\(user\.id\)\]\)/.test(fence),
   (fence.match(/startableToday\(user\.id\)/g) || []).length], [true, 1])
check('quiet is decided after "already on this clean\'s clock" and before the arrival is recorded and prompted',
  fence.indexOf("if ((openEntry?.length ?? 0) > 0) return") < quietAt && quietAt < fence.indexOf('await AsyncStorage.setItem(PROMPTED_KEY(jobId)'))
check('running clocks: open, on other cleans, with the property\'s pin',
  /\.select\('job_id, entry_type, jobs!job_time_entries_job_id_fkey\(client_addresses!jobs_address_id_fkey\(lat, lng, geocode_precision\)\)'\)\s*\.eq\('user_id', userId\)\.is\('clocked_out_at', null\)\.not\('job_id', 'is', null\)\.neq\('job_id', jobId\)/.test(fence))
check('Auto clock-in asks arrivalCall, and takes no fix unless it may punch',
  /const plain = arrivalCall\(\{ jobId, centre, runningElsewhere, startable, autoAllowed: true, now: Date\.now\(\) \}\) === 'auto'\s*const fix = plain \? await Promise\.race/.test(fence))
check('the day\'s cleans are the ones the fences were set from, with their names',
  /client_addresses!jobs_address_id_fkey\(nickname, street, lat, lng, geocode_precision\)/.test(fence.slice(fence.indexOf('async function startableToday('))) &&
  /\.in\('status', \['pending_approval', 'scheduled', 'en_route'\]\)\s*\.gte\('scheduled_start', dayStart\.toISOString\(\)\)\s*\.lte\('scheduled_start', dayEnd\.toISOString\(\)\)/.test(fence.slice(fence.indexOf('async function startableToday('))))
check('a refused auto punch (23P01, another clean\'s clock) falls to the prompt; 23505 still ends quietly',
  [/if \(\(insErr as any\)\?\.code === '23505'\) \{[\s\S]{0,400}return\s*\}/.test(fence), /23P01/.test(fence)], [true, true])

// ── Clock in ────────────────────────────────────────────────────────────────
const screen = read('src/screens/JobDetailScreen.tsx')
const clockIn = screen.slice(screen.indexOf('async function clockInAs('), screen.indexOf('function clockInRefused('))
check('Clock in reads the other time only with an arrival, before the fix, and floors after it',
  [/const otherTime = arrival \? ownTimeOnOtherCleans\(user\.id, job\.id, clockedInAt\) : null/.test(clockIn),
   clockIn.indexOf('const otherTime') < clockIn.indexOf('await punchStamp('),
   clockIn.indexOf('await punchStamp(') < clockIn.indexOf('backdateFloor(clockedInAt, await otherTime, job.id, new Date())'),
   clockIn.indexOf('backdateFloor(') < clockIn.indexOf('clocked_in_at: clockedInAt.toISOString()')], [true, true, true, true])
check('Clock in says why the start moved',
  /t\(afterOtherClean \? 'clocked_in_after_other_clean' : 'clocked_in_from_arrival'\)/.test(clockIn))
const other = fence.slice(fence.indexOf('export async function ownTimeOnOtherCleans('))
check('the other time: running or ended after the start, the phone\'s queued punches too, never waits past its limit',
  [/\.or\(`clocked_out_at\.is\.null,clocked_out_at\.gt\."\$\{since\.toISOString\(\)\}"`\)/.test(other),
   /overlayPending\('job_time_entries', rows, v => v\.user_id === userId && !!v\.job_id && v\.job_id !== jobId\)/.test(other),
   /Promise\.race\(\[read, new Promise\(resolve => \{ timer = setTimeout\(\(\) => resolve\(null\), waitMs\) \}\)\]\)/.test(other)], [true, true, true])
const i18n = read('src/lib/i18n.ts')
check('the message in English, Spanish and Portuguese, with its time', (i18n.match(/clocked_in_after_other_clean: '[^']*\{\{time\}\}[^']*'/g) || []).length, 3)

// ── Complete ────────────────────────────────────────────────────────────────
const ask = screen.slice(screen.indexOf('function askComplete()'), screen.indexOf('function finishFromPause()'))
check('Complete asks with the clean\'s name, then the time',
  /\[propLabel, elapsedMinutes > 0 \? `\$\{t\('total_time'\)\}: \$\{fmtDuration\(elapsedMinutes\)\}` : ''\]\.filter\(Boolean\)\.join\('\\n'\)/.test(ask))
check('the other Complete button asks with it too', /Alert\.alert\(t\('complete_job_confirm'\), propLabel \|\| '', \[/.test(screen))

// ── The server holds the same line ──────────────────────────────────────────
const webRepo = process.env.RINSEBASE_WEB_REPO || join(repo, '..', 'rinsebase-app')
let mig = null
try {
  const dir = join(webRepo, 'supabase/migrations')
  const f = readdirSync(dir).find(n => /_time_entry_backdate_after_last_clean\.sql$/.test(n))
  if (f) mig = readFileSync(join(dir, f), 'utf8')
} catch { /* no web checkout */ }
if (!mig) {
  console.log('–  server check skipped: no time_entry_backdate_after_last_clean migration under', webRepo, '(set RINSEBASE_WEB_REPO)')
} else {
  check('server: running beats an end, never past now, only other cleans\' work time',
    [/v_floor := case when v_running then now\(\) else v_ended end;/.test(mig),
     /v_floor := least\(v_floor, now\(\), new\.clocked_out_at\);/.test(mig),
     /e\.job_id is not null and e\.job_id <> new\.job_id\s+and coalesce\(e\.entry_type, 'work'\) = 'work'/.test(mig)], [true, true, true])
  check('server: an auto punch is refused 23P01 while another clean\'s clock runs', /errcode = '23P01'/.test(mig))
}

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
