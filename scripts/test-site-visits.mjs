#!/usr/bin/env node
// Arrive and leave at each home, for day-shift companies (CKS Perfections,
// 2026-10-23; rinsebase-app 20261023190000_job_site_events).
//
// Runs the REAL src/lib/siteVisitRules.ts under Node's type stripping (pure)
// and checks:
//   • a fence report becomes a crossing only when it changes something (the OS
//     re-reports fences it's already inside), and a leave with nothing before
//     it still counts;
//   • the phone's queue keeps order, drops what the server would refuse as too
//     old, and keeps at most 300, newest kept;
//   • no answer = keep and retry later; a real refusal = drop (a crossing is a
//     record, not pay);
//   • every clean of the day that isn't cancelled is fenced, started and
//     completed ones included;
// and, in the sources:
//   • the arrive/leave path records a row and nothing else: no time entry, no
//     clean status change, no notification;
//   • it is armed only for day-shift companies with the switch on, read on its
//     own (a missing column can't break anything else), with leave fences only
//     there; per-job companies keep enter-only fences and their arrival
//     clock-in, which still never runs for a day-shift company;
//   • a fence left from an earlier day records nothing;
//   • each row goes as INSERT … ON CONFLICT (id) DO NOTHING, sending only the
//     columns the database grants (the web repo's migration, when it's here).
//
// Usage: node scripts/test-site-visits.mjs
//   RINSEBASE_WEB_REPO=/path/to/rinsebase-app node scripts/test-site-visits.mjs
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0, fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const read = f => readFileSync(join(repo, f), 'utf8')
const R = await import(join(repo, 'src/lib/siteVisitRules.ts'))

// ── A report becomes a crossing only when it changes something ──────────────
check('first arrival: arrive', R.decideSiteEvent(null, 'enter'), 'arrive')
check('enter again while inside (the OS re-reports on re-registering): nothing', R.decideSiteEvent('in', 'enter'), null)
check('leave after arriving: depart', R.decideSiteEvent('in', 'exit'), 'depart')
check('leave again while outside: nothing', R.decideSiteEvent('out', 'exit'), null)
check('come back after leaving (supply run): arrive', R.decideSiteEvent('out', 'enter'), 'arrive')
check('a leave with nothing before it (inside when the fences went up): depart', R.decideSiteEvent(null, 'exit'), 'depart')

// ── The fence-setup echo (Sheddys 11/13: 51 of 62 visits began with a "leave") ──
check('setup echo: an Exit for a fence with nothing recorded, 20 s after registering', R.isSetupEcho(null, 'exit', 20_000), true)
check('…up to 2 minutes after', R.isSetupEcho(undefined, 'exit', R.SETUP_ECHO_MS), true)
check('…a minute of clock slack before registering', R.isSetupEcho(null, 'exit', -30_000), true)
check('not an echo: 5 minutes after registering (a real leave, arrival missed)', R.isSetupEcho(null, 'exit', 5 * 60_000), false)
check('not an echo: the phone recorded them inside first', R.isSetupEcho('in', 'exit', 20_000), false)
check('not an echo: already marked outside (decideSiteEvent ignores it anyway)', R.isSetupEcho('out', 'exit', 20_000), false)
check('not an echo: an Enter (inside when the fences went up is an arrival)', R.isSetupEcho(null, 'enter', 20_000), false)
check('not an echo: no registration time known (fences registered before this version)', R.isSetupEcho(null, 'exit', null), false)

// ── The queue ────────────────────────────────────────────────────────────────
{
  const now = Date.parse('2026-10-23T18:00:00Z')
  const ev = (id, hoursAgo) => ({ id, tenant_id: 't', job_id: 'j', user_id: 'u', kind: 'arrive', at: new Date(now - hoursAgo * 3600_000).toISOString() })
  check('keeps order and fresh crossings', R.pruneSiteQueue([ev('a', 5), ev('b', 1)], now).map(e => e.id), ['a', 'b'])
  check('drops what the server would refuse as too old (47 h+)', R.pruneSiteQueue([ev('old', 47.5), ev('ok', 46.5)], now).map(e => e.id), ['ok'])
  check('drops an unreadable time', R.pruneSiteQueue([{ ...ev('x', 1), at: 'nonsense' }, ev('y', 1)], now).map(e => e.id), ['y'])
  const many = Array.from({ length: 320 }, (_, i) => ev(`e${i}`, 1))
  const kept = R.pruneSiteQueue(many, now)
  check('keeps at most 300, the newest', [kept.length, kept[0].id, kept[kept.length - 1].id], [300, 'e20', 'e319'])
}

// ── After a send ────────────────────────────────────────────────────────────
check('sent', R.siteSendOutcome({ error: null, status: 201 }), 'sent')
check('no answer (status 0): retry later', R.siteSendOutcome({ error: { message: 'Network request failed' }, status: 0 }), 'retry')
check('no status at all: retry later', R.siteSendOutcome({ error: { message: 'x' } }), 'retry')
check('server error: retry later', R.siteSendOutcome({ error: { message: 'x' }, status: 503 }), 'retry')
check('rate limited: retry later', R.siteSendOutcome({ error: { message: 'x' }, status: 429 }), 'retry')
check('session lapsed on a background wake (401, JWT expired): retry once signed in', R.siteSendOutcome({ error: { code: 'PGRST301' }, status: 401 }), 'retry')
check('refused (taken off the clean, switch off: RLS 42501 → 403): drop', R.siteSendOutcome({ error: { code: '42501' }, status: 403 }), 'drop')
check('refused as too old (22023 → 400): drop', R.siteSendOutcome({ error: { code: '22023' }, status: 400 }), 'drop')
check('refused, the clean is gone (23503 → 409): drop', R.siteSendOutcome({ error: { code: '23503' }, status: 409 }), 'drop')

// ── Which cleans are fenced ─────────────────────────────────────────────────
check('every clean of the day but cancelled / no-show, started and completed included',
  [...R.SITE_FENCE_STATUSES].sort(), ['completed', 'en_route', 'in_progress', 'pending_approval', 'scheduled'])

// ── The sources ─────────────────────────────────────────────────────────────
const site = read('src/lib/siteVisits.ts')
const fence = read('src/lib/arrivalGeofence.ts')
const code = src => src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')

check('the arrive/leave path writes no time entry, no clean, no notification',
  /job_time_entries|from\('jobs'\)|scheduleNotificationAsync|expo-notifications|writeThrough/.test(code(site)), false)
check('it writes job_site_events as INSERT … ON CONFLICT (id) DO NOTHING',
  /from\('job_site_events'\)\.upsert\(head, \{ onConflict: 'id', ignoreDuplicates: true \}\)/.test(site), true)
check('the switch is read on its own (a missing column breaks nothing else)',
  /\.from\('tenants'\)\.select\('site_visits'\)/.test(site), true)
check('the switch is read only through the saved-copy read (a headless wake offline still knows)',
  /cachedQuery\(`site:flag:\$\{tenantId\}`/.test(site), true)

const reg = fence.slice(fence.indexOf('export async function refreshArrivalGeofences'), fence.indexOf('const regionKey'))
check('only a day-shift company gets arrive/leave fences', /const site = user\._timeMode === 'daily'/.test(reg), true)
check('…and only with the switch on (off = no fences)', /if \(site && !\(await siteVisitsOn\(user\.tenant_id\)\)\) \{ await stopArrivalGeofences\(\); return \}/.test(reg), true)
check('leave fences only in that mode', /notifyOnExit: site,/.test(reg), true)
check('per-job companies keep their status list (cleans not started yet)', /site \? SITE_FENCE_STATUSES : \['pending_approval', 'scheduled', 'en_route'\]/.test(reg), true)
check('the fence kind is saved before the OS is asked to watch',
  reg.indexOf('await markSiteFences(') > -1 && reg.indexOf('await markSiteFences(') < reg.indexOf('startGeofencingAsync'), true)
check('a change in leave-watching re-registers', /\$\{r\.notifyOnExit \? '\+exit' : ''\}/.test(fence), true)
check('stopping the fences forgets their kind', /export async function stopArrivalGeofences\(\) \{\n  await markSiteFences\(null\)/.test(fence), true)

const task = fence.slice(fence.indexOf('TaskManager.defineTask(ARRIVAL_TASK'))
const siteBranch = task.slice(task.indexOf("const fence = await siteFenceKind(jobId)"), task.indexOf("if (eventType !== Location.GeofencingEventType.Enter) return"))
check('an arrive/leave fence is handled before (and instead of) the clock-in path',
  siteBranch.length > 0 && /if \(fence !== 'other'\) \{[\s\S]*return\n  \}/.test(siteBranch), true)
check('…recording only, and only for today\'s fences', /if \(fence === 'site' && /.test(siteBranch) && /onSiteCrossing\(jobId/.test(siteBranch) && !/scheduleNotificationAsync|job_time_entries|from\('jobs'\)/.test(siteBranch), true)
// Since the per-person day clock (test-day-clock-per-person.mjs) "day-shift"
// is the person's clock over the company's.
check('the arrival clock-in still never runs for someone on the day clock', /effectiveTimeMode\(\(mine as any\)\?\.time_tracking_mode, tenant\?\.time_tracking_mode\) === 'daily'[\s\S]{0,80}tenant\?\.auto_clock_in && !daily && windowOpen/.test(fence), true)
check('a home\'s fence from an earlier day is "stale" and records nothing (the office and company places record any day: siteVisitRules fenceKind)',
  /return fenceKind\(raw \? JSON\.parse\(raw\) : null, jobId, today\(\)\)/.test(site) && R.fenceKind({ day: 'Mon', jobIds: ['j'] }, 'j', 'Tue') === 'stale', true)
check('crossings at one fence are handled one at a time, in order (a leave right after an arrive is kept)',
  /chains\[jobId\] \?\? Promise\.resolve\(\)\)\.then\(\(\) => handleCrossing\(jobId, report, at, centre\)\)/.test(site), true)
check('the crossing time is taken before anything waits', /export function onSiteCrossing\(jobId: string, report: 'enter' \| 'exit', centre: FenceCentre \| null = null\): Promise<void> \{\n  const at = new Date\(\)\.toISOString\(\)/.test(site), true)

// ── Fence marks: in / out and since when ────────────────────────────────────
check('a mark with its time reads', R.readFenceMark(JSON.stringify({ s: 'in', t: 1000 })), { s: 'in', t: 1000 })
check('a bare in / out from the first version still reads, with no time', [R.readFenceMark('in'), R.readFenceMark('out')], [{ s: 'in', t: null }, { s: 'out', t: null }])
check('nothing, or not ours: no mark', [R.readFenceMark(null), R.readFenceMark('{"s":"maybe"}'), R.readFenceMark('garbage')], [null, null, null])

// ── The trail and a leave's time ────────────────────────────────────────────
{
  const home = { lat: 34.8697, lng: -111.7610 }
  // ~111 m per 0.001° of latitude
  const fix = (minAgo, metresNorth, acc = 20) => [T - minAgo * 60_000, home.lat + metresNorth / 111_000, home.lng, acc]
  var T = Date.parse('2026-10-23T18:00:00Z')
  const trail = [fix(50, 10), fix(20, 30), fix(12, 90), fix(11, 260), fix(10, 900)]
  check('the leave is the first position clearly outside after the last inside',
    R.departureFromTrail(trail, home, 150, T), T - 11 * 60_000)
  check('a position just outside but within its own accuracy isn\'t clearly outside: the next one is',
    R.departureFromTrail([fix(12, 90), fix(11, 200, 80), fix(10, 400)], home, 150, T), T - 10 * 60_000)
  check('nothing inside on the trail (off shift, while using only): the report\'s time stands',
    R.departureFromTrail([fix(11, 400), fix(10, 900)], home, 150, T), null)
  check('a long clean, the phone still the whole time: the recorded arrival counts as inside, the first move out is the leave',
    R.departureFromTrail([fix(11, 400), fix(10, 900)], home, 150, T, T - 130 * 60_000), T - 11 * 60_000)
  check('…but a later position inside still wins over the arrival',
    R.departureFromTrail([fix(40, 400), fix(12, 90), fix(11, 400)], home, 150, T, T - 130 * 60_000), T - 11 * 60_000)
  check('…and an arrival after the report is no help', R.departureFromTrail([fix(11, 400)], home, 150, T, T + 60_000), null)
  check('nothing clearly outside yet: the report\'s time stands',
    R.departureFromTrail([fix(12, 90), fix(11, 120)], home, 150, T), null)
  check('positions after the report are not used', R.departureFromTrail([fix(12, 90), fix(-1, 900)], home, 150, T), null)
  check('a leave more than 30 minutes before the report is not trusted',
    R.departureFromTrail([fix(45, 90), fix(40, 900)], home, 150, T), null)
  check('no centre: the report\'s time stands', R.departureFromTrail(trail, null, 150, T), null)
  const kept = R.pruneTrail([fix(70, 0), fix(30, 0), fix(30, 0), fix(5, 0), [NaN, 1, 2, 3], fix(-5, 0)], T)
  check('the trail keeps the last hour, in order, one per instant, no junk or future', kept.map(f => (T - f[0]) / 60_000), [30, 5])
  // 300 positions 6 s apart, from 59 to 29.1 minutes ago: the newest 240 stay (53 to 29.1)
  check('…at most 240, the newest', (() => {
    const k = R.pruneTrail(Array.from({ length: 300 }, (_, i) => fix(59 - i * 0.1, 0)), T)
    const ago = f => Math.round((T - f[0]) / 6000) / 10
    return [k.length, ago(k[0]), ago(k[k.length - 1])]
  })(), [240, 53, 29.1])
}

// ── Start my day from the arrival ───────────────────────────────────────────
{
  const now = Date.parse('2026-10-23T16:10:00Z')
  const m = (s, minAgo) => ({ s, t: now - minAgo * 60_000 })
  check('still at a home reached 20 minutes ago: offered', R.arrivalToOffer([{ jobId: 'geneva', mark: m('in', 20) }], now), { jobId: 'geneva', at: now - 20 * 60_000 })
  check('reached 3 minutes ago: just starts', R.arrivalToOffer([{ jobId: 'geneva', mark: m('in', 3) }], now), null)
  check('left it: nothing', R.arrivalToOffer([{ jobId: 'geneva', mark: m('out', 20) }], now), null)
  check('the office is never offered', R.arrivalToOffer([{ jobId: R.OFFICE_FENCE, mark: m('in', 30) }], now), null)
  check('an old mark (13 h): nothing', R.arrivalToOffer([{ jobId: 'geneva', mark: m('in', 13 * 60) }], now), null)
  check('a first-version mark with no time: nothing', R.arrivalToOffer([{ jobId: 'geneva', mark: { s: 'in', t: null } }], now), null)
  check('two still "in": the newest', R.arrivalToOffer([{ jobId: 'a', mark: m('in', 90) }, { jobId: 'b', mark: m('in', 20) }], now).jobId, 'b')
}

// ── This phone's location setting (lib/locationSettingRules) ───────────────
{
  const L = await import(join(repo, 'src/lib/locationSettingRules.ts'))
  check('the four settings', [
    L.locationSettingFrom({ servicesOn: true, fg: 'granted', bg: 'granted' }),
    L.locationSettingFrom({ servicesOn: true, fg: 'granted', bg: 'denied' }),
    L.locationSettingFrom({ servicesOn: true, fg: 'granted', bg: null }),
    L.locationSettingFrom({ servicesOn: true, fg: 'denied', bg: null }),
    L.locationSettingFrom({ servicesOn: false, fg: 'granted', bg: 'granted' }),
    L.locationSettingFrom({ servicesOn: true, fg: 'undetermined', bg: null }),
  ], ['always', 'while_using', 'while_using', 'off', 'off', 'not_asked'])
  check('Allow Once: allowed for this visit, or back to "never asked"; off and Always still win', [
    L.locationSettingFrom({ servicesOn: true, fg: 'granted', bg: 'undetermined', allowOnce: true }),
    L.locationSettingFrom({ servicesOn: true, fg: 'undetermined', bg: 'undetermined', allowOnce: true }),
    L.locationSettingFrom({ servicesOn: false, fg: 'undetermined', bg: null, allowOnce: true }),
    L.locationSettingFrom({ servicesOn: true, fg: 'granted', bg: 'granted', allowOnce: true }),
  ], ['allow_once', 'allow_once', 'off', 'always'])

  // Zach K. (True Shine, 2026-12-09): every launch read "never asked", the
  // phone's prompt, then allowed; between visits iOS reset it.
  const H = 60 * 60_000
  const look = (o) => L.allowOnceFrom({ os: 'ios', prev: false, fg: 'granted', bg: 'undetermined', askedBefore: true, firstLook: false, awayMs: null, ...o })
  check('an iPhone that asked before and reads "never asked": Allow Once', look({ fg: 'undetermined' }), true)
  check('…never asked on this install: just not asked yet', look({ fg: 'undetermined', askedBefore: false }), false)
  check('…allowed right after the phone\'s prompt (not a first look): still Allow Once', look({ prev: true }), true)
  check('…allowed on a return after 19 minutes: still Allow Once (it lasts while the visit does)', look({ prev: true, firstLook: true, awayMs: 19 * 60_000 }), true)
  check('…allowed on a return after an hour away: kept, so While using', look({ prev: true, firstLook: true, awayMs: H }), false)
  check('…allowed at a fresh launch: kept, so While using', look({ prev: true, firstLook: true, awayMs: null }), false)
  check('…Always: never Allow Once', look({ prev: true, bg: 'granted' }), false)
  check('…Don\'t Allow: a choice, not Allow Once', look({ prev: true, fg: 'denied' }), false)
  check('Android never (its "Only this time" reads denied afterwards)', look({ os: 'android', fg: 'undetermined', prev: true }), false)
  check('a While using iPhone stays While using on every look', [
    look({ firstLook: true, awayMs: null }), look({ firstLook: true, awayMs: 5 * 60_000 }), look({}),
  ], [false, false, false])
  check('precise, both systems', [
    L.preciseFrom('ios', { ios: { accuracy: 'full' } }), L.preciseFrom('ios', { ios: { accuracy: 'reduced' } }),
    L.preciseFrom('android', { android: { accuracy: 'fine' } }), L.preciseFrom('android', { android: { accuracy: 'coarse' } }),
    L.preciseFrom('ios', {}),
  ], [true, false, true, false, null])
  const now = 1_000_000_000
  check('reported when it changed, or twice a day', [
    L.shouldReportLocation(null, 'always|true', now),
    L.shouldReportLocation({ key: 'always|true', at: now - 3600_000 }, 'always|true', now),
    L.shouldReportLocation({ key: 'always|true', at: now - 3600_000 }, 'while_using|true', now),
    L.shouldReportLocation({ key: 'always|true', at: now - 13 * 3600_000 }, 'always|true', now),
  ], [true, false, true, true])
  const cv = read('src/lib/clientVersion.ts')
  check('the report only reads the phone\'s setting, never asks for one', /request[A-Za-z]*PermissionsAsync|ensure(Fore|Back)groundLocation/.test(cv), false)
  check('…on the install row record_client_version keeps', /supabase\.rpc\('record_location_setting', \{\s*p_install_id: await installId\(\), p_setting: setting, p_precise: precise,\s*\}\)/.test(cv), true)
  check('…again on each return to the app', /if \(state === 'active'\) \{\n        drain\(true\)\n[^\n]*\n        reportLocationSetting\(\)/.test(read('App.tsx')), true)
  check('Allow Once is worked out on every look, from whether this install asked before (or saw it allowed)',
    /allowOnce = allowOnceFrom\(\{\n\s*os: Platform\.OS, prev: allowOnce, fg: fg\?\.status, bg: bg\?\.status,\n\s*askedBefore: await locationAskedBefore\(fg\?\.status === 'granted'\),\n\s*firstLook: look, awayMs: look \? awayMs : null,\n\s*\}\)/.test(cv)
    && /locationSettingFrom\(\{ servicesOn, fg: fg\?\.status, bg: bg\?\.status, allowOnce \}\)/.test(cv), true)
  check('…a first look only after the background (the phone\'s prompt is "inactive", not a return)',
    /if \(state === 'background'\) backgroundAt = Date\.now\(\)\n\s*else if \(state === 'active' && backgroundAt\) \{\n\s*awayMs = Date\.now\(\) - backgroundAt\n\s*backgroundAt = 0\n\s*firstLook = true/.test(cv), true)
  check('…a server without allow_once (22023) gets what it knows, and it\'s tried again next look',
    /if \(error\?\.code === '22023' && setting === 'allow_once'\) \{[\s\S]{0,200}p_setting: fg\?\.status === 'granted' \? 'while_using' : 'not_asked'[\s\S]{0,60}return\n\s*\}/.test(cv), true)
  // The values the app sends are the ones the server takes, when the web repo is here.
  let once = null
  try {
    const dir = join(process.env.RINSEBASE_WEB_REPO || join(repo, '..', 'rinsebase-app'), 'supabase/migrations')
    const f = readdirSync(dir).find(n => n.endsWith('_location_setting_allow_once.sql'))
    if (f) once = readFileSync(join(dir, f), 'utf8')
  } catch { /* no web repo here */ }
  if (!once) console.log('–  location setting server values skipped: no location_setting_allow_once migration (set RINSEBASE_WEB_REPO)')
  else {
    const appValues = (read('src/lib/locationSettingRules.ts').match(/export type LocationSetting = ([^\n]+)/)?.[1].match(/'[a-z_]+'/g) ?? []).sort()
    const takes = (re) => (once.match(re)?.[1].match(/'[a-z_]+'/g) ?? []).sort()
    check('the server\'s writer and column take exactly the app\'s five values', [
      takes(/p_setting not in \(([^)]+)\)/), takes(/check \(location_setting in \(([^)]+)\)\)/)], [appValues, appValues])
    check('…allow_once among them', appValues.includes("'allow_once'"), true)
  }
  const perms = read('src/lib/permissions.ts')
  check('…"asked before" reads the ask flag and an allowed-seen flag, never prompts',
    /export async function locationAskedBefore\(allowedNow: boolean\): Promise<boolean> \{[\s\S]*?AsyncStorage\.getItem\(FG_LOCATION_ASKED\), AsyncStorage\.getItem\(FG_LOCATION_SEEN_ALLOWED\)[\s\S]*?\n\}/.test(perms)
    && !/request[A-Za-z]*PermissionsAsync/.test((perms.match(/export async function locationAskedBefore[\s\S]*?\n\}/) ?? [''])[0]), true)
}

// ── The office fence, the trail, Start my day in the sources ────────────────
check('the office is fenced only for arrive/leave, and only on a day with homes',
  reg.indexOf("if (regions.length === 0) { await stopArrivalGeofences(); return }") > -1
  && reg.indexOf('const office = site ? await officeLocation(user.tenant_id) : null') > reg.indexOf("if (regions.length === 0) { await stopArrivalGeofences(); return }")
  && /regions\.push\(\{ identifier: OFFICE_FENCE, latitude: office\.lat, longitude: office\.lng, radius: RADIUS_M, notifyOnEnter: true, notifyOnExit: true \}\)/.test(reg), true)
check('…and its row names no clean', /const \{ place, job_id, place_id \} = siteRowPlace\(jobId\)/.test(site) && R.siteRowPlace(R.OFFICE_FENCE).job_id === null, true)
check('a leave is timed from the trail (inside since the arrival it recorded); an arrive at the report', /const at = kind === 'depart' && centre \? await leaveTimeFromTrail\(centre, reportedAt, last\?\.s === 'in' \? last\.t : null\) : reportedAt/.test(site), true)
check('positions are kept only while today\'s arrive/leave fences are up, and dropped with them', [
  /if \(!raw \|\| JSON\.parse\(raw\)\?\.day !== today\(\)\) return/.test(site),
  /if \(!jobIds\) await AsyncStorage\.multiRemove\(\[ARMED_KEY, TRAIL_KEY\]\)/.test(site)], [true, true])
const tracker = read('src/lib/locationTracker.ts')
check('the tracker keeps the trail only after its working check (off the clock = off the map)',
  tracker.indexOf('noteTrail(locations)') > tracker.indexOf("if (working === false) {\n      await stopLocationTracking()\n      return\n    }\n\n    // Every position"), true)
const dash = read('src/screens/DashboardScreen.tsx')
check('Start my day offers the arrival and marks a picked one; the tap otherwise', [
  /const fromArrival = arrival \? await askStartFrom\(arrival, tappedAt\) : null\n      const startedAt = fromArrival \?\? tappedAt/.test(dash),
  /\.\.\.\(fromArrival \? \{ source: 'prompted', arrived_at: fromArrival \} : \{\}\),/.test(dash),
  /\{ cancelable: false \}/.test(dash)], [true, true, true])

// The row's columns are exactly what the database lets the crew insert.
const rowKeys = (() => {
  const m = site.match(/const row: SiteEventRow = \{([\s\S]*?)\n  \}/)
  // `key: value` and shorthand `key`; no value in this literal holds a comma
  return m ? m[1].split(',').map(p => p.trim()).filter(Boolean).map(p => p.split(':')[0].trim()).sort() : []
})()
check('the row sends id, tenant, clean, person, kind, time, place and the fix', rowKeys,
  ['accuracy_m', 'at', 'id', 'job_id', 'kind', 'lat', 'lng', 'place', 'tenant_id', 'user_id'])
const webRepo = process.env.RINSEBASE_WEB_REPO || join(repo, '..', 'rinsebase-app')
// The switch's migration, the table's, and the office's (place).
const MIG = /_(tenants_site_visits|job_site_events|job_site_events_office)\.sql$/
let mig = null
try {
  const names = execFileSync('git', ['-C', webRepo, 'ls-tree', '--name-only', 'origin/main', 'supabase/migrations/'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().split('\n')
  const fs = names.filter(n => MIG.test(n))
  if (fs.length === 3) mig = fs.map(f => execFileSync('git', ['-C', webRepo, 'show', `origin/main:${f}`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString()).join('\n')
} catch { /* not on main yet */ }
if (!mig) {
  try {
    const dir = join(webRepo, 'supabase/migrations')
    const fs = readdirSync(dir).filter(n => MIG.test(n))
    if (fs.length === 3) mig = fs.map(f => readFileSync(join(dir, f), 'utf8')).join('\n')
  } catch { /* no web repo here */ }
}
if (!mig) {
  console.log('–  grant parity skipped: no tenants_site_visits + job_site_events + job_site_events_office migrations at', webRepo, '(set RINSEBASE_WEB_REPO)')
} else {
  // Every column insert grant on the table, across the migrations.
  const granted = [...mig.matchAll(/grant insert \(([^)]*)\) on public\.job_site_events to authenticated/g)]
    .flatMap(g => g[1].split(',').map(s => s.trim())).sort()
  check("…which is exactly the database's insert grant", granted, rowKeys)
  check('the server refuses a crossing more than 48 h old (the phone gives up at 47)', /now\(\) - interval '48 hours'/.test(mig) && R.SITE_EVENT_MAX_AGE_MS === 47 * 3600_000, true)
  check('the switch is the column the phone reads', /add column if not exists site_visits boolean not null default false/.test(mig), true)
}


// ── The setup echo, in the sources ───────────────────────────────────────────
{
  const siteSrc = read('src/lib/siteVisits.ts')
  const fenceSrc = read('src/lib/arrivalGeofence.ts')
  const handle = siteSrc.slice(siteSrc.indexOf('async function handleCrossing'), siteSrc.indexOf('async function readTrail'))
  check('the echo is checked before anything is decided or recorded',
    handle.indexOf('isSetupEcho(') > -1 && handle.indexOf('isSetupEcho(') < handle.indexOf('decideSiteEvent(') && handle.indexOf('isSetupEcho(') < handle.indexOf('recordSiteEvent('), true)
  const echoBlock = handle.slice(handle.indexOf('isSetupEcho('), handle.indexOf('decideSiteEvent('))
  check('…an echo marks the fence outside and records nothing', /s: 'out'/.test(echoBlock) && /return/.test(echoBlock) && !/recordSiteEvent/.test(echoBlock), true)
  const reg = fenceSrc.slice(fenceSrc.indexOf('export async function refreshArrivalGeofences'), fenceSrc.indexOf('const regionKey'))
  check('the registration time is noted right before the fences go to the OS, leave fences only',
    /if \(site\) await noteFencesRegistered\(\)\n    await Location\.startGeofencingAsync\(ARRIVAL_TASK, regions\)/.test(reg), true)
  check('…and only when they really are registered (after the same-set check)',
    reg.indexOf('sameRegionsRegistered(regions)') > -1 && reg.indexOf('sameRegionsRegistered(regions)') < reg.indexOf('noteFencesRegistered()'), true)
}

// ── Company places (CKS 2026-11-25: Catherine's house, where the linens go) ──
{
  check('a place fence is named place:<id>, and read back', [R.placeFence('p1'), R.placeIdOfFence('place:p1'), R.placeIdOfFence('place:'), R.placeIdOfFence('office'), R.placeIdOfFence('job-1')],
    ['place:p1', 'p1', null, null, null])
  check('a crossing records its place: home (its clean), office (neither), place (its id)',
    [R.siteRowPlace('job-1'), R.siteRowPlace(R.OFFICE_FENCE), R.siteRowPlace('place:p1')],
    [{ place: 'home', job_id: 'job-1', place_id: null }, { place: 'office', job_id: null, place_id: null }, { place: 'place', job_id: null, place_id: 'p1' }])
  const armed = { day: 'Mon Nov 24 2026', jobIds: ['job-1', R.OFFICE_FENCE, 'place:p1'] }
  check('today: every armed fence records',
    [R.fenceKind(armed, 'job-1', 'Mon Nov 24 2026'), R.fenceKind(armed, R.OFFICE_FENCE, 'Mon Nov 24 2026'), R.fenceKind(armed, 'place:p1', 'Mon Nov 24 2026')], ['site', 'site', 'site'])
  check('the next morning, before Home loads: yesterday\'s home is stale, the office and the places still record (the forgotten Start my day starts from them)',
    [R.fenceKind(armed, 'job-1', 'Tue Nov 25 2026'), R.fenceKind(armed, R.OFFICE_FENCE, 'Tue Nov 25 2026'), R.fenceKind(armed, 'place:p1', 'Tue Nov 25 2026')], ['stale', 'site', 'site'])
  check('a fence that was never armed for arrive/leave is someone else\'s',
    [R.fenceKind(armed, 'place:p2', 'Mon Nov 24 2026'), R.fenceKind(null, R.OFFICE_FENCE, 'Mon Nov 24 2026'), R.fenceKind({ day: 'x' }, 'job-1', 'x')], ['other', 'other', 'other'])
  check('17 homes + the office + 2 places is iOS\'s 20', R.MAX_SITE_HOMES + 1 + R.MAX_COMPANY_PLACES, 20)
  const now = Date.parse('2026-11-25T16:00:00Z')
  check('Start my day never offers a company place\'s arrival', R.arrivalToOffer([{ jobId: 'place:p1', mark: { s: 'in', t: now - 20 * 60_000 } }], now), null)
  check('the Always reminder: first time, after a week, not within it, not with a clock from the future',
    [R.siteNudgeDue(null, now), R.siteNudgeDue(now - R.SITE_NUDGE_EVERY_MS, now), R.siteNudgeDue(now - 6 * 24 * 3600_000, now), R.siteNudgeDue(now + 3600_000, now)],
    [true, true, false, true])

  const siteSrc = read('src/lib/siteVisits.ts'), fenceSrc = read('src/lib/arrivalGeofence.ts'), trackSrc = read('src/lib/locationTracker.ts')
  check('only a company place\'s row sends place_id (an older server has no such column)',
    /if \(place_id\) row\.place_id = place_id\n  await recordSiteEvent\(row\)/.test(siteSrc) && !rowKeys.includes('place_id'), true)
  check('the places are read like the office (saved copy, open ones, at most 2)',
    /from\('company_places'\)\.select\('id, lat, lng'\)\.eq\('tenant_id', tenantId\)\.is\('archived_at', null\)/.test(siteSrc) && /\.limit\(MAX_COMPANY_PLACES\)/.test(siteSrc), true)
  check('day-shift phones fence 17 homes, the office, then each place with enter and exit',
    /\.limit\(site \? MAX_SITE_HOMES : MAX_REGIONS\)/.test(fenceSrc)
      && /identifier: placeFence\(p\.id\), latitude: p\.lat, longitude: p\.lng, radius: RADIUS_M, notifyOnEnter: true, notifyOnExit: true/.test(fenceSrc)
      && fenceSrc.indexOf('identifier: OFFICE_FENCE') < fenceSrc.indexOf('identifier: placeFence(p.id)')
      && fenceSrc.indexOf('identifier: placeFence(p.id)') < fenceSrc.indexOf('markSiteFences(site ?'), true)
  check('the fence kind comes from the rule (office and places any day)', /return fenceKind\(raw \? JSON\.parse\(raw\) : null, jobId, today\(\)\)/.test(siteSrc), true)
  check('the weekly reminder runs only where the company starts forgotten days, and keeps the old once-only one otherwise',
    /if \(await startsForgottenDays\(user\.tenant_id\)\) \{\n        if \(siteNudgeDue\(/.test(trackSrc) && /\} else if \(!\(await AsyncStorage\.getItem\(NUDGE_KEY\)\)\) \{/.test(trackSrc), true)
  const P = await import(join(repo, 'src/lib/pauseReason.ts'))
  const t = k => `[${k}]`
  check('the server\'s new notes show in the crew\'s language',
    ['Auto-closed: ended when they left a company place', 'Started from location: arrived at the office',
     'Started from location: arrived at a company place', 'Started from location: arrived at a home on their list',
     'Started from location: arrived at the office · Auto-closed: ended when they left a company place'].map(n => P.pauseReasonLabel(n, t)),
    ['[pr_auto_left_place]', '[pr_loc_start_office]', '[pr_loc_start_place]', '[pr_loc_start_home]', '[pr_loc_start_office] · [pr_auto_left_place]'])
  const i18n = read('src/lib/i18n.ts')
  for (const k of ['pr_auto_left_place', 'pr_loc_start_office', 'pr_loc_start_place', 'pr_loc_start_home', 'bg_nudge_site_title', 'bg_nudge_site_ios', 'bg_nudge_site_android'])
    check(`${k} is in English, Spanish and Portuguese`, (i18n.match(new RegExp(`\\n    ${k}: '`, 'g')) || []).length, 3)

  // The server side, when the web repo is here: the notes it writes and the grant
  let web = null
  try {
    const dir = join(webRepo, 'supabase/migrations')
    const f = readdirSync(dir)
    const pick = s => f.find(n => n.endsWith(s))
    if (pick('_company_places.sql') && pick('_start_forgotten_days_from_location.sql'))
      web = readFileSync(join(dir, pick('_company_places.sql')), 'utf8') + readFileSync(join(dir, pick('_start_forgotten_days_from_location.sql')), 'utf8')
  } catch { /* no web repo here */ }
  if (!web) console.log('–  company places server checks skipped: no company_places + start_forgotten_days_from_location migrations at', webRepo, '(set RINSEBASE_WEB_REPO)')
  else {
    check('the server lets the crew insert place_id, and calls a place crossing \'place\'',
      /grant insert \(place_id\) on public\.job_site_events to authenticated/.test(web) && /check \(place in \('home', 'office', 'place'\)\)/.test(web), true)
    for (const n of ['Auto-closed: ended when they left a company place', 'Started from location: arrived at the office',
                     'Started from location: arrived at a company place', 'Started from location: arrived at a home on their list'])
      check(`the server writes "${n}"`, web.includes(`'${n}'`), true)
  }
}

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
