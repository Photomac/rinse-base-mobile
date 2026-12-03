// The departure check (rinse-base-app job rule "Before each checkout clean",
// before_turnover_clean; Stellar Flips, 2026-12-03): a Task the office's job
// rule books at each guest checkout, ahead of the cleaners. The person sent is
// the first eyes on site: they reset the space, report lost items and damage,
// and count supplies. So on the phone it gets what a clean has for that:
// Lost & found / damage (IncidentReportCard) and Supplies. It is NOT an
// inspection: guest ready never waits on it.
//
// The engine keys each one <rule>:<stay>:departure (apply-job-rules
// occurrences.ts DEPARTURE_KEY_SUFFIX). Only the server can write jobs.rule_key
// (trg_guard_job_rule_link_server_only), so a crew member can't turn another
// Task into one. A withdrawn one (":departure:withdrawn") is cancelled anyway.
//
// No imports, so scripts/test-departure-check.mjs runs it as is.

/** Never change: apply-job-rules writes exactly this. */
export const DEPARTURE_KEY_SUFFIX = ':departure'

/** A job rule's departure check: a Task whose rule_key ends in :departure. */
export function isDepartureCheck(jobType: string | null | undefined, ruleKey: string | null | undefined): boolean {
  return jobType === 'task' && typeof ruleKey === 'string' && ruleKey.endsWith(DEPARTURE_KEY_SUFFIX)
}
