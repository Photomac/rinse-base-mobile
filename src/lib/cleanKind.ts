// What kind of job a card is, on Home's list (beside the time) and on
// Schedule's list (the line under the address).
//
// The cards used to say only "🏠 Turnover" (and "↔ Back-to-back"), so every
// other clean looked alike: CKS's arrival preps (service "Property
// Prep--Arrival"), second runs and linen restocks were told apart only by the
// owner who built the schedule (Catherine, 2026-10-14). The job's service name
// (jobs.service_id → service_types.name, as the office typed it) now says it.
//
// One rule keeps it from saying the same thing twice: on a turnover the
// "🏠 Turnover" tag stays, in the crew's language, and the service follows it
// unless the service's own name already says turnover ("STANDARD TURNOVER",
// "Airbnb Turnover"), which the tag has said. A synced turnover with no
// service reads exactly as it always did.
//
// Laundry runs and tasks get no service: their title already names them
// (🧺 Laundry run, 📌 the task's note), as on the job screen. An inspection
// keeps its "🔍 Inspection" title and shows its service ("Final Inspection")
// here like any clean.
//
// The rows come from `service_types!jobs_service_id_fkey(name)` on the list
// queries. A row cached before that embed existed has no `service_types` and
// reads as it did before.
//
// Back-to-back is not on this line any more: it is its own coloured pill
// (b2bTag, components/B2BPill), beside the time on both cards. Top Tier
// Property Care's crew prioritize the cleans where a guest checks in the same
// day, and grey text on the kind line was easy to miss (Steven Toth,
// 2026-12-18).
//
// An arrival-day clean has its own pill too, in blue: "🔑 Guest arrives ·
// 4:00 PM" (arrivalDayCheckin). The next guest checks in that day and nobody
// is due out, because the office moved the clean there from an earlier
// checkout or made it by hand. It used to read "⚡ Back-to-back · 5h", a window
// from a checkout that never happened that day (Busy Bees, 2026-12-26).
//
// No imports, so scripts/test-clean-kind.mjs can run it as is.

export interface KindJob {
  job_type?: string | null
  is_turnover?: boolean | null
  window_minutes?: number | null
  /** An inspection a guest arrives on: lib/sameDayCheckin. */
  same_day_checkin?: boolean
  /** The next guest's check-in, when the database knows one (jobs.checkin_time). */
  checkin_time?: string | null
  scheduled_start?: string | null
  service_types?: { name?: string | null } | null
}

/** The service's name as the office typed it, trimmed; null when there is none. */
export function serviceName(job: KindJob | null | undefined): string | null {
  const name = job?.service_types?.name
  return typeof name === 'string' && name.trim() ? name.trim() : null
}

/** Does this service name already say "turnover" (in English, or in the
 *  crew's own word for it)? */
export function saysTurnover(name: string, turnoverLabel: string): boolean {
  if (/turn[\s-]*over/i.test(name)) return true
  const label = turnoverLabel.trim().toLowerCase()
  return !!label && name.toLowerCase().includes(label)
}

/**
 * The card's kind, in order, each part ready to print:
 *   ['🏠 Turnover', 'Standard Clean'], ['Property Prep--Arrival'], [].
 * Home joins them after the time with ' · '; Schedule puts them on one line.
 * A back-to-back is b2bTag's pill, not a part.
 */
export function kindParts(
  job: KindJob,
  labels: { turnover: string; backToBack: string },
): string[] {
  const parts: string[] = []
  const typed = job.job_type === 'laundry_run' || job.job_type === 'task'
  const service = typed ? null : serviceName(job)
  if (job.is_turnover) {
    parts.push(`🏠 ${labels.turnover}`)
    if (service && !saysTurnover(service, labels.turnover)) parts.push(service)
  } else if (service) {
    parts.push(service)
  }
  return parts
}

export type B2BTone = 'rapid' | 'tight' | 'normal'

/** "5h", "4.5h", "45m": the turnaround window, as the web's ⚡ B2B badge writes it. */
export function windowText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  return m >= 60 ? `${Math.round((m / 60) * 10) / 10}h` : `${m}m`
}

/**
 * The back-to-back pill on a card, or null: a clean whose next guest checks in
 * the same day (jobs.window_minutes, set by the calendar sync), or an
 * inspection on a day a guest arrives (same_day_checkin, no window).
 *   { text: '⚡ Back-to-back · 5h', tone: 'normal' }
 * The tone is the window, on the sync's own thresholds (jobs.urgency): under
 * 2h rapid, under 4h tight. An inspection reads normal.
 */
export function b2bTag(job: KindJob, label: string): { text: string; tone: B2BTone } | null {
  const m = job.window_minutes
  if (m != null && Number.isFinite(m)) {
    return { text: `⚡ ${label} · ${windowText(m)}`, tone: m < 120 ? 'rapid' : m < 240 ? 'tight' : 'normal' }
  }
  if (job.same_day_checkin) return { text: `⚡ ${label}`, tone: 'normal' }
  return null
}

/**
 * The next guest's check-in when this is an arrival-day clean, else null: a
 * turnover whose guest checks in on the clean's own day, with no window
 * (nobody is due out that day, so there is no checkout to fit it after). The
 * database stores it that way: jobs.checkin_time set, window_minutes null
 * (flag_manual_b2b_jobs). A same-day turnover always carries a window, so a
 * clean is never both.
 *
 * `dayOf` reads an instant's day on the property's clock (lib/timezone dayKey
 * and clockOf): 8 PM in Hawaii is already tomorrow in New York. Passed in so
 * this file keeps no imports.
 */
export function arrivalDayCheckin(job: KindJob, dayOf: (at: string) => string): string | null {
  if (!job.is_turnover || job.window_minutes != null || !job.checkin_time || !job.scheduled_start) return null
  const day = dayOf(job.checkin_time)
  return !!day && day === dayOf(job.scheduled_start) ? job.checkin_time : null
}

/** "🔑 Guest arrives · 4:00 PM": the arrival-day pill, in the crew's words. */
export function arrivalText(label: string, time: string): string {
  return time ? `🔑 ${label} · ${time}` : `🔑 ${label}`
}
