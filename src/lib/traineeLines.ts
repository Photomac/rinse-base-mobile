// Checklist lines for trainees only (Ensura Clean, 2026-12-12): reminders the
// office puts on a property's checklist for the people still learning it,
// which drop off by themselves the day that person is moved from Trainee to
// Cleaner.
//
// A line is one when the office marks it (job_checklist_items.trainee_only,
// copied from address_checklist_templates.trainee_only; rinse-base-app). Who
// sees it is decided here, from the viewer's role on the signed-in profile
// when the checklist card loads, never stored per person:
//   • trainees (trial and partner cleaners have that role too) see it;
//   • the office (owner, admin, manager, dispatcher) sees it, marked;
//   • everyone else does not: cleaners, lead cleaners, inspectors and the rest.
//
// A trainee line is a reminder only. The database never lets one be required
// (no level 'required', no photo_required, no video_mode 'required'), so the
// server's job_completion_blockers never names one; and on the phone it never
// counts toward done: not in a done/total count, a progress bar, a room's
// green tick, "Left to do", or a check made at Complete. Ticking or answering
// one writes exactly what any line writes.
//
// A trainee line can also ask for a photo (Ensura Clean, 2026-12-13;
// job_checklist_items.photo_asked, rinse-base-app migration
// 20261214024426_trainee_line_photo_ask), so a lead or the office can look at
// the trainee's fridge or toilet during probation. Still a reminder: the ask
// never blocks Complete (the server's completion gate never reads it, and a
// trainee line is never photo_required), only the office turns it on, and the
// server drops the ask from any line not marked for trainees. A photo taken
// from any trainee line starts out hidden from the client, like an inspection
// finding; the crew member can still switch it on.
//
// Pure (no React, no Supabase, no imports) so scripts/test-trainee-lines.mjs
// runs it as is. The office roles are jobScope's OFFICE_ROLES; that test holds
// the two lists together.

/** The roles that see trainee lines: trainees, and the office. */
export const TRAINEE_LINE_VIEWERS = ['trainee', 'owner', 'admin', 'manager', 'dispatcher']

/** Does a viewer with this role see the lines marked for trainees only? */
export function traineeLinesVisible(role: string | null | undefined): boolean {
  return TRAINEE_LINE_VIEWERS.includes(String(role ?? ''))
}

/** Is this checklist line one for trainees only? Only an explicit true is:
 *  a row saved before the column existed, or read without it, is a normal line. */
export function isTraineeLine(item: any): boolean {
  return item?.trainee_only === true
}

/** The lines a viewer with this role sees: trainee lines dropped for anyone
 *  but trainees and the office. The order is kept. */
export function linesForViewer<T>(items: T[], role: string | null | undefined): T[] {
  return traineeLinesVisible(role) ? items : items.filter(i => !isTraineeLine(i))
}

/** Does a line count toward the clean being done? A trainee line never does. */
export function countsTowardDone(item: any): boolean {
  return !isTraineeLine(item)
}

/** The lines that count toward done (every done/total, progress and check). */
export function countedLines<T>(items: T[]): T[] {
  return items.filter(countsTowardDone)
}

/** Does this trainee line ask for a photo? Only a trainee line with an
 *  explicit photo_asked = true does (a row read before the column never asks). */
export function asksForPhoto(item: any): boolean {
  return isTraineeLine(item) && item?.photo_asked === true
}

/** Does a photo taken from this checklist line start out shown to the client?
 *  Not from an inspection walkthrough line (a finding for the office) and not
 *  from a trainee line (for a lead or the office to check); every other line's
 *  does, as before. No line: a job photo, shown. */
export function photoStartsVisibleToClient(item: any): boolean {
  return !item?.walkthrough && !isTraineeLine(item)
}
