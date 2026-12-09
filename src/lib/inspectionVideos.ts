// Videos on an inspection (CKS Perfections, 2026-12-09).
//
// CKS wants what the inspector films to reach the property owner (the cleaning
// company's client) with the clean, while the inspection's still photos stay
// with the office. Todd chose a company switch for it:
// tenants.inspection_videos_to_owner (rinse-base-app; off by default). With it
// on, and the company's walkthrough videos on (video_walkthroughs_enabled), an
// inspector gets the 🎥 recorder on an inspection. Off, nothing changes: the
// recorder stays on cleans only.
//
// Two kinds, stored with the video types job_videos already allows (its check
// takes only 'before' | 'after' | 'line'):
//   'after'  = Walk-through, what the inspector saw. The recorder opens on it:
//              an inspection has no arrival, so no clock guess.
//   'before' = Problem found.
// On an inspection a 'before' video is never a clean's Arrival: the rating at
// arrival, the late-arrival note, the arrival question at Start and the videos
// a clean owes (job_videos_owed is cleans only on the server too) all stay
// gated to cleans (scripts/test-inspection-videos.mjs checks each).
//
// Once the inspection is filed (or held) the recorder goes, for anyone but the
// office: a filed inspection is the office's (its findings, lines and photos),
// and the web shows a filed inspection's videos to the owner straight away,
// so a clip taken after filing would reach the owner with no one reviewing it.
//
// Pure: no React Native, no Supabase (scripts/test-inspection-videos.mjs runs it).
import { isOfficeRole } from './jobScope'
import type { WalkthroughType } from './videoQueue'

/** The switch's answer: on only when the read worked and says so. A database
 *  without the column (the app ahead of the migration), no answer with
 *  nothing saved, or a failed read is off. */
export function inspectionVideosOn(res: { data?: any; error?: any } | null | undefined): boolean {
  return !!res && !res.error && res.data?.inspection_videos_to_owner === true
}

/** The inspection is done for the inspector, so nothing more is recorded on
 *  it, as on a finished clean (finishedClean's finishedCleanReadOnly): filed
 *  (job_inspections.completed_at) or held (held_at, its clean not completed
 *  yet). Both complete the visit on the server (trg_complete_inspection_job;
 *  a hold's fn_held_inspection_follows_clean, rinse-base-app
 *  20261111113625), and the app marks it completed on screen when the form
 *  files or holds it, so the visit's status says so with no read of its own.
 *  Never for the office, who still change a filed inspection. */
export function inspectionFiledReadOnly(
  role: string | null | undefined,
  job: { status?: string | null; job_type?: string | null } | null | undefined,
): boolean {
  if (!job || isOfficeRole(role)) return false
  return job.job_type === 'inspection' && job.status === 'completed'
}

/** Where the recorder opens on an inspection: Walk-through. */
export const INSPECTION_DEFAULT_TYPE: WalkthroughType = 'after'

/** The recorder's two choices, in order: Arrival, Finished on a clean;
 *  Walk-through, Problem found on an inspection. */
export function walkthroughTypes(inspection: boolean): WalkthroughType[] {
  return inspection ? ['after', 'before'] : ['before', 'after']
}

/** A walkthrough video's name (an i18n key): on an inspection by what the
 *  inspector filmed, never Arrival / Finished. Anything but 'before' is named
 *  as 'after', as the recorder always did. */
export function walkthroughTypeKey(type: string, inspection: boolean):
  'walkthrough_type_before' | 'walkthrough_type_after' | 'insp_video_problem' | 'insp_video_walk' {
  if (inspection) return type === 'before' ? 'insp_video_problem' : 'insp_video_walk'
  return type === 'before' ? 'walkthrough_type_before' : 'walkthrough_type_after'
}
