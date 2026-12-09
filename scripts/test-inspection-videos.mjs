#!/usr/bin/env node
// Videos on an inspection (CKS Perfections, 2026-12-09; src/lib/inspectionVideos.ts).
//
// With the company's switch on (tenants.inspection_videos_to_owner, rinse-base-app)
// and walkthrough videos on, an inspector records on an inspection: Walk-through
// (stored 'after', where the recorder opens) or Problem found (stored 'before').
// The videos go to the property owner with the clean; the photos stay with the
// office. Switch off, or a database without the column: nothing changes.
//
// Runs the REAL src/lib/inspectionVideos.ts and src/lib/stayAsk.ts under Node's
// type stripping and checks:
//   • the switch is on only when its read worked and says so (no column, an
//     error or no answer is off);
//   • on an inspection the recorder opens on Walk-through, lists Walk-through
//     then Problem found, and names them so; a clean keeps Arrival / Finished;
// and, in the code:
//   • the switch is its own request, only on an inspection (never in the
//     company's shared settings request, which a missing column would send
//     back to one request per setting on every clean), saved with the day for
//     an inspection only;
//   • the 🎥 chip: a clean as before; an inspection only with both switches on
//     and not yet filed or held (except for the office: a filed inspection's
//     videos reach the owner at once, so a later clip would go unreviewed);
//     never a task, a laundry run or a departure check; never read-only;
//   • a 'before' video on an inspection is never a clean's Arrival: the
//     recorder makes no arrival guess and shows no late-arrival note there,
//     and the stay rating after a video, the rating at arrival, Start's
//     arrival question and the videos a clean owes all stay cleans only;
//   • the strings in English, Spanish and Portuguese.
//
// Usage: node scripts/test-inspection-videos.mjs
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
// inspectionVideos imports './jobScope' the way Metro wants it; Node needs the file.
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === './jobScope' && ctx.parentURL?.includes('/src/lib/')) {
      return next(pathToFileURL(join(repo, 'src/lib/jobScope.ts')).href, ctx)
    }
    return next(spec, ctx)
  },
})
let pass = 0, fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const read = p => readFileSync(join(repo, p), 'utf8')
const has = (src, s) => src.includes(s)
const I = await import(join(repo, 'src/lib/inspectionVideos.ts'))
const S = await import(join(repo, 'src/lib/stayAsk.ts'))

// ── the switch ──────────────────────────────────────────────────────────────
check('on only when the read worked and says so',
  [I.inspectionVideosOn({ data: { inspection_videos_to_owner: true }, error: null }),
   I.inspectionVideosOn({ data: { inspection_videos_to_owner: false }, error: null }),
   I.inspectionVideosOn({ data: null, error: null })],
  [true, false, false])
check('a database without the column (42703), any error, or no answer at all is off',
  [I.inspectionVideosOn({ data: null, error: { code: '42703', message: 'column tenants.inspection_videos_to_owner does not exist' } }),
   I.inspectionVideosOn({ data: { inspection_videos_to_owner: true }, error: { message: 'x' } }),
   I.inspectionVideosOn(null), I.inspectionVideosOn(undefined), I.inspectionVideosOn({ data: { inspection_videos_to_owner: 'true' } })],
  [false, false, false, false, false])

// ── filed or held: done for the inspector ───────────────────────────────────
// Filing (completed_at) and holding (held_at) both complete the visit on the
// server, and the app marks it completed on screen when the form files or
// holds it: the visit's status is the answer.
const visit = (status, job_type = 'inspection') => ({ status, job_type })
check('a filed or held inspection (its visit completed) is done for the inspector and the crew',
  ['inspector', 'cleaner', 'lead_cleaner', 'trainee', null].map(r => I.inspectionFiledReadOnly(r, visit('completed'))), [true, true, true, true, true])
check('…an unfiled one is not (booked, on the way, under way)',
  ['scheduled', 'en_route', 'in_progress', 'pending_approval'].map(s => I.inspectionFiledReadOnly('inspector', visit(s))), [false, false, false, false])
check('…never for the office, who still change a filed inspection',
  ['owner', 'admin', 'manager', 'dispatcher'].map(r => I.inspectionFiledReadOnly(r, visit('completed'))), [false, false, false, false])
check('…inspections only (a finished clean has its own rule), and no job is nothing',
  [I.inspectionFiledReadOnly('cleaner', visit('completed', 'clean')), I.inspectionFiledReadOnly('cleaner', visit('completed', 'task')), I.inspectionFiledReadOnly('cleaner', null)],
  [false, false, false])
const web = process.env.RINSEBASE_WEB_REPO
const holdMig = web && join(web, 'supabase/migrations/20261111113625_inspection_held_until_clean_done.sql')
if (holdMig && existsSync(holdMig)) {
  const mig = readFileSync(holdMig, 'utf8')
  const fn = mig.slice(mig.indexOf('create or replace function public.fn_held_inspection_follows_clean()'))
  check('the web: a hold completes the inspector\'s visit, as filing does',
    /update public\.jobs v\s+set status = 'completed',[\s\S]{0,200}and v\.job_type = 'inspection'/.test(fn), true)
}

// ── the recorder's kinds ────────────────────────────────────────────────────
check('an inspection opens on Walk-through (stored as after)', I.INSPECTION_DEFAULT_TYPE, 'after')
check('…and lists Walk-through, then Problem found; a clean keeps Arrival, then Finished',
  [I.walkthroughTypes(true), I.walkthroughTypes(false)], [['after', 'before'], ['before', 'after']])
check('the names: Walk-through / Problem found on an inspection, Arrival / Finished on a clean',
  [I.walkthroughTypeKey('after', true), I.walkthroughTypeKey('before', true), I.walkthroughTypeKey('before', false), I.walkthroughTypeKey('after', false)],
  ['insp_video_walk', 'insp_video_problem', 'walkthrough_type_before', 'walkthrough_type_after'])
check('only the video types job_videos takes (no new value)',
  [...new Set([...I.walkthroughTypes(true), ...I.walkthroughTypes(false)])].every(t => ['before', 'after', 'line'].includes(t)), true)
check('a video on an inspection never asks for the stay rating (the card doesn\'t show on a non-clean)',
  [S.asksAfterVideo({ type: 'before', shows: false, rated: false, atArrival: true }), S.asksAfterVideo({ type: 'after', shows: false, rated: false })],
  [false, false])

// ── the read ────────────────────────────────────────────────────────────────
const reads = read('src/lib/jobReads.ts')
const core = read('src/lib/tenantColumnsCore.ts')
check('its own request of its own column, with its own key (before the migration it fails, which means off)',
  has(reads, "export const inspectionVideosTenantRead = (tenantId: string): CacheRead => ({\n  key: `inspvid:${tenantId}`,\n  q: () => supabase.from('tenants').select('inspection_videos_to_owner').eq('id', tenantId).maybeSingle(),\n})"), true)
check('…never in the company\'s shared settings request', has(core, 'inspection_videos_to_owner'), false)
const readsCode = reads.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
check('…nor added to any other read', (readsCode.match(/inspection_videos_to_owner/g) ?? []).length, 1)
check('the day pack saves it for an inspection only',
  has(reads, "if (job.job_type === 'inspection') reads.push(inspectionVideosTenantRead(user.tenant_id))"), true)

// ── the job's screen ────────────────────────────────────────────────────────
const detail = read('src/screens/JobDetailScreen.tsx')
check('off until its read says on', has(detail, 'const [inspectionVideosSwitch, setInspectionVideosSwitch] = useState(false)'), true)
check('read on open, only on an inspection',
  has(detail, 'if (isInspection) {\n      cachedRead(inspectionVideosTenantRead(user.tenant_id))\n        .then(r => setInspectionVideosSwitch(inspectionVideosOn(r)))\n        .catch(() => {})\n    }'), true)
check('…an inspection with the switch on, until it is filed or held (the office keeps it)',
  has(detail, 'const inspectionVideos = isInspection && inspectionVideosSwitch && !inspectionFiledReadOnly(user.role, job)'), true)
check('…the visit as the screen has it: no read of the record of its own',
  [has(detail, "from('job_inspections')"), has(detail, 'inspectionFiledReadOnly(user.role, job)')], [false, true])
check('the 🎥 chip: cleans as before, an inspection with the switch, both with videos on and not read-only',
  has(detail, "{(!isTask || inspectionVideos) && videoEnabled && !readOnly && (\n              <TouchableOpacity style={styles.actionChip} onPress={() => openWalkthrough(null)}>"), true)
check('…the only 🎥 walkthrough chip (no second one for tasks or laundry)', (detail.match(/onPress=\{\(\) => openWalkthrough\(null\)\}/g) ?? []).length, 1)
check('the recorder opens on Walk-through on an inspection (no clock guess), the shared default on a clean',
  has(detail, 'const defaultType = isInspection ? INSPECTION_DEFAULT_TYPE : walkthroughDefault({ started: isStarted, startedAt: firstIn, now: Date.now() })'), true)

// A 'before' video on an inspection is never an Arrival.
check('the stay rating (and the ask after a video) stay cleans only', has(detail, 'const stayShows = isStarted && !isTask && !isResidential'), true)
check('…the ask after a saved video goes through that gate',
  has(detail, 'if (stayAskOpen || !asksAfterVideo({ type, shows: stayShows && !readOnly, rated: stay.saved, atArrival: ratesAtArrival })) return false'), true)
check('…rating at arrival (Start opens the recorder on Arrival) stays cleans only',
  has(detail, 'const ratesAtArrival = rateAtArrival && videoEnabled && !isTask && !isResidential'), true)
check('…leaving Start\'s arrival recorder asks only where the card shows', has(detail, 'if (stayShows && !readOnly && !stay.saved) askStayAtArrival(false)'), true)
check('…what a clean owes is read for cleans only (Start\'s arrival question and the chip count read it)',
  [(detail.match(/loadVideosOwed\(\)/g) ?? []).length, (detail.match(/if \(videoEnabled && !isTask\) loadVideosOwed\(\)/g) ?? []).length], [3, 3])
check('…and the day pack saves it for cleans only',
  has(reads, 'then: row => (!isTask && row?.video_walkthroughs_enabled === true ? [videosOwedRead(job.id)] : [])'), true)
const at = s => detail.indexOf(s)
check('…an inspection closes by filing, before Complete\'s videos-owed gate',
  [at('if (isInspection) {') > 0, at('if (isInspection) {') < at('const videosLeft = '), at('if (isTask) { await completeJobNoPhotoCheck(); return }') < at('const videosLeft = ')], [true, true, true])

// ── the recorder ────────────────────────────────────────────────────────────
const walk = read('src/screens/WalkthroughScreen.tsx')
check('an inspection, not a checklist line\'s clip', has(walk, "const inspection = !line && job?.job_type === 'inspection'"), true)
check('no arrival guess on an inspection: what the clean has is not asked, so the type stays where it opened',
  has(walk, 'const arrival = lineId || inspection ? null : arrivalOnClean('), true)
check('…so the late-arrival note (it needs a known "no arrival") never shows there',
  has(walk, "{!line && videoType === 'before' && hasArrival === false && job.status !== 'completed'"), true)
check('the two kinds in the inspection\'s order and names', [has(walk, '{walkthroughTypes(inspection).map(tp => ('), has(walk, "t(tp === 'line' ? 'line_video_clip' : walkthroughTypeKey(tp, inspection))")], [true, true])
check('the list says whose videos they are', has(walk, "t(inspection ? 'insp_video_list_title' : 'walkthrough_list_title')") && has(walk, "t(inspection ? 'insp_video_none' : 'walkthrough_none')"), true)
check('the note on an inspection: videos to the property owner, photos to the office',
  has(walk, "{inspection && !recording && !recorded && <Text style={styles.inspNote}>{t('insp_video_note')}</Text>}"), true)
check('saved as the kind chosen, through the same queue (job_id = the inspection)',
  has(walk, "video_type: line ? 'line' : videoType, duration_seconds: recorded.duration"), true)

// ── strings ─────────────────────────────────────────────────────────────────
const i18n = read('src/lib/i18n.ts')
const KEYS = ['insp_video_walk', 'insp_video_problem', 'insp_video_note', 'insp_video_list_title', 'insp_video_none']
check('the new strings in English, Spanish and Portuguese', KEYS.map(k => (i18n.match(new RegExp(`\\b${k}: `, 'g')) ?? []).length), KEYS.map(() => 3))
check('the note in English', has(i18n, "insp_video_note: 'Videos on an inspection go to the property owner with the clean. Photos stay with your office.'"), true)

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
