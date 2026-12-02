#!/usr/bin/env node
// "Location required to clock in" (rinse-base-app 20261202203448,
// tenants.clock_in_needs_location; True Shine 2026-12-02). With the switch on,
// Clock in, Resume and Start my day wait behind a full-screen block while
// location is off for the app (never asked, denied, approximate only, or the
// phone's own location off). Never for "While using" without "Always", a phone
// with location on but no fix, a phone offline, the office, or desk staff
// recording someone else's hours.
//
// Runs the REAL src/lib/clockInNeedsLocation.ts (the same file as the web's)
// and the pure rules in src/lib/locationSettingRules.ts under Node's type
// stripping, then checks the wiring in the screens, the permission helpers,
// the block and the strings.
//
// Usage: node scripts/test-clock-in-needs-location.mjs
//   From a worktree: RINSEBASE_WEB_REPO=/path/to/rinsebase-app node scripts/test-clock-in-needs-location.mjs
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = p => readFileSync(join(repo, p), 'utf8')
let pass = 0, fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const has = (name, text, needle) => check(name, typeof needle === 'string' ? text.includes(needle) : needle.test(text), true)
const lacks = (name, text, needle) => check(name, typeof needle === 'string' ? text.includes(needle) : needle.test(text), false)
/** The body of `function name(` in text, by counting braces from its first {. */
function fn(text, name) {
  const at = text.search(new RegExp(`function ${name}\\(`))
  if (at < 0) return ''
  // past the parameter list (it may hold `() => void`), then the body's {
  let p = text.indexOf('(', at), parens = 0
  for (; p < text.length; p++) {
    if (text[p] === '(') parens++
    else if (text[p] === ')' && --parens === 0) break
  }
  let i = text.indexOf('{', p), depth = 0
  // a return type like Promise<{ ... }> or `: { a: b }` would open first: skip to `{` after `) ... {` at depth 0 of < >
  const arrow = text.slice(p, i)
  if (/:\s*$/.test(arrow) || /<\s*$/.test(arrow)) i = text.indexOf('{', text.indexOf('}', i) + 1)
  const start = i
  for (; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1)
  }
  return ''
}
const before = (text, a, b) => text.indexOf(a) >= 0 && text.indexOf(b) >= 0 && text.indexOf(a) < text.indexOf(b)

const { needsLocationDecision, needsLocationChecks, locationAccessOk } = await import(join(repo, 'src/lib/clockInNeedsLocation.ts'))
const { notCheckedRole } = await import(join(repo, 'src/lib/clockInGate.ts'))
const { alwaysDisclosureDue, ALWAYS_DISCLOSURE_QUIET_MS, blockPlan } = await import(join(repo, 'src/lib/locationSettingRules.ts'))

// ── the decision ────────────────────────────────────────────────────────────
const ON = { status: 'granted', canAskAgain: false, precise: true, servicesOn: true }
const d = (over = {}, access = ON) => {
  const r = needsLocationDecision({ switchOn: true, role: 'cleaner', online: true, access, ...over })
  return r.block ? `BLOCK:${r.why}:${r.fix}` : r.why
}
check('switch off: never stopped', d({ switchOn: false }, { ...ON, status: 'denied' }), 'switch_off')
check('location on (While using or Always): goes ahead', d(), 'ok')
check('never asked: stopped, the phone can ask', d({}, { status: 'undetermined', canAskAgain: true, precise: null, servicesOn: true }), 'BLOCK:off:ask')
check('denied for good: stopped, Settings', d({}, { status: 'denied', canAskAgain: false, precise: null, servicesOn: true }), 'BLOCK:off:settings')
check('denied once on Android: stopped, the phone can ask again', d({}, { status: 'denied', canAskAgain: true, precise: null, servicesOn: true }), 'BLOCK:off:ask')
check('Android approximate only: stopped, the phone can ask for precise', d({}, { ...ON, precise: false, canAskAgain: true }), 'BLOCK:not_precise:ask')
check('approximate only, can\'t ask: Settings', d({}, { ...ON, precise: false }), 'BLOCK:not_precise:settings')
check('iPhone (precise unknown): never stopped for Precise', d({}, { ...ON, precise: null }), 'ok')
check('phone location off: stopped first, Settings', d({}, { status: 'undetermined', canAskAgain: true, precise: null, servicesOn: false }), 'BLOCK:services_off:settings')
check('phone location unknown: decided by the app\'s permission', d({}, { ...ON, servicesOn: null }), 'ok')
check('offline: never stopped', d({ online: false }, { ...ON, status: 'denied' }), 'offline')
check('server answer unknown: never stopped', d({ online: null }, { ...ON, status: 'denied' }), 'offline')
check('the phone didn\'t answer: never stopped', d({}, null), 'unknown')
check('a strange answer: never stopped', d({}, { ...ON, status: 'limited' }), 'unknown')
for (const role of ['owner', 'admin', 'manager']) check(`${role}: not checked`, d({ role }, { ...ON, status: 'denied' }), 'not_checked')
for (const role of ['dispatcher', 'lead_cleaner', 'cleaner', 'trainee', null]) check(`${role}: checked`, d({ role }, { ...ON, status: 'denied' }), 'BLOCK:off:settings')
check('the office recording someone else: not checked', d({ proxy: true }, { ...ON, status: 'denied' }), 'office_punch')
check('office roles match clockInGate\'s notCheckedRole', ['owner', 'admin', 'manager', 'dispatcher', 'cleaner', null].map(r => d({ role: r }, { ...ON, status: 'denied' }) === 'not_checked'), ['owner', 'admin', 'manager', 'dispatcher', 'cleaner', null].map(r => notCheckedRole(r)))
check('needsLocationChecks: only when the phone has to be asked', [
  needsLocationChecks({ switchOn: true, role: 'cleaner', online: true }),
  needsLocationChecks({ switchOn: false, role: 'cleaner', online: true }),
  needsLocationChecks({ switchOn: true, role: 'owner', online: true }),
  needsLocationChecks({ switchOn: true, role: 'cleaner', online: true, proxy: true }),
  needsLocationChecks({ switchOn: true, role: 'cleaner', online: false }),
], [true, false, false, false, false])
check('locationAccessOk: on, or approximate unknown', [locationAccessOk(ON), locationAccessOk({ ...ON, precise: null }), locationAccessOk({ ...ON, servicesOn: null })], [true, true, true])
check('locationAccessOk: off, approximate, phone off, no answer', [locationAccessOk({ ...ON, status: 'denied' }), locationAccessOk({ ...ON, precise: false }), locationAccessOk({ ...ON, servicesOn: false }), locationAccessOk(null)], [false, false, false, false])

// ── the block's steps and button ───────────────────────────────────────────
const plan = (why, fix, os) => { const p = blockPlan({ why, fix }, os); return `${p.steps}/${p.primary}` }
check('never asked: Allow location (iPhone)', plan('off', 'ask', 'ios'), 'needs_location_ask/ask')
check('never asked: Allow location (Android)', plan('off', 'ask', 'android'), 'needs_location_ask/ask')
check('denied: iPhone Settings steps', plan('off', 'settings', 'ios'), 'needs_location_settings_ios/settings')
check('denied: Android Settings steps', plan('off', 'settings', 'android'), 'needs_location_settings_android/settings')
check('approximate, can ask: Allow location for precise', plan('not_precise', 'ask', 'android'), 'needs_location_precise_ask/ask')
check('approximate, Settings: Android precise steps', plan('not_precise', 'settings', 'android'), 'needs_location_precise_settings_android/settings')
check('approximate on an iPhone (never decided today): Settings steps that name Precise', plan('not_precise', 'settings', 'ios'), 'needs_location_settings_ios/settings')
check('phone location off: Android turns it on in place', plan('services_off', 'settings', 'android'), 'needs_location_services_android/turn_on')
check('phone location off: iPhone says where in Settings', plan('services_off', 'settings', 'ios'), 'needs_location_services_ios/settings')

// ── "Always": explained first, never required ──────────────────────────────
const NOW = 1_800_000_000_000
check('Android: explained before every ask', alwaysDisclosureDue({ os: 'android', askedBefore: true, declinedAt: null, now: NOW }), true)
check('iPhone, never asked: explained', alwaysDisclosureDue({ os: 'ios', askedBefore: false, declinedAt: null, now: NOW }), true)
check('iPhone, asked before: its prompt shows nothing, so no explanation', alwaysDisclosureDue({ os: 'ios', askedBefore: true, declinedAt: null, now: NOW }), false)
check('"Not now" an hour ago: not again', alwaysDisclosureDue({ os: 'android', askedBefore: false, declinedAt: NOW - 3_600_000, now: NOW }), false)
check('"Not now" over a day ago: again', alwaysDisclosureDue({ os: 'android', askedBefore: false, declinedAt: NOW - ALWAYS_DISCLOSURE_QUIET_MS - 1, now: NOW }), true)
check('quiet for one day', ALWAYS_DISCLOSURE_QUIET_MS, 24 * 60 * 60 * 1000)

const perms = read('src/lib/permissions.ts')
const bg = fn(perms, 'ensureBackgroundLocation')
check('the explanation comes before the phone\'s Always prompt', before(bg, 'alwaysDisclosureAccepted()', 'requestBackgroundPermissionsAsync'), true)
has('"Not now" skips the phone\'s prompt', bg, 'if (!(await alwaysDisclosureAccepted())) return current.status')
const disc = fn(perms, 'alwaysDisclosureAccepted')
has('the explanation is answered with a tap (Android back doesn\'t count)', disc, 'cancelable: false')
has('"Not now" is remembered for the quiet day', disc, 'BG_DISCLOSURE_DECLINED_AT')
has('the explanation asks alwaysDisclosureDue', disc, 'alwaysDisclosureDue(')
lacks('the explanation never blocks anything (no throw)', disc, 'throw ')

// ── reading the phone, asking, turning on ──────────────────────────────────
const access = fn(perms, 'readLocationAccess')
has('reads the phone\'s own location switch', access, 'hasServicesEnabledAsync')
has('reads the app\'s permission', access, 'getForegroundPermissionsAsync')
has('precise from lib/locationSettingRules (iPhone = unknown)', access, 'preciseFrom(Platform.OS')
lacks('reading never prompts', access, /request\w*PermissionsAsync/)
has('can\'t tell = null (lets the punch through)', access, 'return null')
has('Allow location shows the phone\'s prompt', fn(perms, 'askForegroundLocation'), 'requestForegroundPermissionsAsync')
has('Turn on location: Android\'s own window', fn(perms, 'turnOnLocationServices'), 'enableNetworkProviderAsync')
has('openAppSettings is shared with the block', perms, 'export async function openAppSettings')

// ── the switch read and the gate ───────────────────────────────────────────
const reads = read('src/lib/jobReads.ts')
const rd = reads.slice(reads.indexOf('clockInNeedsLocationRead'), reads.indexOf('clockInNeedsLocationRead') + 400)
has('the switch is read on its own (a missing column only turns this off)', rd, ".select('clock_in_needs_location')")
lacks('not through the shared tenant read', rd, 'tenantColumns')
const gate = read('src/lib/needsLocation.ts')
const pass_ = fn(gate, 'passNeedsLocation')
has('waits at most 2.5 s for the server', gate, 'READ_WAIT_MS = 2_500')
has('only a live answer counts as online', pass_, 'online: !r.error && !r.fromCache')
has('a failed read is off', pass_, "!r.error && r.data?.clock_in_needs_location === true")
check('the office and proxy punches read nothing', before(pass_, 'needsLocationChecks({ ...base, switchOn: true, online: true })', 'readSoon'), true)
check('the phone is asked only when it must be', before(pass_, 'if (!needsLocationChecks(args)) return true', 'readLocationAccess()'), true)
has('anything that breaks lets the punch through', pass_, /catch \{\s*return true/)
has('the office phone is offered from the block', pass_, 'officePhone: user?._contact?.dispatchPhone')
const re = fn(gate, 'recheckOnce')
has('back with location on (or can\'t tell): the block closes', re, 'if (!access || locationAccessOk(access))')
has('the stopped tap carries on only within the retry window', re, 'Date.now() - b.at <= RETRY_WINDOW_MS')
has('still off: says so', re, 'stillOff: true')
has('a block left up never clocks in hours later (10 min)', gate, 'RETRY_WINDOW_MS = 10 * 60 * 1000')
has('checks run one after another', gate, 'chain = chain.then(recheckOnce, recheckOnce)')

// ── the screens ────────────────────────────────────────────────────────────
const job = read('src/screens/JobDetailScreen.tsx')
const clockIn = fn(job, 'handleClockIn')
check('Clock in: desk staff recording someone else go to Record for first', before(clockIn, 'if (recordsForOthers)', 'passLocationOn(handleClockIn)'), true)
check('Clock in: location before the property fence', before(clockIn, 'passLocationOn(handleClockIn)', 'passClockInLocation(handleClockIn)'), true)
check('Clock in: location before the note and Check first', before(clockIn, 'passLocationOn(handleClockIn)', 'crewNoteNeedsAck'), true)
const resume = fn(job, 'handleResume')
check('Resume: location before the property fence and the punch', before(resume, 'passLocationOn(handleResume)', 'passClockInLocation(handleResume)') && before(resume, 'passLocationOn(handleResume)', 'job_time_entries'), true)
has('the job screen\'s gate is passNeedsLocation', fn(job, 'passLocationOn'), 'passNeedsLocation(user, retry)')
lacks('the office\'s punch for someone else (clockInAs) isn\'t checked', fn(job, 'clockInAs'), 'passLocationOn')
lacks('a day-shift clean start (no punch) isn\'t checked', fn(job, 'handleStartDaily'), 'passLocationOn')
lacks('a day-shift continue (no punch) isn\'t checked', fn(job, 'handleContinueDaily'), 'passLocationOn')
const dash = read('src/screens/DashboardScreen.tsx')
const startDay = fn(dash, 'handleStartDay')
check('Start my day: location before the fence check and the punch', before(startDay, 'passNeedsLocation(user', 'clockInRule(') && before(startDay, 'passNeedsLocation(user', 'uuid4()'), true)
has('Start my day carries on with the latest tap', dash, 'startDayAgain.current = () => { void handleStartDay() }')
lacks('End my day is never stopped', fn(dash, 'handleEndDay'), 'passNeedsLocation')

// ── the block ──────────────────────────────────────────────────────────────
const app = read('App.tsx')
has('the block is mounted once, over every screen', app, '<LocationRequiredScreen />')
check('…outside AppInner, so the job screen\'s early return has it too', before(app, '<AppInner />', '<LocationRequiredScreen />'), true)
const screen = read('src/components/LocationRequiredScreen.tsx')
has('back in front: looks again', screen, "if (st === 'active') void recheckLocationBlock()")
has('Android back: closes, nothing runs', screen, 'onRequestClose={closeLocationBlock}')
has('steps and button from blockPlan', screen, 'blockPlan(block, Platform.OS)')
has('a Cancel', screen, "t('cancel')")
has('Call office when there is a number', screen, "t('clock_in_call_office')")
has('full screen', screen, 'presentationStyle="fullScreen"')

const tracker = read('src/lib/locationTracker.ts')
has('no map/site nudge right after the Always explanation', tracker, 'Date.now() - alwaysDisclosureShownAt() > ALWAYS_NUDGE_GAP_MS')

// ── strings ────────────────────────────────────────────────────────────────
const i18n = read('src/lib/i18n.ts')
const langs = ['en', 'es', 'pt'].map(l => {
  const a = i18n.indexOf(`\n  ${l}: {`)
  const ends = ['en', 'es', 'pt'].map(x => i18n.indexOf(`\n  ${x}: {`)).filter(x => x > a)
  return [l, i18n.slice(a, ends.length ? Math.min(...ends) : undefined)]
})
const KEYS = ['needs_location_title', 'needs_location_why', 'needs_location_ask', 'needs_location_settings_ios', 'needs_location_settings_android',
  'needs_location_precise_ask', 'needs_location_precise_settings_android', 'needs_location_services_ios', 'needs_location_services_android',
  'needs_location_allow', 'needs_location_turn_on', 'needs_location_back_hint', 'needs_location_still_off',
  'always_disclosure_title', 'always_disclosure_body_ios', 'always_disclosure_body_android', 'always_disclosure_continue', 'always_disclosure_not_now']
for (const [l, text] of langs) check(`${l}: every block and Always string`, KEYS.filter(k => !text.includes(`\n    ${k}: `)), [])
const en = langs[0][1]
const line = k => (en.split('\n').find(x => x.startsWith(`    ${k}: `)) || '')
has('Play\'s words: even when the app is closed or not in use (iPhone)', line('always_disclosure_body_ios'), 'even when the app is closed or not in use')
has('Play\'s words: even when the app is closed or not in use (Android)', line('always_disclosure_body_android'), 'even when the app is closed or not in use')
has('the explanation says Always isn\'t needed to clock in', line('always_disclosure_body_android'), 'You can still clock in without it')
has('the block says Always is never needed', line('needs_location_back_hint'), 'never need location set to “Always”')
has('the block says the time hasn\'t started', line('needs_location_why'), "hasn't started yet")

// ── the same file as the web's ─────────────────────────────────────────────
const web = process.env.RINSEBASE_WEB_REPO || join(repo, '../rinsebase-app')
const webFile = join(web, 'src/lib/clockInNeedsLocation.ts')
if (existsSync(webFile)) check('clockInNeedsLocation.ts is the same file as the web\'s', readFileSync(webFile, 'utf8') === read('src/lib/clockInNeedsLocation.ts'), true)
else console.log('-  web repo not found (or not merged there yet): skipped the comparison with its clockInNeedsLocation.ts')
lacks('the shared file has no runtime import', read('src/lib/clockInNeedsLocation.ts'), /^import (?!type )/m)

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
