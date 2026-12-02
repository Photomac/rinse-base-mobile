// "Location required to clock in" (tenants.clock_in_needs_location, off by
// default; True Shine 2026-12-02). Decides whether a crew member's Clock in,
// Resume or Start my day waits until location is on for the app. Pure, with
// the phone's (or browser's) answers passed in, so every case can be tested.
//
// This file is the same in rinsebase-app and rinsebase-mobile. The mobile test
// compares them when both repos are on the machine.
//
// What it blocks: location off for the app (never asked, or denied), Precise
// Location off (iOS) or approximate only (Android), and the phone's own
// location switch off. Each of those is a setting the crew member can change,
// and with any of them on the punch has no place on it.
//
// What it never blocks, because the time entry is somebody's pay:
//   - "While using" without "Always". Always is asked for, never required:
//     neither store lets an app make it a condition of use.
//   - A phone with location on that gets no GPS fix (indoors, a cold GPS).
//     That is the phone, not a setting; lib/clockInGate records it.
//   - A phone offline, or one whose answers didn't come: no signal must never
//     strand a punch, and a queued punch replays from wherever the phone is.
//   - Owners, admins and managers, and the office recording someone else's
//     hours: the phone in hand isn't the crew member's.
// Anything this can't read lets the punch through, as before the switch.

export interface LocationAccess {
  /** The app's location permission: granted (While using or Always), denied, or never asked. */
  status: 'granted' | 'denied' | 'undetermined'
  /** Asking again would show the phone's own prompt (never asked, Android's second ask, the browser's prompt). */
  canAskAgain: boolean
  /** false = approximate only (iOS Precise Location off, Android approximate). null = the phone didn't say. */
  precise: boolean | null
  /** The phone's own location switch, for every app. false = off. null = the phone didn't say. */
  servicesOn: boolean | null
}

export type NeedsLocationWhy = 'off' | 'not_precise' | 'services_off'
/** ask = the phone's (or browser's) own prompt can fix it; settings = only the Settings app can. */
export type NeedsLocationFix = 'ask' | 'settings'

export type NeedsLocationDecision =
  | { block: false; why: 'switch_off' | 'not_checked' | 'office_punch' | 'offline' | 'unknown' | 'ok' }
  | { block: true; why: NeedsLocationWhy; fix: NeedsLocationFix }

export interface NeedsLocationArgs {
  /** tenants.clock_in_needs_location, as the server just said it. */
  switchOn: boolean
  role: string | null | undefined
  /** Desk staff recording someone else's hours. */
  proxy?: boolean
  /** Did the server answer just now? false or null = offline, or can't tell. */
  online: boolean | null
  /** null = the phone's answer didn't come. */
  access: LocationAccess | null
}

// clockInGate's notCheckedRole, repeated so this file has no runtime import
// (the phone's TypeScript and Node's type stripping disagree on import
// suffixes; the tests check the two agree). Owners and managers can let
// themselves in; dispatchers clock in as crew at some companies, so they are
// checked.
const officeRole = (role: string | null | undefined) => role === 'owner' || role === 'admin' || role === 'manager'

export function needsLocationDecision(a: NeedsLocationArgs): NeedsLocationDecision {
  if (!a.switchOn) return { block: false, why: 'switch_off' }
  if (officeRole(a.role)) return { block: false, why: 'not_checked' }
  if (a.proxy) return { block: false, why: 'office_punch' }
  if (a.online !== true) return { block: false, why: 'offline' }
  const x = a.access
  if (!x || (x.status !== 'granted' && x.status !== 'denied' && x.status !== 'undetermined')) return { block: false, why: 'unknown' }
  // The phone's own switch first: with it off, the app's permission can't help.
  if (x.servicesOn === false) return { block: true, why: 'services_off', fix: 'settings' }
  if (x.status !== 'granted') return { block: true, why: 'off', fix: x.canAskAgain ? 'ask' : 'settings' }
  if (x.precise === false) return { block: true, why: 'not_precise', fix: x.canAskAgain ? 'ask' : 'settings' }
  return { block: false, why: 'ok' }
}

/**
 * Does the punch need the phone's answer at all? False when the switch is off,
 * for the office, for a punch recorded for someone else, and offline: then
 * nothing asks the phone (or the browser) anything.
 */
export const needsLocationChecks = (a: Omit<NeedsLocationArgs, 'access'>): boolean =>
  needsLocationDecision({ ...a, access: null }).why === 'unknown'

/** Does this answer let the punch go ahead? For the re-check after the crew
 *  member comes back from Settings or answers the prompt. */
export const locationAccessOk = (x: LocationAccess | null): boolean =>
  !!x && x.servicesOn !== false && x.status === 'granted' && x.precise !== false
