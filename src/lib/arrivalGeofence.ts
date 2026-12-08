// src/lib/arrivalGeofence.ts
// Arrival-triggered clock-in prompts (GPS-verified time tracking, Phase 1).
//
// Uses OS geofence REGIONS (Location.startGeofencingAsync), not continuous
// tracking — the OS wakes us only when the phone crosses a property fence, so
// the "off the clock = off the map" privacy model in locationTracker.ts is
// untouched. The only pre-clock-in datum ever recorded is the arrival event at
// the property itself: stored on-device, and written to the time entry only if
// the crew member actually clocks in (clocked_in_at backdates to it — the
// QuickBooks Time pattern: human confirms, no minutes lost).
// Spec: rinse-base-app docs/gps-arrival-clock-in-spec.md

import * as Location from 'expo-location'
import * as TaskManager from 'expo-task-manager'
import * as Notifications from 'expo-notifications'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { supabase, readStoredSession } from './supabase'
import { fmtTimeAt, setCurrentTz, setMultiMarket } from './timezone'
import { uuid4, overlayPending } from './outbox'
import { savePunch } from './timeTracker'
import { myUsersRowFilter, pickMyUsersRow } from './myUsersRow'
import { getBackgroundLocationStatus } from './permissions'
import { tStatic, ti, localeStatic } from './i18n'
import { siteVisitsOn, officeLocation, companyPlaces, markSiteFences, siteFenceKind, onSiteCrossing, flushSiteEvents, noteFencesRegistered } from './siteVisits'
import { SITE_FENCE_STATUSES, OFFICE_FENCE, MAX_SITE_HOMES, placeFence } from './siteVisitRules'
import { effectiveTimeMode } from './dayClock'
import { accuracyMOf, type Stamp } from './punchStamp'
import { arrivalCall, type OtherCleanTime, type StartableClean } from './arrivalRules'

const ARRIVAL_TASK = 'arrival-geofence-task'
const RADIUS_M = 150
const AUTO_MAX_SPEED_MPS = 3 // ~7 mph — faster than a walk = still driving, not working
const MAX_REGIONS = 18            // iOS caps 20 monitored regions per app; leave headroom
const ARRIVAL_FRESH_MS = 12 * 60 * 60 * 1000
const ARRIVAL_KEY = (jobId: string) => `arrival:${jobId}`
const PROMPTED_KEY = (jobId: string) => `arrival_prompted:${jobId}`

// When, not where. It used to carry the region's latitude/longitude too, and
// the clock-in after the prompt stamped that as where the person clocked in:
// the fence's centre is the property's pin, so every such stamp sat 0 m from
// it (Celebrity Clean, 141 entries by 2026-11-22). Where comes from a fix at
// the tap (lib/punchStamp). Arrivals a phone saved before still hold the two
// fields; nothing reads them.
export interface PendingArrival {
  at: string   // ISO instant the fence was crossed
}

// Is this address accurate enough to hang a 150m fence on?
//
// client_addresses.geocode_precision === 'approximate' is a ZIP/city centroid,
// written when no geocoder could resolve the street address. It sits 1-3km
// from the real building — 7-20x this radius. Fencing on one is wrong in both
// directions: the crew arriving at the actual property never crosses the
// fence (no prompt, no auto punch), while driving past the centroid — the
// town centre, which is exactly where roads go — does cross it. The auto-punch
// check below measures distance from the REGION centre, not the property, so a
// crew member stopped at a light near the centroid passes both the distance
// and speed tests and gets a time entry for a job they haven't reached.
// "A spurious notification is recoverable, a spurious time entry is somebody's
// pay" — so such addresses get no fence at all.
//
// A null precision is a legacy coordinate of unknown provenance and stays
// trusted, exactly as before the column existed.
// `!= null` rather than falsy: latitude 0 / longitude 0 are valid.
function canFenceOn(addr: any): boolean {
  return !!addr && addr.lat != null && addr.lng != null && addr.geocode_precision !== 'approximate'
}

function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

// Register one region per assigned job today. Call on Dashboard load /
// refresh. Fails quiet on every path — fences are an enhancement; a manual
// clock-in or Start must never depend on them.
//
// Per-job companies: enter-only fences on cleans not started yet, for the
// arrival clock-in prompt / auto punch below.
// Day-shift companies have no per-job clock, so prompting them to "clock in"
// per property would be wrong. With the company's arrive/leave switch on
// (lib/siteVisits) they get enter AND exit fences on every clean of the day
// that isn't cancelled, started and completed ones included (they leave a few
// minutes after Complete), and each crossing is recorded, silently. With it
// off they get none. On a day with any of those, the office (the company's
// address) gets one too, so leaving it after the last home (the linens) is
// recorded, and so does each of the company's places (a laundry drop-off):
// MAX_SITE_HOMES homes + the office + 2 places is iOS's 20.
export async function refreshArrivalGeofences(user: any) {
  try {
    if (!user?.id) return
    const site = user._timeMode === 'daily'
    // Crossings recorded in a dead zone go up now.
    if (site) flushSiteEvents().catch(() => {})
    if (site && !(await siteVisitsOn(user.tenant_id))) { await stopArrivalGeofences(); return }
    // Geofencing needs "Always"; the clock-in moment owns that escalation.
    if ((await getBackgroundLocationStatus()) !== 'granted') return

    const now = new Date()
    const dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0)
    const dayEnd = new Date(now); dayEnd.setHours(23, 59, 59, 999)
    const { data: jobs } = await supabase
      .from('jobs')
      .select('id, scheduled_start, job_assignments!inner(user_id), client_addresses!jobs_address_id_fkey(lat, lng, geocode_precision)')
      .eq('job_assignments.user_id', user.id)
      .in('status', site ? SITE_FENCE_STATUSES : ['pending_approval', 'scheduled', 'en_route'])
      .gte('scheduled_start', dayStart.toISOString())
      .lte('scheduled_start', dayEnd.toISOString())
      .order('scheduled_start')
      // day-shift fences leave room for the office and the company places
      .limit(site ? MAX_SITE_HOMES : MAX_REGIONS)

    const regions = (jobs ?? [])
      .filter((j: any) => canFenceOn(j.client_addresses))
      .map((j: any) => ({
        identifier: j.id,
        latitude: Number(j.client_addresses?.lat),
        longitude: Number(j.client_addresses?.lng),
        radius: RADIUS_M,
        notifyOnEnter: true,
        notifyOnExit: site,
      }))

    if (regions.length === 0) { await stopArrivalGeofences(); return }
    const office = site ? await officeLocation(user.tenant_id) : null
    if (office) {
      regions.push({ identifier: OFFICE_FENCE, latitude: office.lat, longitude: office.lng, radius: RADIUS_M, notifyOnEnter: true, notifyOnExit: true })
    }
    // The company's other places (a laundry drop-off: CKS 2026-11-25), like the office.
    for (const p of site ? await companyPlaces(user.tenant_id) : []) {
      regions.push({ identifier: placeFence(p.id), latitude: p.lat, longitude: p.lng, radius: RADIUS_M, notifyOnEnter: true, notifyOnExit: true })
    }
    // Before registering: the OS reports every fence the phone is already
    // inside as soon as it's registered, and the handler must know what kind
    // of fence it is by then.
    await markSiteFences(site ? regions.map(r => r.identifier as string) : null)
    // Registering re-fires Enter for every region the phone is already inside:
    // expo-location starts each region over as "unknown" and asks the OS for
    // its state (iOS requestStateForRegion, Android INITIAL_TRIGGER_ENTER).
    // This runs on every Dashboard load, so a crew member opening the app at
    // the property set off one arrival run per load. Register only when the
    // set actually changed.
    if (await sameRegionsRegistered(regions)) return
    // startGeofencingAsync REPLACES the monitored set, so stale regions from
    // yesterday's jobs drop off automatically.
    // With leave fences, the OS answers "outside" for every home the phone
    // isn't at, straight away: note when, so those aren't recorded as leaves.
    if (site) await noteFencesRegistered()
    await Location.startGeofencingAsync(ARRIVAL_TASK, regions)
  } catch { /* enhancement only — never break the dashboard */ }
}

const regionKey = (r: any) =>
  `${r.identifier}@${Number(r.latitude).toFixed(6)},${Number(r.longitude).toFixed(6)}/${Number(r.radius)}${r.notifyOnExit ? '+exit' : ''}`

// Is exactly this set already being monitored? Any doubt reads as "no", which
// registers again — the behaviour before this check existed.
async function sameRegionsRegistered(regions: Location.LocationRegion[]): Promise<boolean> {
  try {
    if (!(await Location.hasStartedGeofencingAsync(ARRIVAL_TASK))) return false
    const opts: any = await TaskManager.getTaskOptionsAsync(ARRIVAL_TASK)
    const live: any[] = Array.isArray(opts?.regions) ? opts.regions : []
    return live.map(regionKey).sort().join('|') === regions.map(regionKey).sort().join('|')
  } catch { return false }
}

// Jobs whose arrival handler is running right now (see the handler).
const inFlight = new Set<string>()

export async function stopArrivalGeofences() {
  await markSiteFences(null)
  try {
    if (await TaskManager.isTaskRegisteredAsync(ARRIVAL_TASK)) {
      await Location.stopGeofencingAsync(ARRIVAL_TASK)
    }
  } catch { /* best-effort */ }
}

// The recorded fence-entry for a job, if fresh — read at clock-in to backdate
// the entry (its time only). Cleared after use (clearPendingArrival).
export async function getPendingArrival(jobId: string): Promise<PendingArrival | null> {
  try {
    const raw = await AsyncStorage.getItem(ARRIVAL_KEY(jobId))
    if (!raw) return null
    const a = JSON.parse(raw) as PendingArrival
    if (Date.now() - new Date(a.at).getTime() > ARRIVAL_FRESH_MS) return null
    return a
  } catch { return null }
}

export async function clearPendingArrival(jobId: string) {
  try { await AsyncStorage.removeItem(ARRIVAL_KEY(jobId)) } catch { /* best-effort */ }
}

// ── BACKGROUND GEOFENCE HANDLER ──
// Runs headless when the OS detects a region crossing; module state can be
// fresh, so everything is rebuilt from storage/session (same pattern as
// crew-location-task).
TaskManager.defineTask(ARRIVAL_TASK, async ({ data, error }: any) => {
  if (error || !data) return
  const { eventType, region } = data as { eventType: Location.GeofencingEventType; region: Location.LocationRegion }
  if (!region?.identifier) return
  const jobId = region.identifier

  // Day-shift arrive/leave fences: record the crossing (lib/siteVisits) and
  // nothing else: no prompt, no time entry, no status change. A fence left
  // over from an earlier day records nothing.
  const fence = await siteFenceKind(jobId)
  if (fence !== 'other') {
    if (fence === 'site' && (eventType === Location.GeofencingEventType.Enter || eventType === Location.GeofencingEventType.Exit)) {
      // The fence's own centre, for timing a leave from the trail (lib/siteVisits).
      const r: any = region
      const centre = r.latitude != null && r.longitude != null
        ? { lat: Number(r.latitude), lng: Number(r.longitude), radius: Number(r.radius) || RADIUS_M }
        : null
      await onSiteCrossing(jobId, eventType === Location.GeofencingEventType.Enter ? 'enter' : 'exit', centre)
    }
    return
  }
  if (eventType !== Location.GeofencingEventType.Enter) return

  // One run per job at a time. The OS can deliver several Enters for the same
  // region within milliseconds (one per registration — see
  // refreshArrivalGeofences), and every run would pass the "already prompted"
  // and "already on the clock" reads below before any of them wrote: Cleanfix,
  // 2026-10-02, five auto clock-ins inside 300 ms. Checked and claimed with no
  // await in between, so a second run in this JS runtime can't slip past.
  // (The server refuses a second open entry too: job_time_entries_one_open_per_job.)
  if (inFlight.has(jobId)) return
  inFlight.add(jobId)

  try {
    // One prompt per job per 12h — re-entering the fence (lunch run, supply
    // trip) must not re-nag.
    const prompted = await AsyncStorage.getItem(PROMPTED_KEY(jobId))
    if (prompted && Date.now() - Number(prompted) < ARRIVAL_FRESH_MS) return

    // Rebuild the user (headless launch has no module state). From the stored
    // sign-in, not getUser(): that is a network call which, with the
    // hour-long token lapsed, first spends ~25 s trying to renew it — most of
    // the time iOS gives a background wake.
    const authId = (await readStoredSession())?.user?.id
    if (!authId) return
    // The row the database acts as (see myUsersRow.ts); .maybeSingle() errored
    // when both of the login's rows were readable, and this gave up.
    const { data: rows } = await supabase.from('users')
      .select('id, tenant_id, auth_user_id, is_active')
      .or(myUsersRowFilter(authId))
    const user = pickMyUsersRow(rows, authId)
    if (!user) return

    // Job still worth prompting for? (Not started/completed/cancelled by a
    // teammate, and this user isn't already on the clock for it.)
    const { data: job } = await supabase
      .from('jobs')
      .select('id, status, scheduled_start, client_addresses!jobs_address_id_fkey(nickname, street, lat, lng, geocode_precision, timezone)')
      .eq('id', jobId)
      .in('status', ['pending_approval', 'scheduled', 'en_route'])
      .maybeSingle()
    if (!job) return
    // Re-check precision at fire time, not just at registration. A region
    // registered this morning can outlive the coordinate it was built from —
    // the geocoder cron re-runs every 20 minutes and may have downgraded the
    // address since. This path can insert a time entry, so it verifies rather
    // than trusting the stale region.
    if (!canFenceOn((job as any).client_addresses)) return
    const { data: openEntry } = await supabase
      .from('job_time_entries').select('id')
      .eq('job_id', jobId).eq('user_id', user.id).is('clocked_out_at', null).limit(1)
    if ((openEntry?.length ?? 0) > 0) return

    // Several units of one building on one map pin: one arrival crosses every
    // unit's fence at once (Busy Bees, Taber Hill, 2026-12-07). Quiet here
    // (lib/arrivalRules) when the person is on the clock at another unit, or
    // another unit is theirs first and its fence asks: one prompt for the
    // building, not one per unit. The arrival is kept (an earlier one stays):
    // a Clock in here starts from it, but never inside the other unit's time
    // (clockInAs, and the server's trigger trg_zx_backdate_after_last_clean).
    // Not marked as prompted, so the next crossing, once that unit is done,
    // asks afresh.
    const addr = (job as any).client_addresses
    const centre = { lat: Number(addr.lat), lng: Number(addr.lng) }
    const [runningElsewhere, startable] = await Promise.all([runningOnOtherCleans(user.id, jobId), startableToday(user.id)])
    if (arrivalCall({ jobId, centre, runningElsewhere, startable, autoAllowed: false, now: Date.now() }) === 'quiet') {
      if (!(await getPendingArrival(jobId))) {
        await AsyncStorage.setItem(ARRIVAL_KEY(jobId), JSON.stringify({ at: new Date().toISOString() }))
      }
      return
    }

    // Record the arrival FIRST — even if the notification is missed, the next
    // manual clock-in on this job backdates to this instant.
    const arrival: PendingArrival = { at: new Date().toISOString() }
    await AsyncStorage.setItem(ARRIVAL_KEY(jobId), JSON.stringify(arrival))
    await AsyncStorage.setItem(PROMPTED_KEY(jobId), String(Date.now()))

    const property = addr?.nickname || addr?.street || tStatic('arrival_generic_property')

    // ── PHASE 2: tenant opt-in AUTO punch ──
    // Only when the owner enabled it AND the arrival verifies as a genuine
    // dwell: a fresh fix must land back inside the fence and not be moving at
    // driving speed — by the time the fix resolves (seconds later), a drive-by
    // is already outside the radius or still fast. Any doubt falls through to
    // the prompt: a spurious notification is recoverable, a spurious time
    // entry is somebody's pay.
    try {
      const { data: tenant } = await supabase.from('tenants')
        .select('auto_clock_in, time_tracking_mode, timezone, multi_market_enabled')
        .eq('id', user.tenant_id).maybeSingle()
      // This runs as a background task, which can be a fresh JS context where
      // App.tsx never ran — arm the zone here so the time quoted in the push
      // is the tenant's, not the phone's.
      setCurrentTz(tenant?.timezone)
      setMultiMarket(tenant?.multi_market_enabled)
      // No auto-punch before the window opens — an early arrival gets the
      // prompt instead (backdate floor already handles early manual punches).
      const windowOpen = Date.now() >= new Date((job as any).scheduled_start).getTime() - 30 * 60000
      // The person's own clock over the company's (lib/dayClock): someone on
      // the day clock never gets a per-clean entry, which would pay the same
      // minutes twice. Before the migration this read fails: the company's.
      const { data: mine } = tenant?.auto_clock_in && windowOpen
        ? await supabase.from('users').select('time_tracking_mode').eq('id', user.id).maybeSingle()
        : { data: null }
      const daily = effectiveTimeMode((mine as any)?.time_tracking_mode, tenant?.time_tracking_mode) === 'daily'
      if (tenant?.auto_clock_in && !daily && windowOpen) {
        // Only when it's plain which clean they've come to: not while a clock
        // runs at another clean, nor when another of their cleans in this
        // building is due too (lib/arrivalRules). Otherwise no fix is taken,
        // and the prompt asks.
        const plain = arrivalCall({ jobId, centre, runningElsewhere, startable, autoAllowed: true, now: Date.now() }) === 'auto'
        const fix = plain ? await Promise.race([
          Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
          new Promise<null>(resolve => setTimeout(() => resolve(null), 8000)),
        ]) as Location.LocationObject | null : null
        const regionLat = (region as any).latitude
        const regionLng = (region as any).longitude
        const dist = fix && regionLat != null
          ? haversineM(fix.coords.latitude, fix.coords.longitude, regionLat, regionLng)
          : Infinity
        const speed = fix?.coords.speed ?? -1 // unknown reads as -1 → passes
        if (fix && dist <= RADIUS_M * 1.3 && speed < AUTO_MAX_SPEED_MPS) {
          // Client-minted id + upsert, not a bare insert. This exact request has
          // been delivered twice by the transport in production: Shine Whistler
          // 2026-08-20, two rows 1.4ms apart carrying an identical clocked_in_at
          // and GPS fix to 14 decimals, billing 410 minutes for a 205-minute
          // clean. One handler run, one .insert(), a lost ack, two rows. Giving
          // the row its id up front makes the replay land on the same row.
          // This is the rule the manual punch and the whole outbox already
          // follow — a time entry IS the crew member's pay.
          const auto = {
            id: uuid4(),
            tenant_id: user.tenant_id, job_id: jobId, user_id: user.id,
            clocked_in_at: arrival.at, entry_type: 'work',
            source: 'auto', arrived_at: arrival.at,
            clock_in_lat: fix.coords.latitude, clock_in_lng: fix.coords.longitude,
            clock_in_accuracy_m: accuracyMOf(fix.coords.accuracy),
          }
          const { data: entry, error: insErr } = await supabase.from('job_time_entries')
            .upsert(auto, { onConflict: 'id' }).select('id').single()
          if ((insErr as any)?.code === '23505') {
            // Already on the clock here: their own Clock in tap, or the web,
            // got there first (one open entry per person per clean). That
            // punch stands. No auto entry, and no "tap to clock in" prompt.
            await clearPendingArrival(jobId)
            return
          }
          // Any other refusal prompts instead, among them 23P01: a clock of
          // theirs runs at another clean (trg_zx_backdate_after_last_clean).
          if (!insErr && entry) {
            await clearPendingArrival(jobId) // consumed — a manual punch must not double-enter
            // Into the phone's saved copy of the clean's clock too: opened at
            // the door on a link too weak to answer, the stop's screen shows
            // the clean as clocked into, not Clock in (lib/timeTracker).
            await savePunch(auto, user.id)
            // Mirror manual clock-in: the job is being worked now. Status guard
            // keeps a teammate's already-started job untouched.
            // started_at = the fence crossing, like the entry (server keeps it
            // only on the move into in_progress, if plausible).
            await supabase.from('jobs').update({ status: 'in_progress', started_at: arrival.at })
              .eq('id', jobId).in('status', ['pending_approval', 'scheduled', 'en_route'])
            await Notifications.scheduleNotificationAsync({
              content: {
                title: `⏱ ${tStatic('auto_clock_in_title')}`,
                body: ti(tStatic('auto_clock_in_body'), {
                  property,
                  time: fmtTimeAt(arrival.at, addr, localeStatic()),
                }),
                sound: 'default',
                data: { type: 'auto_clock_in', jobId },
              },
              trigger: null,
            })
            return // clocked in — no prompt needed
          }
        }
      }
    } catch { /* verification failed — fall through to the prompt */ }

    await Notifications.scheduleNotificationAsync({
      content: {
        title: `📍 ${tStatic('arrival_prompt_title')}`,
        body: ti(tStatic('arrival_prompt_body'), { property }),
        sound: 'default',
        data: { type: 'arrival_prompt', jobId },
      },
      trigger: null,
    })
  } catch { /* headless best-effort */ }
  finally { inFlight.delete(jobId) }
})

// The person's running clocks on other cleans, each with its property's pin
// (null when the clean can't be read). null when the read itself fails.
async function runningOnOtherCleans(userId: string, jobId: string): Promise<Array<{ job_id: string; place: any }> | null> {
  try {
    const { data, error } = await supabase.from('job_time_entries')
      .select('job_id, entry_type, jobs!job_time_entries_job_id_fkey(client_addresses!jobs_address_id_fkey(lat, lng, geocode_precision))')
      .eq('user_id', userId).is('clocked_out_at', null).not('job_id', 'is', null).neq('job_id', jobId)
      .limit(20)
    if (error || !Array.isArray(data)) return null
    return data
      .filter((e: any) => (e.entry_type ?? 'work') === 'work')
      .map((e: any) => ({ job_id: e.job_id, place: e.jobs?.client_addresses ?? null }))
  } catch { return null }
}

// The person's cleans today not started yet, with their pins (the same rows
// the fences were set from). null when the day can't be read: Auto clock-in
// then prompts instead.
async function startableToday(userId: string): Promise<StartableClean[] | null> {
  try {
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0)
    const dayEnd = new Date(); dayEnd.setHours(23, 59, 59, 999)
    const { data, error } = await supabase
      .from('jobs')
      .select('id, scheduled_start, job_assignments!inner(user_id), client_addresses!jobs_address_id_fkey(nickname, street, lat, lng, geocode_precision)')
      .eq('job_assignments.user_id', userId)
      .in('status', ['pending_approval', 'scheduled', 'en_route'])
      .gte('scheduled_start', dayStart.toISOString())
      .lte('scheduled_start', dayEnd.toISOString())
    if (error || !Array.isArray(data)) return null
    return data.map((j: any) => ({
      id: j.id, scheduled_start: j.scheduled_start,
      name: j.client_addresses?.nickname || j.client_addresses?.street || null,
      place: j.client_addresses ?? null,
    }))
  } catch { return null }
}

// The person's own time on other cleans that could overlap a clock-in
// starting at `since` (lib/arrivalRules backdateFloor): running, or stopped
// after it. Waits at most waitMs for the server; what this phone still has
// queued (a clock-out on a weak signal) counts too. Nothing readable = []:
// the server's trigger holds the same line whatever the phone sends.
export async function ownTimeOnOtherCleans(userId: string, jobId: string, since: Date, waitMs = 2500): Promise<OtherCleanTime[]> {
  let rows: any[] = []
  let timer: any
  try {
    const read = supabase.from('job_time_entries')
      .select('id, job_id, user_id, entry_type, clocked_in_at, clocked_out_at')
      .eq('user_id', userId).not('job_id', 'is', null).neq('job_id', jobId)
      .or(`clocked_out_at.is.null,clocked_out_at.gt."${since.toISOString()}"`)
      .limit(50)
    const got: any = await Promise.race([read, new Promise(resolve => { timer = setTimeout(() => resolve(null), waitMs) })])
    if (got && !got.error && Array.isArray(got.data)) rows = got.data
  } catch { /* nothing read */ } finally { clearTimeout(timer) }
  try {
    return await overlayPending('job_time_entries', rows, v => v.user_id === userId && !!v.job_id && v.job_id !== jobId)
  } catch { return rows }
}

// Best-effort quick GPS fix for stamping a crew member's own punches (manual,
// and after the arrival prompt: lib/punchStamp) — must never block or fail the
// punch itself (the entry IS the crew member's pay).
export async function quickGpsStamp(timeoutMs = 2500): Promise<Stamp | null> {
  try {
    const fix = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<null>(resolve => setTimeout(() => resolve(null), timeoutMs)),
    ])
    if (fix && (fix as Location.LocationObject).coords) {
      const { latitude, longitude, accuracy } = (fix as Location.LocationObject).coords
      return { lat: latitude, lng: longitude, accuracyM: accuracyMOf(accuracy) }
    }
  } catch { /* no stamp — punch proceeds unstamped */ }
  return null
}
