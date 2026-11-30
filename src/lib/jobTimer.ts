// The running clock on a job for day-shift (daily time tracking) companies:
// how long the crew has been there so far, counted from the Start tap that
// jobs.started_at keeps (rinsebase-app 20261012143932). One clock per job, so a
// team on the same clean sees the same time.
//
// Per-job time tracking has its own timer on the job screen (each person's
// clocked minutes, pauses left out). This is only for daily mode, whose cleans
// have no per-person punches, so a crew asked for something to pace by (CKS,
// 2026-10-18).
//
// A paused clean ("Can't finish today", jobs.unfinished_at) has no clock: on
// 11/29 TRANQUIL #172 (CKS) was paused at 1:42 PM and its time kept counting.
// The screens show "⏸ Paused" in its place.
//
// Once someone taps Continue, the clock leaves out the time it sat paused
// (paused_seconds, readPausedSeconds below): TRANQUIL was picked back up the
// next day at 2:00 PM and reads 1h 3m then, not 25 hours (past the cap, which
// showed no clock at all). The crew can't read the pause marks themselves;
// unfinished_clean_paused_seconds() (web repo 20261130170000) hands back the
// seconds for the cleans they're on.

/** The longest believable stretch, as the server uses it for a start
 *  (trg_stamp_job_started_at) and a forgotten shift: past it, a job left in
 *  progress from an earlier day shows no clock rather than "27h 4m". */
export const JOB_CLOCK_MAX_MS = 16 * 3600 * 1000

type ClockJob = {
  status?: string | null
  started_at?: string | null
  unfinished_at?: string | null
  /** Seconds it sat paused before being picked back up (readPausedSeconds). */
  paused_seconds?: number | null
} | null | undefined

/** Whether a clock runs on this job at all: in progress, started, not paused. */
export function jobClockRuns(job: ClockJob): boolean {
  return !!job && job.status === 'in_progress' && !!job.started_at && !job.unfinished_at
}

/** Milliseconds on the job since it started, less the time it sat paused
 *  before being picked back up, or null when no clock runs: not in progress,
 *  no start, paused, a start that can't be read, or past the cap. A start
 *  ahead of this phone's clock reads 0. */
export function jobClockMs(job: ClockJob, now: number): number | null {
  if (!job || !jobClockRuns(job)) return null
  const startedAt = job.started_at as string
  const start = Date.parse(startedAt)
  if (!Number.isFinite(start)) return null
  const paused = Number(job.paused_seconds)
  const ms = now - start - (Number.isFinite(paused) && paused > 0 ? paused * 1000 : 0)
  if (ms > JOB_CLOCK_MAX_MS) return null
  return Math.max(0, ms)
}

/** At most this many cleans per ask (the server refuses more). */
export const PAUSED_SECONDS_MAX_IDS = 200

/**
 * How long each clean sat paused before someone picked it back up, in
 * seconds, for the cleans this person is on (or all, for the office):
 * unfinished_clean_paused_seconds(). Cleans with none are left out. Any error
 * (no signal, or a server without the function yet) reads as no pauses, so
 * the clock is as it was.
 */
export async function readPausedSeconds(db: any, jobIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const ids = [...new Set(jobIds.filter(Boolean))].slice(0, PAUSED_SECONDS_MAX_IDS)
  if (!ids.length) return out
  try {
    const { data, error } = await db.rpc('unfinished_clean_paused_seconds', { p_job_ids: ids })
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return out
    for (const [id, v] of Object.entries(data as Record<string, unknown>)) {
      const n = Number(v)
      if (Number.isFinite(n) && n > 0) out.set(id, n)
    }
  } catch {
    // no pauses known: the clock counts from the start, as before
  }
  return out
}

/** "1h 12m", "12m", "0m": whole minutes elapsed, never "1h 60m". */
export function fmtJobClock(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60000)
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}
