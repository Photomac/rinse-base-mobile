// The cached reads behind Home, a job's screen, its Supplies and walkthrough,
// and the prep card — built HERE and nowhere else.
//
// The offline day pack (lib/offlinePrefetch.ts) warms these same reads ahead
// of time so a crew member who opens the app in a dead zone still has the
// day's stops, door codes, arrival notes and checklists. That only works if
// the pack stores EXACTLY the key the screen will look up, holding EXACTLY the
// columns the screen selects. Both sides call these builders, so they cannot
// drift: scripts/test-offline-day-pack.mjs fails if a day-pack screen builds
// its own cachedQuery() key, or reads something jobPackReads() doesn't warm.
//
// Each builder returns { key, q }; q() builds the query when it runs, so
// calling a builder sends nothing.
import { supabase } from './supabase'
import { tenantColumns } from './tenantSettings'
import type { CacheRead } from './dataCache'
import { dayKey, startOfDayInTz, endOfTomorrowInTz } from './timezone'
import { shiftYmd } from './nextArrival'
import { WALKTHROUGH_BAND, isWalkthroughJob } from './walkthrough'
import { isOfficeRole, isMyJob } from './jobScope'
import { jobSelectFor, onlyMine, withJobContext, type ContextRpc } from './crewScope'
import { SCHEDULE_JOB_SELECT } from './pushTap'
import { fetchAllPages } from './fetchAll'
import { inspectionDays, sameDayIds } from './sameDayCheckin'
import { cachedRead } from './dataCache'

/** The property a job is at, however the screen that opened it shaped the row. */
export function jobAddressId(job: any): string | null {
  return job?.client_addresses?.id || job?.address_id || null
}

/** Laundry runs, tasks and inspections: no property checklist, no supplies. */
export function isTaskJob(job: any): boolean {
  return !!job?.job_type && job.job_type !== 'clean'
}

// ── Home ────────────────────────────────────────────────────────────────────

/** crew_job_context(uuid[]) (rinse-base-app 20261113171611): each clean's
 *  client type, and the client's name and phone only where the company lets
 *  crew contact clients (lib/crewScope). */
export const jobContext: ContextRpc = (ids) => supabase.rpc('crew_job_context', { p_job_ids: ids }) as any

/** Home's day as the office reads it. Crew send it through lib/crewScope:
 *  their own cleans only, and no clients embed. */
export const HOME_DAY_SELECT = 'id, job_number, tenant_id, status, scheduled_start, scheduled_end, started_at, is_turnover, route_order, window_minutes, checkin_time, job_type, internal_notes, source_report_id, reservation_id, service_types!jobs_service_id_fkey(name), clients!jobs_client_id_fkey(full_name, phone, client_type), client_addresses!jobs_address_id_fkey(id, street, city, nickname, lockbox_code, lat, lng, geocode_precision, photo_url, timezone), job_assignments(user_id), crew:job_assignments!job_assignments_job_id_fkey(user_id, is_lead, users!job_assignments_user_id_fkey(full_name))'

/**
 * Home's day: jobs from the start of today to the end of TOMORROW (tenant
 * zone): the whole company's for the office, the viewer's own for crew (the
 * server filters them, so no other clean's door code reaches the phone; crew
 * read scope stage 1). Home only ever shows today — DashboardScreen runs
 * every row, live or cached, through homeDayRows() — but the copy saved
 * tonight has to still hold the morning's jobs when the phone has no signal
 * tomorrow. (A strict today window saved at night came back EMPTY offline the
 * next morning: CKS, 2026-10-13.)
 */
export function dashTodayRead(user: any, now: Date): CacheRead {
  const from = startOfDayInTz(now)
  const to = endOfTomorrowInTz(now)
  const office = isOfficeRole(user.role)
  const read = () => onlyMine(supabase.from('jobs')
    .select(jobSelectFor(office, HOME_DAY_SELECT))
    .eq('tenant_id', user.tenant_id), office, user.id)
    .gte('scheduled_start', from.toISOString())
    .lte('scheduled_start', to.toISOString())
    .order('scheduled_start')
  return {
    key: `dash:today:${user.id}`,
    q: office ? read : async () => withJobContext(await read(), jobContext),
  }
}

/** Home's "Needs closing" as the office reads it (crew: lib/crewScope). */
export const HOME_STRANDED_SELECT = 'id, job_number, tenant_id, status, scheduled_start, scheduled_end, is_turnover, job_type, internal_notes, source_report_id, clients!jobs_client_id_fkey(full_name, phone, client_type), client_addresses!jobs_address_id_fkey(id, street, city, nickname, lockbox_code, lat, lng, photo_url, timezone), job_assignments(user_id)'

/**
 * Cleans left open on a PREVIOUS day (Home's "Needs closing"). The day read is
 * a strict today window and Schedule only reaches back a month, so a job that
 * stayed in_progress overnight quietly left the crew's reach — the exact way
 * the 8/16–8/29 backlog built up. Cached like the rest of the day so it
 * survives a dead zone. Deliberately has NO lower date bound: a stranded clean
 * stays actionable until it is closed. The office's whole company; crew their
 * own (filtered on the server).
 */
export function dashStrandedRead(user: any, todayStart: Date): CacheRead {
  const office = isOfficeRole(user.role)
  const read = () => onlyMine(supabase.from('jobs')
    .select(jobSelectFor(office, HOME_STRANDED_SELECT))
    .eq('tenant_id', user.tenant_id), office, user.id)
    .in('status', ['in_progress', 'en_route'])
    .lt('scheduled_start', todayStart.toISOString())
    .order('scheduled_start')
    .limit(50)
  return {
    key: `dash:stranded:${user.id}`,
    q: office ? read : async () => withJobContext(await read(), jobContext),
  }
}

/**
 * Schedule's window (a month back to two months ahead), paged past PostgREST's
 * 1,000-row cap (lib/fetchAll): the whole company's for the office, the
 * viewer's own for crew, filtered on the server. Crew rows used to be the
 * company's too, kept on the phone: every clean past row 1,000 vanished
 * (CKS 1,188, Lee Concierge 1,616, 2026-11-09), and every property's place
 * was on every crew phone. Cancelled cleans are left out.
 */
export function scheduleRead(user: any, from: Date, to: Date): CacheRead {
  const office = isOfficeRole(user.role)
  const read = () => fetchAllPages(() => onlyMine(supabase.from('jobs')
    .select(jobSelectFor(office, SCHEDULE_JOB_SELECT))
    .eq('tenant_id', user.tenant_id), office, user.id)
    .gte('scheduled_start', from.toISOString())
    .lte('scheduled_start', to.toISOString())
    .neq('status', 'cancelled')
    .order('scheduled_start')
    .order('id'))
  return {
    key: `sched:${user.id}`,
    q: office ? read : async () => withJobContext(await read(), jobContext),
  }
}

/** One job with Schedule's columns, as Schedule would list it for this person
 *  (lib/pushTap): any of the company's for the office, one they are on for
 *  crew. A push tap and "Inspections to review" open it. */
export function scheduleJobById(user: any, jobId: string): PromiseLike<{ data: any; error: any; status?: number }> {
  const office = isOfficeRole(user.role)
  const read = onlyMine(supabase.from('jobs')
    .select(jobSelectFor(office, SCHEDULE_JOB_SELECT))
    .eq('id', jobId).eq('tenant_id', user.tenant_id), office, user.id)
    .maybeSingle()
  return office ? read : (async () => withJobContext(await read, jobContext))()
}

/** Home's day shift (daily time tracking): the person's open shift, a
 *  job_time_entries row with no job and no clock-out. Start / End my day save
 *  their answer under this key (writeCacheEntry), so a reload with no signal
 *  shows what this phone last did, not the read from before it. */
export function dashShiftRead(user: any): CacheRead {
  return {
    key: `dash:shift:${user.id}`,
    q: () => supabase.from('job_time_entries')
      .select('id, clocked_in_at')
      .eq('user_id', user.id).is('job_id', null).eq('entry_type', 'shift').is('clocked_out_at', null)
      .order('clocked_in_at', { ascending: false }).limit(1).maybeSingle(),
  }
}

/** The rows Home shows for one tenant day: the office's whole company, crew
 *  only their own. Rows outside `ymd` never pass — the read carries tomorrow,
 *  and a cached copy can be from an earlier day. */
export function homeDayRows(rows: any[] | null | undefined, user: any, ymd: string): any[] {
  return (isOfficeRole(user.role) ? (rows ?? []) : (rows ?? []).filter(j => isMyJob(j, user.id)))
    .filter(j => dayKey(j.scheduled_start) === ymd)
}

/**
 * The inspections on this list that a guest arrives on. Never in the way of the
 * list: no inspections asks nothing, and a failed read marks nothing. Only dates
 * are read, no guest details. Soonest first from today, so at PostgREST's
 * 1,000-row cap what falls off is the far end of Schedule's window.
 */
export async function sameDayInspections(user: any, list: string, jobs: any[]): Promise<Set<string>> {
  const { addressIds, from, to } = inspectionDays(jobs, j => dayKey(j.scheduled_start))
  if (!addressIds.length || !from || !to) return new Set()
  const today = dayKey(new Date().toISOString())
  const { data, error } = await cachedRead<any[]>({
    key: `arrivals:${list}:${user.id}`,
    q: () => supabase.from('property_reservations')
      .select('address_id, checkin_date')
      .eq('tenant_id', user.tenant_id)
      .in('address_id', addressIds)
      .gte('checkin_date', from > today ? from : today)
      .lte('checkin_date', to)
      .neq('platform', 'owner_block')
      .neq('status', 'cancelled')
      .order('checkin_date'),
  })
  return error ? new Set() : sameDayIds(jobs, data ?? [], j => dayKey(j.scheduled_start))
}

// ── A job's screen (JobDetailScreen) ────────────────────────────────────────

export const tenantVideoRead = (tenantId: string): CacheRead => ({
  key: `tenvideo:${tenantId}`,
  q: () => tenantColumns(tenantId, ['video_walkthroughs_enabled']),
})

/** The company's switch (tenants.inspection_videos_to_owner, rinse-base-app,
 *  CKS 2026-12-09; lib/inspectionVideos): an inspector records walk-through and
 *  problem videos on an inspection, for the property owner. Its own request,
 *  read only on an inspection, so a clean's screen asks for nothing more; and
 *  not in the shared settings request (lib/tenantColumnsCore), where a
 *  database without the column would send every clean's settings back to one
 *  request each. Before that migration it fails, which means off. */
export const inspectionVideosTenantRead = (tenantId: string): CacheRead => ({
  key: `inspvid:${tenantId}`,
  q: () => supabase.from('tenants').select('inspection_videos_to_owner').eq('id', tenantId).maybeSingle(),
})

/** What this clean still owes in walkthrough videos (lib/videosOwed). */
export const videosOwedRead = (jobId: string): CacheRead => ({
  key: `videosowed:${jobId}`,
  q: () => supabase.rpc('job_videos_owed', { p_job_id: jobId }) as any,
})

/** The crew member's own route-ordered jobs on this job's day, for "Stop k of M".
 *  The day is the PHONE's calendar day, as the screen has always ranked it. */
export function routeStopRead(job: any, user: any): CacheRead {
  const day = new Date(job.scheduled_start)
  const start = new Date(day); start.setHours(0, 0, 0, 0)
  const end = new Date(day); end.setHours(23, 59, 59, 999)
  return {
    key: `route:${job.id}:${user.id}`,
    q: () => supabase.from('jobs')
      .select('id, route_order, job_assignments!inner(user_id)')
      .eq('tenant_id', user.tenant_id)
      .eq('job_assignments.user_id', user.id)
      .not('route_order', 'is', null)
      .gte('scheduled_start', start.toISOString())
      .lte('scheduled_start', end.toISOString()),
  }
}

/** Who arrives after this clean: the property's stays from the day before the
 *  clean on, and the property / company default check-in times. */
export function nextArrivalReads(job: any, addrId: string, tenantId: string) {
  const cleanYmd = dayKey(job.scheduled_start)
  return {
    stays: {
      key: `nextarr:${job.id}`,
      q: () => supabase.from('property_reservations')
        .select('id, platform, guest_name, calendar_id, checkin_date, checkout_date, checkin_time')
        .eq('address_id', addrId).eq('status', 'confirmed')
        .gte('checkout_date', shiftYmd(cleanYmd, -1))
        .order('checkin_date').limit(60),
    } as CacheRead,
    property: {
      key: `nextarr:addr:${addrId}`,
      q: () => supabase.from('client_addresses')
        .select('default_checkin_time').eq('id', addrId).maybeSingle(),
    } as CacheRead,
    company: {
      key: `nextarr:ten:${tenantId}`,
      q: () => tenantColumns(tenantId, ['default_checkin_time']),
    } as CacheRead,
  }
}

export const crewNoteRead = (jobId: string): CacheRead => ({
  key: `crewnote:${jobId}`,
  q: () => supabase.from('jobs')
    .select('crew_note, crew_note_at_clock_in').eq('id', jobId).maybeSingle(),
})

export const crewNoteAckRead = (jobId: string, userId: string): CacheRead => ({
  key: `crewnoteack:${jobId}:${userId}`,
  q: () => supabase.from('job_crew_note_acks')
    .select('note').eq('job_id', jobId).eq('user_id', userId),
})

/** Smart-lock code, laundry/pet flags, turnover times, client type, guest count,
 *  and rule_key (a job rule's departure check: lib/departureCheck).
 *  The client type comes from crew_job_context (as `clients.client_type`), not a
 *  clients embed: once crew read scope is on, crew can't read the client row
 *  unless the company lets them contact clients. */
export const jobMetaRead = (jobId: string): CacheRead => ({
  key: `jobmeta:${jobId}`,
  q: async () => withJobContext(await supabase.from('jobs')
    .select('seam_access_code, laundry_done_onsite, pet_fee_applied, checkout_time, checkin_time, window_minutes, urgency, rule_key, reservation_id, property_reservations(guest_count, pet_count, platform, reservation_id)')
    .eq('id', jobId)
    .maybeSingle(), jobContext, jobId),
})

/** Everyone on the job, lead first. user_id is who the server counts as on
 *  it (is_my_job), even where the name can't be read. */
export const jobCrewRead = (jobId: string): CacheRead => ({
  key: `crew:${jobId}`,
  q: () => supabase.from('job_assignments')
    .select('user_id, is_lead, users!job_assignments_user_id_fkey(id, full_name)')
    .eq('job_id', jobId)
    .order('is_lead', { ascending: false }),
})

/** The property: size, crew notes, door code, WiFi, arrival instructions, bag
 *  color, staging photos (URLs only), pets. The day pack saves it, so the door
 *  code and the WiFi are on the phone at a dead-zone home (CKS, 2026-10-19).
 *  Also where it is (pin, precision, the address with its zip) for the Maps
 *  tap: the job a list hands the screen may carry no pin and never the zip
 *  (lib/mapsLink, iClean 2026-11-12). */
export const propMetaRead = (addrId: string): CacheRead => ({
  key: `propmeta:${addrId}`,
  q: () => supabase.from('client_addresses')
    .select('bedrooms, bathrooms, sqft, beds, sleeps, crew_notes, lockbox_code, wifi_name, wifi_password, arrival_instructions, laundry_bag_color, laundry_bag_count, staging_photos, pet_friendly, pet_fee, street, city, state, zip, lat, lng, geocode_precision')
    .eq('id', addrId)
    .maybeSingle(),
})

/** The property's lead-only notes (address_lead_notes, web 20261029175055):
 *  owner closet codes and the like. The server returns the row only to lead
 *  cleaners and the office, so everyone else saves and shows nothing. The day
 *  pack saves it with the door code. Before the table exists the read fails
 *  and nothing is saved or shown. */
export const leadNotesRead = (addrId: string): CacheRead => ({
  key: `leadnotes:${addrId}`,
  q: () => supabase.from('address_lead_notes')
    .select('notes')
    .eq('address_id', addrId)
    .maybeSingle(),
})

/** Every crew member's punches on the job (the on-the-clock line). */
export const crewClockRead = (jobId: string): CacheRead => ({
  key: `crewclock:${jobId}`,
  q: () => supabase.from('job_time_entries')
    .select('user_id, clocked_in_at, clocked_out_at, pause_reason')
    .eq('job_id', jobId),
})

/** The viewer's own punches on the job — or the whole job's, for desk staff
 *  recording hours on a clean they aren't crew on. */
export function timeEntriesRead(jobId: string, userId: string, wholeJob: boolean): CacheRead {
  return {
    key: `time:${jobId}:${wholeJob ? 'job' : userId}`,
    q: () => {
      let q = supabase.from('job_time_entries')
        .select(wholeJob ? '*, users!job_time_entries_user_id_fkey(full_name)' : '*')
        .eq('job_id', jobId)
      if (!wholeJob) q = q.eq('user_id', userId)
      return q.order('clocked_in_at')
    },
  }
}

/** The property's lines: the card's fallback for a clean that was never
 *  seeded. trainee_only: the line is for trainees only (lib/traineeLines). */
export const checklistTemplateRead = (addressId: string): CacheRead => ({
  key: `tmpl:${addressId}`,
  q: () => supabase.from('address_checklist_templates')
    .select('id, room, title, sort_order, requires_photo, trainee_only')
    .eq('address_id', addressId)
    .order('room').order('sort_order'),
})

/** The job's own checklist rows — the list the owner dashboard reads too.
 *  trainee_only: the line is for trainees only (lib/traineeLines); the card
 *  decides who sees it, so one saved copy serves every viewer. */
export const checklistRowsRead = (jobId: string): CacheRead => ({
  key: `chkrows:${jobId}`,
  q: () => supabase.from('job_checklist_items')
    .select('id, room, task, sort_order, completed, photo_required, room_id, item_kind, level, result, issue_note, trainee_only')
    .eq('job_id', jobId)
    .order('room').order('sort_order'),
})

/** The clean's lines that ask for more than a tick: a video clip (video_mode)
 *  or a question (answer_type, and the crew's answer), each with its clips,
 *  landed and on their way from a crew phone (lib/lineVideos, lib/lineAnswers;
 *  rinse-base-app migration 20261106190000_checklist_line_videos). Its own
 *  read: before that migration the server refuses it (no such column), and the
 *  card reads a failed read as every line a tick, so nothing changes until it
 *  applies. flag_answer is the office's, read but never shown to the crew. */
export const lineVideosRead = (jobId: string): CacheRead => ({
  key: `linevids:${jobId}`,
  q: () => supabase.from('job_checklist_items')
    .select('id, video_mode, answer_type, flag_answer, answer, job_videos(id, duration_seconds), job_videos_on_the_way(id, duration_seconds)')
    .eq('job_id', jobId).or('video_mode.neq.off,answer_type.neq.tick'),
})

/** The clean's trainee lines that ask for a photo (lib/traineeLines; rinse-base-app
 *  migration 20261214024426_trainee_line_photo_ask). Its own read: before that
 *  migration the server refuses it (no such column), and the card reads a
 *  failed read as no line asking, so nothing changes until it applies. */
export const photoAskRead = (jobId: string): CacheRead => ({
  key: `photoask:${jobId}`,
  q: () => supabase.from('job_checklist_items')
    .select('id')
    .eq('job_id', jobId).eq('photo_asked', true),
})

export const tenantSeedRead = (tenantId: string): CacheRead => ({
  key: `tenseed:${tenantId}`,
  q: () => tenantColumns(tenantId, ['default_checklist_seed']),
})

export const roomsRead = (addressId: string): CacheRead => ({
  key: `rooms:${addressId}`,
  q: () => supabase.from('property_rooms')
    .select('id, room_type, instance_no, name, sort_order, execution_mode')
    .eq('address_id', addressId).is('archived_at', null).order('sort_order'),
})

export const roomSignoffsRead = (jobId: string): CacheRead => ({
  key: `signoffs:${jobId}`,
  q: () => supabase.from('job_room_signoffs')
    .select('id, room_id, completed_at, job_id').eq('job_id', jobId),
})

export const addressModeRead = (addressId: string): CacheRead => ({
  key: `addrmode:${addressId}`,
  q: () => supabase.from('client_addresses')
    .select('checklist_execution_mode').eq('id', addressId),
})

export const tenantModeRead = (tenantId: string): CacheRead => ({
  key: `tenmode:${tenantId}`,
  q: () => tenantColumns(tenantId, ['checklist_execution_mode'], 'list'),
})

export const photoRequirementsRead = (addressId: string): CacheRead => ({
  key: `preq:${addressId}`,
  q: () => supabase.from('property_photo_requirements')
    .select('id, room_id, required, area_name, sort_order, created_at')
    .eq('address_id', addressId).order('sort_order'),
})

/** Does the company want an after photo on every clean (tenants.require_after_photo,
 *  on by default: the gate's no_after_photo)? Read when a clean opens and in the
 *  day pack, so Complete with no answer from the gate knows it (lib/
 *  afterPhotoOffline). Nothing saved, or a database without it, is not known,
 *  which lets the Complete go, as before. */
export const afterPhotoTenantRead = (tenantId: string): CacheRead => ({
  key: `tenafter:${tenantId}`,
  q: () => tenantColumns(tenantId, ['require_after_photo']),
})

/** Does the company hold crews to the property's required shots
 *  (tenants.enforce_photo_requirements)? The shot counter shows only when on. */
export const photoEnforceRead = (tenantId: string): CacheRead => ({
  key: `tenphotoreq:${tenantId}`,
  q: () => tenantColumns(tenantId, ['enforce_photo_requirements']),
})

/** The latest shot per required photo (URLs only — no image is downloaded). */
export const requirementShotsRead = (jobId: string): CacheRead => ({
  key: `pshot:${jobId}`,
  q: () => supabase.from('job_photos')
    .select('id, photo_requirement_id, photo_url, created_at')
    .eq('job_id', jobId).not('photo_requirement_id', 'is', null)
    .order('created_at', { ascending: false }),
})

/** Photo counts per checklist item; with each photo's type and Check first
 *  line, the saved copy also says whether the clean has its after photo
 *  (lib/afterPhotoOffline, Complete with no answer from the gate). */
export const itemPhotosRead = (jobId: string): CacheRead => ({
  key: `photos:${jobId}`,
  q: () => supabase.from('job_photos').select('caption, checklist_item_id, photo_type, check_first_line_id').eq('job_id', jobId),
})

// ── Check first (lib/checkFirst.ts) ─────────────────────────────────────────
// Each its own read, so a failed one shows nothing and blocks nothing.

/** The property's Check first lines (archived ones are never shown). */
export const checkFirstLinesRead = (addrId: string): CacheRead => ({
  key: `cflines:${addrId}`,
  q: () => supabase.from('property_check_first_lines')
    .select('id, body, photo_required, sort_order, created_at, archived_at')
    .eq('address_id', addrId).is('archived_at', null)
    .order('sort_order').order('created_at'),
})

/** Who ticked which line on this clean, and when. */
export const checkFirstTicksRead = (jobId: string): CacheRead => ({
  key: `cfticks:${jobId}`,
  q: () => supabase.from('job_check_first_ticks')
    .select('line_id, user_id, line_text, ticked_at, users!job_check_first_ticks_user_id_fkey(full_name)')
    .eq('job_id', jobId),
})

/** The photos photo lines asked for (URLs only). */
export const checkFirstPhotosRead = (jobId: string): CacheRead => ({
  key: `cfphotos:${jobId}`,
  q: () => supabase.from('job_photos')
    .select('check_first_line_id, photo_url')
    .eq('job_id', jobId).not('check_first_line_id', 'is', null),
})

/** When the clean started (daily mode has no clock-in): a line written after it doesn't block. */
export const checkFirstStartRead = (jobId: string): CacheRead => ({
  key: `cfstart:${jobId}`,
  q: () => supabase.from('jobs').select('started_at').eq('id', jobId).maybeSingle(),
})

/** The company's switch (tenants.check_first_required): lines block Complete only when on. */
export const checkFirstTenantRead = (tenantId: string): CacheRead => ({
  key: `cften:${tenantId}`,
  q: () => tenantColumns(tenantId, ['check_first_required']),
})

/** The company's "Start my day before a clean" switch (tenants.clean_start_needs_day,
 *  rinsebase-app 20261124132236; lib/timeFix dayNeededFirst). Its own request,
 *  read only when Start is tapped on a day-shift clean, so a clean's screen
 *  asks for nothing more. Before that migration it fails, which means off. */
export const cleanStartNeedsDayRead = (tenantId: string): CacheRead => ({
  key: `csnd:${tenantId}`,
  q: () => supabase.from('tenants').select('clean_start_needs_day').eq('id', tenantId).maybeSingle(),
})

/** The company's "Fix my times" switch (tenants.crew_time_fixes, rinsebase-app
 *  crew_time_fixes migration, CKS Perfections 2026-11-25; lib/timeFix
 *  timeFixesOn). Its own request, read when End my day is tapped and with My
 *  week's asks, so a clean's screen asks for nothing more. Before that
 *  migration it fails, which means on (as before the switch). */
export const crewTimeFixesRead = (tenantId: string): CacheRead => ({
  key: `ctfx:${tenantId}`,
  q: () => supabase.from('tenants').select('crew_time_fixes').eq('id', tenantId).maybeSingle(),
})

/** The company's "Location required to clock in" switch
 *  (tenants.clock_in_needs_location, rinsebase-app
 *  20261202203448_clock_in_needs_location, True Shine 2026-12-02;
 *  lib/needsLocation). Its own request, read only when Clock in, Resume or
 *  Start my day is tapped, so a clean's screen asks for nothing more. Before
 *  that migration the read errors, which means off. */
export const clockInNeedsLocationRead = (tenantId: string): CacheRead => ({
  key: `cinl:${tenantId}`,
  q: () => supabase.from('tenants').select('clock_in_needs_location').eq('id', tenantId).maybeSingle(),
})

/** The company's clock-in location switch and office pin (lib/clockInLocation).
 *  On its own: before its migration this read errors, which means off. */
export const clockInRuleRead = (tenantId: string): CacheRead => ({
  key: `cilrule:${tenantId}`,
  // home_base_*: the company location, exact only when the office placed it
  // (lib/dayClock companyLocationSite). Before that migration the read fails
  // and clockInRule reads it as off with no location: a punch as before.
  q: () => tenantColumns(tenantId, ['clock_in_location_required', 'lat', 'lng', 'home_base_precision', 'home_base_label']),
})

/** The clean's property and how far its pin can be trusted. */
export const clockInSiteRead = (jobId: string): CacheRead => ({
  key: `cilsite:${jobId}`,
  q: () => supabase.from('jobs')
    .select('client_addresses!jobs_address_id_fkey(nickname, street, lat, lng, geocode_precision)').eq('id', jobId).maybeSingle(),
})

// ── Supplies (JobInventoryScreen) ───────────────────────────────────────────

// A line the office marked "Not at this home" (address_inventory.not_supplied,
// web migration 20261111164723: no dishwasher, no pods) isn't on the crew's
// list. The column must be live before this ships: filtering on a column that
// doesn't exist is a 400 and an empty Supplies screen.
export const inventoryItemsRead = (addrId: string): CacheRead => ({
  key: `inv:items:${addrId}`,
  q: () => supabase.from('address_inventory')
    .select('id, item_name, category, par_level, unit, room_id, linen_item_type_id')
    .eq('address_id', addrId)
    .eq('not_supplied', false)
    .order('category', { nullsFirst: false })
    .order('item_name'),
})

/** The company's linen types and what each set holds (lib/linenSets: the
 *  pieces shown under a set wherever linen is packed or carried). Its own
 *  read on purpose: linen_item_types.contents arrives with web migration
 *  20261207201329_linen_set_contents, and on a database without it this read
 *  fails alone and no pieces show; the linen lines themselves are unchanged. */
export const linenTypesRead = (tenantId: string): CacheRead => ({
  key: `linentypes:${tenantId}`,
  q: () => supabase.from('linen_item_types').select('id, name, archived_at, contents').eq('tenant_id', tenantId),
})

export const inventoryLogRead = (jobId: string): CacheRead => ({
  key: `inv:log:${jobId}`,
  q: () => supabase.from('job_inventory_log')
    // restock_level: which kind of low ("Opened the last one" / "Out"), web
    // migration 20261110183341_restock_level (lib/inventoryLogSave).
    .select('id, job_id, inventory_id, item_name, qty_used, qty_remaining, needs_restock, restock_level, notes, incident_id, restocked_at, client_notified_at, created_at')
    .eq('job_id', jobId),
})

export const inventoryRoomsRead = (addrId: string): CacheRead => ({
  key: `inv:rooms:${addrId}`,
  q: () => supabase.from('property_rooms')
    .select('id, room_type, instance_no, name, sort_order')
    .eq('address_id', addrId)
    .is('archived_at', null)
    .order('sort_order'),
})

/** Extra linen the office added for this booking on the Linen Pull Sheet. */
export const linenExtrasRead = (jobId: string): CacheRead => ({
  key: `inv:extras:${jobId}`,
  q: () => supabase.from('turnover_linen_extras')
    .select('inventory_id, extra_qty')
    .eq('job_id', jobId),
})

/** What's flagged low at this home and not restocked yet, on any visit:
 *  the Supplies screen's "already flagged low here" (lib/restockView).
 *  Filtered through the property's catalog, which every signed-in user of
 *  the company reads (crew can't see every clean in jobs). */
export const openRestockRead = (addrId: string): CacheRead => ({
  key: `inv:open:${addrId}`,
  q: () => supabase.from('job_inventory_log')
    .select('id, job_id, inventory_id, item_name, notes, created_at, address_inventory!job_inventory_log_inventory_id_fkey!inner(address_id)')
    .eq('needs_restock', true)
    .eq('address_inventory.address_id', addrId)
    .order('created_at', { ascending: false })
    .limit(100),
})

/** The company's switch (tenants.crew_supply_counts): may the crew add
 *  counts, or only Mark low. Its own read, so a database without the column
 *  fails this one alone and the screen keeps its counts. */
export const supplyCountsTenantRead = (tenantId: string): CacheRead => ({
  key: `scten:${tenantId}`,
  q: () => tenantColumns(tenantId, ['crew_supply_counts']),
})

/** The company's switch (tenants.restock_two_choice, web migration
 *  20261110183317_restock_two_choice_switch): the crew mark a low supply
 *  "Opened the last one" or "Out" instead of one Mark low. Its own read, so a
 *  database without the column fails this one alone, which means off. */
export const restockTwoChoiceTenantRead = (tenantId: string): CacheRead => ({
  key: `rtcten:${tenantId}`,
  q: () => tenantColumns(tenantId, ['restock_two_choice']),
})

/** The company's number (tenants.stay_rating_photos_required, rinse-base-app
 *  CKS 2026-11-10): how many Before/Damage photos a rating under 5 stars needs
 *  before it saves (lib/stayPhotos). Its own read, so a database without the
 *  column fails this one alone, which means off. */
export const stayPhotosTenantRead = (tenantId: string): CacheRead => ({
  key: `srpten:${tenantId}`,
  q: () => tenantColumns(tenantId, ['stay_rating_photos_required']),
})

/** The company's switch (tenants.stay_rating_at_arrival, rinse-base-app CKS
 *  2026-11-17): the stay rating is asked right after the Arrival walkthrough
 *  video, and Start opens the recorder on Arrival (lib/stayAsk). Its own read,
 *  so a database without the column fails this one alone, which means off. */
export const stayAtArrivalTenantRead = (tenantId: string): CacheRead => ({
  key: `sraten:${tenantId}`,
  q: () => tenantColumns(tenantId, ['stay_rating_at_arrival']),
})

/** The clean's photos that show how the guests left it (lib/stayPhotos
 *  STAY_PHOTO_TYPES), counted for a rating under 5 stars. Read only when the
 *  company asks for photos; photos still on the phone are counted apart. */
export const stayPhotosRead = (jobId: string): CacheRead => ({
  key: `srphotos:${jobId}`,
  q: () => supabase.from('job_photos')
    .select('id, photo_type').eq('job_id', jobId).in('photo_type', ['before', 'issue', 'damage']),
})

// ── The inspection walkthrough (WalkthroughChecklist) ───────────────────────

export const walkthroughLinesRead = (jobId: string): CacheRead => ({
  key: `wtlines:${jobId}`,
  q: () => supabase.from('job_checklist_items')
    .select('id, room, task, sort_order, result, issue_note, photo_required, follow_up, info_key')
    .eq('job_id', jobId).gte('sort_order', WALKTHROUGH_BAND).order('sort_order'),
})

/** What each walkthrough line asks beyond Looks good / Not right: a question
 *  (answer_type, level, the answer), a clip (video_mode, with the clips landed
 *  and on their way), the office's problem answer. Its own read (rinse-base-app
 *  20261106230000_inspection_walkthrough_questions, after phase 1): before the
 *  migrations it fails, and every line is a check as before. */
export const walkthroughAsksRead = (jobId: string): CacheRead => ({
  key: `wtasks:${jobId}`,
  q: () => supabase.from('job_checklist_items')
    .select('id, answer_type, video_mode, flag_answer, level, answer, job_videos(id, duration_seconds), job_videos_on_the_way(id, duration_seconds)')
    .eq('job_id', jobId).gte('sort_order', WALKTHROUGH_BAND).or('video_mode.neq.off,answer_type.neq.tick'),
})

export const walkthroughPhotosRead = (jobId: string): CacheRead => ({
  key: `wtphotos:${jobId}`,
  q: () => supabase.from('job_photos')
    .select('checklist_item_id').eq('job_id', jobId).not('checklist_item_id', 'is', null),
})

export const trashDaysRead = (addrId: string): CacheRead => ({
  key: `wttrash:${addrId}`,
  q: () => supabase.from('client_addresses').select('trash_pickup_days').eq('id', addrId).maybeSingle(),
})

/** The lines an inspector marked Not right at this job's home that no later
 *  inspection has marked OK (lib/carriedLines.ts; web migration
 *  20261020131842_walkthrough_carried_lines). On a clean: the crew card. On an
 *  inspection: the "Missed last time" block, with this visit's own rows. */
export const carriedLinesRead = (jobId: string): CacheRead => ({
  key: `wtcarry:${jobId}`,
  // GET (the function is STABLE): a read, with a read's deadline (lib/netFetch).
  q: () => supabase.rpc('walkthrough_carried_lines', { p_job_id: jobId }, { get: true }),
})

/** The arrival prep this clean hangs off, if the office linked one
 *  (rinse-base-app job_arrivals, 20261111123505_arrival_hangs_off_its_turnover:
 *  job_id = the arrival, parent_job_id = this clean), with who was on it, its
 *  photos and its videos, in one read (lib/arrivalPrep). Every embed is
 *  hinted: job_arrivals has two foreign keys into jobs, job_assignments two
 *  into users. Crew can read all of it company-wide (job_arrivals_select,
 *  job_photos_select, job_videos_select). An empty list: nothing linked. */
export const arrivalPrepRead = (jobId: string): CacheRead => ({
  key: `arrprep:${jobId}`,
  q: () => supabase.from('job_arrivals')
    .select('job_id, arrival:jobs!job_arrivals_job_id_fkey(id, status, scheduled_start, started_at, crew:job_assignments!job_assignments_job_id_fkey(is_lead, users!job_assignments_user_id_fkey(full_name)), job_photos!job_photos_job_id_fkey(id, photo_url, photo_type, caption, created_at, taken_at, users!job_photos_user_id_fkey(full_name)), job_videos!job_videos_job_id_fkey(id, video_url, video_type, caption, duration_seconds, recorded_at, created_at, users!job_videos_user_id_fkey(full_name)))')
    .eq('parent_job_id', jobId)
    .limit(1),
})

// ── "Get ready for today" (PrepCard) ────────────────────────────────────────

/** The cleans the prep card covers: still ahead of (or under) the crew, at a
 *  real property. Laundry runs, tasks and inspections take nothing along. */
export function prepJobs(jobs: any[]): any[] {
  return jobs.filter((j: any) =>
    (j.job_type ?? 'clean') === 'clean' && j.client_addresses?.id &&
    ['scheduled', 'en_route', 'in_progress'].includes(j.status))
}

/**
 * The prep card's reads for one tenant day. Keyed by the day, so the copy the
 * day pack saves for tomorrow is not overwritten by today's card, and comes
 * back tomorrow morning with no signal. Rows are looked up by property / job
 * id, so a copy saved for a slightly different set of cleans still serves the
 * ones it holds.
 */
export function prepReads(user: any, cleans: any[], ymd: string) {
  const addrIds = [...new Set(cleans.map((j: any) => j.client_addresses?.id as string).filter(Boolean))]
  const jobIds = cleans.map((j: any) => j.id as string)
  return {
    tenant: {
      key: `prep:ten:${user.tenant_id}`,
      q: () => tenantColumns(user.tenant_id, ['crew_prep_linens', 'default_checkin_time']),
    } as CacheRead,
    addresses: {
      key: `prep:addr:${user.id}:${ymd}`,
      q: () => supabase.from('client_addresses')
        .select('id, lockbox_code, arrival_instructions, laundry_bag_color, default_checkin_time, timezone').in('id', addrIds),
    } as CacheRead,
    // Yesterday → tomorrow, blocks included: a block is only noise when the
    // stay it echoes or buffers is in view (see lib/nextArrival).
    stays: {
      key: `prep:resv2:${user.id}:${ymd}`,
      q: () => supabase.from('property_reservations')
        .select('id, address_id, platform, guest_name, calendar_id, checkin_date, checkout_date, checkin_time').in('address_id', addrIds)
        .gte('checkout_date', shiftYmd(ymd, -1)).lte('checkin_date', shiftYmd(ymd, 1)).eq('status', 'confirmed'),
    } as CacheRead,
    // restock_level: "Opened the last one" / "Out" on the line (web migration 20261110183341_restock_level).
    // Every open flag at the day's properties, logged on any clean by anyone,
    // through prep_restock_flags (rinse-base-app 20261113171611): once a
    // company's crew read scope is on, crew can't read other crews' cleans,
    // and a join on them would drop those flags. Kept in the shape the card
    // and older saved copies have ({ item_name, restock_level, jobs: { address_id } }).
    restock: {
      key: `prep:restock:${user.id}:${ymd}`,
      q: async () => {
        const res: any = await supabase.rpc('prep_restock_flags', { p_address_ids: addrIds }, { get: true })
        return res.error ? res : { ...res, data: ((res.data ?? []) as any[]).map(r => ({ item_name: r.item_name, restock_level: r.restock_level, jobs: { address_id: r.address_id } })) }
      },
    } as CacheRead,
    linen: {
      key: `prep:linen:${user.id}:${ymd}`,
      q: () => supabase.from('address_inventory')
        .select('id, address_id, item_name, par_level, sort_order, linen_item_type_id').in('address_id', addrIds)
        .eq('category', 'Linens').gt('par_level', 0),
    } as CacheRead,
    // What each set holds, for the pieces under "Linens to bring".
    types: linenTypesRead(user.tenant_id),
    extras: {
      key: `prep:extras:${user.id}:${ymd}`,
      q: () => supabase.from('turnover_linen_extras')
        .select('job_id, inventory_id, extra_qty').in('job_id', jobIds),
    } as CacheRead,
    // Check first lines at the day's properties (lib/checkFirst.ts).
    checkFirst: {
      key: `prep:cflines:${user.id}:${ymd}`,
      q: () => supabase.from('property_check_first_lines')
        .select('address_id, body, photo_required, sort_order, created_at, archived_at').in('address_id', addrIds)
        .is('archived_at', null),
    } as CacheRead,
  }
}

// ── The linen driver's stops ───────────────────────────────────────────────

/**
 * The cleans this person DRIVES (jobs.driver_user_id, web migration
 * 20261103214000_driver_on_clean): they drop off the clean linen and pick up
 * the soiled. A driver is not on the clean's crew (job_assignments), so none of
 * Home's crew reads find these. Today and the next six days; a finished clean
 * stays, because pick-up comes after it.
 */
export function driverStopsRead(user: any, now: Date): CacheRead {
  const from = startOfDayInTz(now)
  const to = new Date(from.getTime() + 7 * 86_400_000)
  return {
    key: `driver:stops:${user.id}`,
    q: () => supabase.from('jobs')
      .select('id, tenant_id, status, scheduled_start, scheduled_end, linen_dropped_at, linen_collected_at, client_addresses!jobs_address_id_fkey(id, street, city, state, zip, nickname, lockbox_code, lat, lng, geocode_precision, timezone, laundry_bag_color, laundry_bag_count), crew:job_assignments!job_assignments_job_id_fkey(user_id, users!job_assignments_user_id_fkey(full_name))')
      .eq('tenant_id', user.tenant_id)
      .eq('driver_user_id', user.id)
      .eq('job_type', 'clean')
      .not('status', 'in', '(cancelled,no_show)')
      .gte('scheduled_start', from.toISOString())
      .lt('scheduled_start', to.toISOString())
      .order('scheduled_start'),
  }
}

/** The driver's end-of-day bag return for one company day (linen_returns,
 *  web migration 20261109150521_linen_bags_returned): their own row or none. */
export function driverReturnRead(user: any, day: string): CacheRead {
  return {
    key: `driver:return:${user.id}:${day}`,
    q: () => supabase.from('linen_returns')
      .select('returned_to, returned_at')
      .eq('driver_user_id', user.id)
      .eq('return_day', day)
      .maybeSingle(),
  }
}

/** The linen to bring to those stops: each property's Linens list and each
 *  clean's extras, the same rows the Pull Sheet and PrepCard read. */
export function driverLinenReads(user: any, stops: any[]) {
  const addrIds = [...new Set(stops.map((j: any) => j.client_addresses?.id).filter(Boolean))] as string[]
  const jobIds = stops.map((j: any) => j.id as string)
  return {
    linen: {
      key: `driver:linen:${user.id}`,
      q: () => supabase.from('address_inventory')
        .select('id, address_id, item_name, par_level, sort_order, linen_item_type_id').in('address_id', addrIds)
        .eq('category', 'Linens').gt('par_level', 0),
    } as CacheRead,
    extras: {
      key: `driver:extras:${user.id}`,
      q: () => supabase.from('turnover_linen_extras')
        .select('job_id, inventory_id, extra_qty').in('job_id', jobIds),
    } as CacheRead,
    // What each set holds, for the pieces under "What's in the bags".
    types: linenTypesRead(user.tenant_id),
  }
}

/** When each stop's bags are picked up at the office (CKS, 2026-11-09): the
 *  properties' usual checkout and pickup minutes, and the company's checkout
 *  for a property with none. Separate from the stops read on purpose:
 *  linen_pickup_minutes arrives with web migration
 *  20261109144316_driver_follows_lead_and_linen_pickup, and naming it in the stops read would
 *  empty the whole card on a database without it. This read fails alone, and
 *  the card then shows no pickup times. */
export function driverPickupReads(user: any, stops: any[]) {
  const addrIds = [...new Set(stops.map((j: any) => j.client_addresses?.id).filter(Boolean))] as string[]
  return {
    places: {
      key: `driver:pickup:${user.id}`,
      q: () => supabase.from('client_addresses')
        .select('id, default_checkout_time, linen_pickup_minutes').in('id', addrIds),
    } as CacheRead,
    company: {
      key: `driver:pickupco:${user.id}`,
      q: () => supabase.from('tenants').select('default_checkout_time').eq('id', user.tenant_id).maybeSingle(),
    } as CacheRead,
  }
}

/** The prep card's day-keyed reads carry the day as their last segment. */
export const PREP_DAY_KEY = /^prep:(addr|resv2|restock|linen|extras|cflines):([^:]+)(?::(\d{4}-\d{2}-\d{2}))?$/

// ── Whose keys these are (lib/cachePrune) ──────────────────────────────────

// The keys above that belong to ONE job (keyed by its id, then sometimes a
// user) or to ONE property. cachePrune.ts drops them when no stop worth
// keeping is left; everything else (Home, Schedule, company settings, the prep
// card's day keys) is never dropped there. A new per-job or per-property
// builder must be listed here, or its keys are kept for ever:
// scripts/test-cache-prune.mjs fails until it is.
const JOB_KEYS = new Set(['cilsite', 'chkrows', 'jobmeta', 'crew', 'crewclock', 'time', 'photos', 'pshot', 'signoffs',
  'route', 'crewnote', 'crewnoteack', 'wtlines', 'wtphotos', 'wtcarry', 'wtasks', 'cfticks', 'cfphotos', 'cfstart',
  // the stay rating's photo count (stayPhotosRead), pruned with its clean
  'srphotos',
  // lib/lineVideos: the clean's lines that ask for a clip or a question, with their clips and answers
  'linevids',
  // lib/traineeLines: the clean's trainee lines that ask for a photo
  'photoask',
  // lib/arrivalPrep: the arrival prep this clean hangs off, with its photos
  'arrprep',
  // lib/crewNote: "Got it" remembered on this device (dataCache:crewNoteAck:<job>:<user>)
  'crewNoteAck', 'videosowed'])
const PROPERTY_KEYS = new Set(['tmpl', 'rooms', 'addrmode', 'preq', 'propmeta', 'leadnotes', 'wttrash', 'cflines'])

/** The job or property a cache key (without dataCache's prefix) belongs to,
 *  or null when it belongs to neither. */
export function cacheKeyOwner(key: string): { job: string } | { property: string } | null {
  const [kind, a, b] = key.split(':')
  const job = (id?: string) => (id ? { job: id } : null)
  const property = (id?: string) => (id ? { property: id } : null)
  // inv:open:<property> is what's flagged low at the home (openRestockRead)
  if (kind === 'inv') return a === 'log' || a === 'extras' ? job(b) : a === 'items' || a === 'rooms' || a === 'open' ? property(b) : null
  if (kind === 'nextarr') return a === 'addr' ? property(b) : a === 'ten' ? null : job(a)
  if (JOB_KEYS.has(kind)) return job(a)
  if (PROPERTY_KEYS.has(kind)) return property(a)
  return null
}

// ── The day pack: everything one job's screens read on open ─────────────────

/** A pack read; `then` names reads that only apply once this one's answer is
 *  known (the walkthrough, only on a job whose checklist is one). */
export type PackRead = CacheRead & { then?: (data: any) => CacheRead[] }

/**
 * Every cached read a crew member's phone makes on opening this job — the job
 * screen, its Supplies screen, and its walkthrough — gated the way those
 * screens gate them, for `user` as a crew member ON the job.
 */
export function jobPackReads(job: any, user: any): PackRead[] {
  const addrId = jobAddressId(job)
  const isTask = isTaskJob(job)
  const dailyMode = user._timeMode === 'daily'
  const walkthrough = (): CacheRead[] => [
    walkthroughLinesRead(job.id), walkthroughPhotosRead(job.id), walkthroughAsksRead(job.id),
    ...(addrId ? [trashDaysRead(addrId), carriedLinesRead(job.id)] : []),
  ]
  const reads: PackRead[] = [
    // A required video can stop Complete with no signal: what's owed goes in the pack.
    { ...tenantVideoRead(user.tenant_id), then: row => (!isTask && row?.video_walkthroughs_enabled === true ? [videosOwedRead(job.id)] : []) },
    // loadChecklist / loadChecklistForAddress
    ...(addrId ? [checklistTemplateRead(addrId)] : []),
    { ...checklistRowsRead(job.id), then: rows => (!isTask && Array.isArray(rows) && isWalkthroughJob(rows) ? walkthrough() : []) },
    // Lines that ask for a clip or a question, and the crew's answers (the
    // record button, the answer controls, and Complete with no signal).
    ...(!isTask ? [lineVideosRead(job.id)] : []),
    // Trainee lines that ask for a photo (the ask and its photo button with no signal).
    ...(!isTask ? [photoAskRead(job.id)] : []),
    tenantSeedRead(user.tenant_id),
    ...(addrId ? [
      roomsRead(addrId), roomSignoffsRead(job.id), addressModeRead(addrId),
      tenantModeRead(user.tenant_id), photoRequirementsRead(addrId), requirementShotsRead(job.id),
    ] : []),
    // loadPhotoRequirements (cleans at a property): the company's switch; the
    // shots and requirements are the checklist card's reads above.
    ...(addrId && !isTask ? [photoEnforceRead(user.tenant_id)] : []),
    itemPhotosRead(job.id),
    // loadTimeEntries / loadCrewClock
    timeEntriesRead(job.id, user.id, false),
    ...(!dailyMode && !isTask ? [crewClockRead(job.id)] : []),
    // loadPropMeta
    jobMetaRead(job.id),
    jobCrewRead(job.id),
    ...(addrId ? [propMetaRead(addrId), leadNotesRead(addrId)] : []),
    // The clock-in location check, so it still works in a dead zone.
    clockInRuleRead(user.tenant_id),
    clockInSiteRead(job.id),
    // loadCrewNote
    crewNoteRead(job.id),
    crewNoteAckRead(job.id, user.id),
  ]
  // loadNextArrival
  if (!isTask && job.client_addresses?.id && job.scheduled_start) {
    const n = nextArrivalReads(job, job.client_addresses?.id, user.tenant_id)
    reads.push(n.stays, n.property, n.company)
  }
  // loadRouteStop: a job with no route order is never ranked.
  if (job.route_order != null && job.scheduled_start) reads.push(routeStopRead(job, user))
  // What the last inspection here found and no inspection has cleared since
  // (the crew card at the top of the clean).
  if (!isTask && addrId) reads.push(carriedLinesRead(job.id))
  // The arrival prep this clean hangs off, with its photos (the crew card
  // "From the arrival prep"). The rows only: the photo files are not saved.
  if (!isTask) reads.push(arrivalPrepRead(job.id))
  // The Supplies screen (cleans and inspections), with what's already
  // flagged low at the home, the company's counts switch and its two-choice
  // restock switch.
  if ((!isTask || job.job_type === 'inspection') && addrId) {
    reads.push(inventoryItemsRead(addrId), inventoryLogRead(job.id), inventoryRoomsRead(addrId), linenExtrasRead(job.id),
      openRestockRead(addrId), supplyCountsTenantRead(user.tenant_id), restockTwoChoiceTenantRead(user.tenant_id))
    // What each linen set holds (lib/linenSets), shown under the set on the Linens list.
    reads.push(linenTypesRead(user.tenant_id))
  }
  // The stay rating's photo rule (StayRatingCard, lib/stayPhotos): the
  // company's number, so a rating under 5 stars is held to it with no signal.
  if (!isTask) reads.push(stayPhotosTenantRead(user.tenant_id))
  // ...and whether it rates at arrival, so Start opens the recorder with no signal.
  if (!isTask) reads.push(stayAtArrivalTenantRead(user.tenant_id))
  // Whether every clean needs an after photo, so Complete knows with no signal.
  if (!isTask) reads.push(afterPhotoTenantRead(user.tenant_id))
  // loadCheckFirst (cleans only): the clean's ticks, line photos and start are
  // read only at a property that has lines.
  if (!isTask && addrId) {
    reads.push(
      checkFirstTenantRead(user.tenant_id),
      { ...checkFirstLinesRead(addrId), then: rows => (Array.isArray(rows) && rows.length
        ? [checkFirstTicksRead(job.id), checkFirstPhotosRead(job.id), checkFirstStartRead(job.id)] : []) },
    )
  }
  // An inspection visit opens the walkthrough directly.
  if (job.job_type === 'inspection') reads.push(...walkthrough())
  // ...and whether the company sends its videos to the property owner, so the
  // 🎥 recorder is there with no signal (CKS 2026-12-09, lib/inspectionVideos).
  if (job.job_type === 'inspection') reads.push(inspectionVideosTenantRead(user.tenant_id))
  return reads
}
