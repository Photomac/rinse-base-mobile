// A crew member's note for the office (CKS Perfections, Catherine 2026-12-17).
//
// "Notes for the office" used to be appended to the clean's Job notes
// (jobs.internal_notes) by Complete. The rest of the crew read Job notes, the
// office got no flag, and nothing showed before Complete. Now, on every job but
// a task, each note is its own row in crew_office_notes (rinsebase-app
// migration 20261218031638), sent when the crew member taps "Send to office":
//   • only the office (owners, admins, managers, dispatchers) and the one who
//     wrote it read it; the database holds that line;
//   • the office is told (text/push, if they turned it on) and it waits on
//     their dashboard until someone taps "Got it", which this phone shows as
//     "Seen by the office";
//   • nobody edits or deletes one; a correction is another note.
// What's still in the box on Complete is sent the same way.
//
// Tasks keep the old append: a task's done-note is its write-up, which the
// office's incident and return-visit flows read from internal_notes (repair
// visits: notify-repair-return-visit, the incident's Repairs card).
// scripts/test-crew-office-notes.mjs.

/** The longest note the table takes (crew_office_notes_note_length). */
export const OFFICE_NOTE_MAX = 2000

/** Does this job send the box to the office (a note row), or append it to Job notes on Complete (a task)? */
export function sendsToOffice(job: { job_type?: string | null } | null | undefined): boolean {
  return !!job && (job.job_type ?? 'clean') !== 'task'
}

/**
 * A client portal or property owner link. The web's daily checks fail on a
 * copy of one in any text column a signed-in user can read (a copy of a link is
 * the link), so a note holding one isn't sent: those links stay on the client's
 * page. The same pattern the web's Office only note refuses.
 */
export const PORTAL_LINK = /\/(my-cleanings|my-properties|my-property|enroll-autopay)\/[A-Za-z0-9_-]{8,}/i

export function hasPortalLink(typed: string | null | undefined): boolean {
  return PORTAL_LINK.test(typed ?? '')
}

/** What would be sent for what was typed: trimmed, or null (nothing to send). */
export function officeNoteText(typed: string | null | undefined): string | null {
  const t = (typed ?? '').trim()
  return t ? t.slice(0, OFFICE_NOTE_MAX) : null
}

/**
 * The row the phone sends. Only these five columns: the table takes nothing
 * else from the crew (created_at is the server's, seen_* the office's). The id
 * is made here, so a replay from the offline queue (ON CONFLICT DO NOTHING)
 * stores the note once.
 */
export function officeNoteRow(
  job: { id: string; tenant_id: string },
  authorId: string,
  note: string,
  id: string,
): { id: string; tenant_id: string; job_id: string; author_id: string; note: string } {
  return { id, tenant_id: job.tenant_id, job_id: job.id, author_id: authorId, note }
}

export type SentOfficeNote = { id: string; note: string; created_at: string | null; seen_at: string | null }

/** Newest first; a note still on this phone (no created_at yet) on top. */
export function sortSent(rows: SentOfficeNote[]): SentOfficeNote[] {
  return [...rows].sort((a, b) => {
    if (!a.created_at || !b.created_at) return a.created_at ? 1 : b.created_at ? -1 : 0
    return a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0
  })
}
