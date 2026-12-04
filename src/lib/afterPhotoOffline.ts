// src/lib/afterPhotoOffline.ts
// Complete with no answer from the completion gate: does the clean have its
// after photo?
//
// Why (2026-12-04, System Health; mostly iClean, Ireland): a Complete tapped
// with no signal and no after photo at all was queued (JobDetailScreen checks
// the after photo only through the gate, job_completion_blockers, which it
// can't ask then), refused by the server's gate when it landed, five times in
// about a minute, and parked. 41 in 30 days; two cleans stayed in progress
// with no photos because nobody did them again. Videos and Check first already
// had a check for when the gate can't be asked; the after photo had none.
//
// The gate's rule (no_after_photo): where the company requires it
// (tenants.require_after_photo, on by default), a clean needs a job_photos row
// of type after or general that isn't a Check first photo, its file in storage
// (or jobs.after_photo_url / guest_ready_photo_url); never a laundry run.
// With no answer from the gate the phone goes by what it knows:
//   - the company's switch, from its saved copy (jobReads afterPhotoTenantRead);
//   - this clean's photos still on the phone (photoQueue photosOnPhone): the
//     outbox sends the Complete after them;
//   - the saved copy of the clean's photos (jobReads itemPhotosRead, with
//     their types);
//   - photos of the clean that went up from this phone since (photoQueue
//     photosLandedHere), which that copy can't show.
// It stops the Complete only when it knows: the switch is on, the saved copy
// says what kind each photo is, and nothing anywhere is an after photo. What
// it can't tell (nothing saved, a copy saved by an older app without the
// types, a queue it can't read) lets the Complete go, as before; if the gate
// then refuses it, the outbox says so at once (lib/outbox).
// What it can't know: a teammate's after photo that went up after the copy was
// saved. Then the crew is asked for an after photo they don't strictly need:
// one more photo, instead of a Complete the server refuses.
import { isAfterPhoto } from './photoBlockers'

type PhotoKind = { photo_type?: string | null; check_first_line_id?: string | null }

export interface AfterPhotoFacts {
  /** tenants.require_after_photo; null = not known. */
  required: boolean | null
  /** The clean as the screen has it (job_type, after_photo_url, guest_ready_photo_url). */
  job: any
  /** This clean's photos still on the phone, the ones a queued Complete waits for. */
  onPhone: PhotoKind[]
  /** This clean's photos that went up from this phone. */
  landedHere: PhotoKind[]
  /** The saved copy of the clean's photo rows; null = not known. */
  savedRows: any[] | null
}

/** tenants.require_after_photo out of a read's answer (one row): null when not known. */
export function afterPhotoRequired(row: any): boolean | null {
  const v = row?.require_after_photo
  return typeof v === 'boolean' ? v : null
}

/** True only when the gate would surely refuse the Complete for its after photo. */
export function afterPhotoMissing(f: AfterPhotoFacts): boolean {
  if (f.required !== true) return false
  if (f.job?.job_type === 'laundry_run') return false
  if (f.job?.after_photo_url || f.job?.guest_ready_photo_url) return false
  if (f.onPhone.some(isAfterPhoto) || f.landedHere.some(isAfterPhoto)) return false
  if (!Array.isArray(f.savedRows)) return false
  // Saved by an app that didn't read their types: can't tell.
  if (f.savedRows.some(r => !r || typeof r !== 'object' || !('photo_type' in r))) return false
  return !f.savedRows.some(isAfterPhoto)
}

/** Where each fact comes from (JobDetailScreen; the harness fakes them). */
export interface AfterPhotoIO {
  /** The company's settings row with require_after_photo, or null. */
  setting: () => Promise<any>
  /** The clean's photo rows (saved copy, or live when the link answers), or null. */
  savedRows: () => Promise<any[] | null>
  onPhone: () => Promise<PhotoKind[]>
  landedHere: () => Promise<PhotoKind[]>
}

/** afterPhotoMissing over what the IO answers. A fact that fails to read is
 *  not known, and lets the Complete go. */
export async function afterPhotoMissingNow(job: any, io: AfterPhotoIO): Promise<boolean> {
  const [row, savedRows, onPhone, landedHere] = await Promise.all([
    io.setting().catch(() => null),
    io.savedRows().catch(() => null),
    io.onPhone().catch(() => null),
    io.landedHere().catch(() => null),
  ])
  if (!onPhone || !landedHere) return false
  return afterPhotoMissing({ required: afterPhotoRequired(row), job, onPhone, landedHere, savedRows })
}

/** What the crew is told when a queued Complete was parked because the gate
 *  refused it for photos none of which are on the phone (lib/outbox
 *  onCompleteRefusedForPhotos; App.tsx opens the clean). */
export function refusedForPhotosMessage(
  e: { codes: string[]; refusedPhotos: number; photoError: string | null },
  t: (key: 'complete_refused_after_photo_msg' | 'complete_refused_photos_msg' | 'complete_refused_photos_failing') => string,
  ti: (text: string, vars: Record<string, string>) => string,
): string {
  const main = e.codes.includes('no_after_photo') ? t('complete_refused_after_photo_msg') : t('complete_refused_photos_msg')
  return e.refusedPhotos > 0 ? `${main}\n\n${ti(t('complete_refused_photos_failing'), { error: e.photoError || '?' })}` : main
}
