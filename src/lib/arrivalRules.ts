// src/lib/arrivalRules.ts
// The arrival clock-in at a building with several cleans on one map pin.
//
// Busy Bees, 2026-12-07: Taber Hill has five units, every one on the same pin,
// so one arrival crosses every unit's fence at once. Each fence ran its own
// arrival handler, and each looked only at its own clean: with Auto clock-in
// on, the clocks of several units started together; and the next unit's Clock
// in, backdated to that same arrival, started hours early, over the unit just
// finished. The same minutes were paid twice.
//
// Pure: no React Native imports, so scripts/test-multi-unit-arrival.mjs runs
// this file as it is. lib/arrivalGeofence and JobDetailScreen read the rows
// and act on the answers.

export const FENCE_RADIUS_M = 150
// Auto clock-in starts a clean's clock no earlier than this before its start.
export const AUTO_WINDOW_MS = 30 * 60_000

export function metresBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export interface Pin {
  lat: number | string | null | undefined
  lng: number | string | null | undefined
  geocode_precision?: string | null
}

const num = (v: any): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/** Is this property inside the fence around `centre`? A property with no pin,
 *  or only a town-centre one ('approximate'), never is: nobody can say. */
export function atSameSpot(centre: { lat: number; lng: number }, place: Pin | null | undefined, radiusM = FENCE_RADIUS_M): boolean {
  if (!place || place.geocode_precision === 'approximate') return false
  const lat = num(place.lat), lng = num(place.lng)
  if (lat == null || lng == null) return false
  return metresBetween(centre.lat, centre.lng, lat, lng) <= radiusM
}

export type ArrivalCall = 'quiet' | 'prompt' | 'auto'

export interface StartableClean {
  id: string
  scheduled_start: string
  name?: string | null      // the property's nickname, else its street
  place: Pin | null
}

/** Which of two of the person's cleans in one building is theirs first: the
 *  earlier start; at the same start, by name as a person reads it ("Unit 2"
 *  before "Unit 10"); then by id, so every fence answers the same. */
export function comesFirst(a: StartableClean, b: StartableClean): boolean {
  const ta = new Date(a.scheduled_start).getTime(), tb = new Date(b.scheduled_start).getTime()
  if (ta !== tb) return ta < tb
  const byName = String(a.name ?? '').localeCompare(String(b.name ?? ''), 'en', { numeric: true, sensitivity: 'base' })
  if (byName !== 0) return byName < 0
  return a.id < b.id
}

export interface ArrivalFacts {
  jobId: string
  centre: { lat: number; lng: number }                 // the fence that was crossed
  // The person's running clocks on OTHER cleans, each with its property
  // (place null = not known). null = couldn't be read.
  runningElsewhere: Array<{ job_id: string; place: Pin | null }> | null
  // The person's cleans of the day not started yet, this one included, with
  // their property's name. null = couldn't be read.
  startable: StartableClean[] | null
  // The company's Auto clock-in is on, the person isn't on a day clock, and
  // this clean's window is open.
  autoAllowed: boolean
  now: number
}

/**
 * What crossing one clean's fence does:
 *  - 'quiet': no prompt, no punch. The person is on the clock at another clean
 *    in this building (they haven't arrived anywhere), or another of their
 *    cleans here is theirs first (comesFirst): its fence asks, once for the
 *    building, not once per unit. The arrival is kept, so a Clock in here
 *    later starts from it, but not inside the other clean's time.
 *  - 'prompt': "You have arrived, tap to clock in", as before. Also when Auto
 *    clock-in can't tell which clean: another of their cleans in this
 *    building is due too, or a clock still runs at another clean elsewhere.
 *    A spurious notification is recoverable; a spurious time entry is
 *    somebody's pay.
 *  - 'auto': Auto clock-in may punch (the fix and speed checks still apply).
 */
export function arrivalCall(f: ArrivalFacts): ArrivalCall {
  const running = f.runningElsewhere ?? []
  if (running.some(r => r.job_id !== f.jobId && atSameSpot(f.centre, r.place))) return 'quiet'
  const here = (f.startable ?? []).filter(c => c.id !== f.jobId && atSameSpot(f.centre, c.place))
  const me = f.startable?.find(c => c.id === f.jobId)
  if (me && here.some(c => comesFirst(c, me))) return 'quiet'
  if (!f.autoAllowed) return 'prompt'
  // Unknown: the server still refuses an auto punch while another clean's
  // clock runs (trigger trg_zx_backdate_after_last_clean), and the phone falls
  // back to the prompt.
  if (running.some(r => r.job_id !== f.jobId)) return 'prompt'
  if (f.startable == null) return 'prompt'
  const due = here.filter(c => new Date(c.scheduled_start).getTime() - AUTO_WINDOW_MS <= f.now)
  return due.length > 0 ? 'prompt' : 'auto'
}

export interface OtherCleanTime {
  id?: string
  job_id: string | null
  entry_type?: string | null
  clocked_out_at: string | null
}

/**
 * The start of a clock-in backdated to the arrival: never inside the person's
 * own time on another clean. No earlier than the end of that time, or now
 * while that clock still runs. Day shifts (no job), the same clean and pauses
 * that ended before the arrival don't count.
 *
 * The same rule as the server's trigger trg_zx_backdate_after_last_clean
 * (rinsebase-app migration time_entry_backdate_after_last_clean), which holds
 * it whatever the phone sends; this is so the screen and its message say it
 * at the tap.
 */
export function backdateFloor(candidate: Date, others: OtherCleanTime[], jobId: string, now: Date): { at: Date; lifted: boolean } {
  let running = false
  let ended: number | null = null
  for (const e of others) {
    if (!e.job_id || e.job_id === jobId) continue
    if ((e.entry_type ?? 'work') !== 'work') continue
    if (e.clocked_out_at == null) { running = true; continue }
    const out = new Date(e.clocked_out_at).getTime()
    if (!Number.isFinite(out) || out <= candidate.getTime()) continue
    ended = ended == null ? out : Math.max(ended, out)
  }
  const floor = running ? now.getTime() : ended
  if (floor == null) return { at: candidate, lifted: false }
  const at = Math.min(floor, now.getTime())
  if (at <= candidate.getTime()) return { at: candidate, lifted: false }
  return { at: new Date(at), lifted: true }
}
