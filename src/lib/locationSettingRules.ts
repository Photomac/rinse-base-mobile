// src/lib/locationSettingRules.ts
// What this phone's location setting is, in the words the office's Team page
// uses (rinsebase-app 20261023210300_client_versions_location_setting): whose
// map dot and arrive/leave record can be relied on. CKS (2026-10-23): "there's
// no way for me to tell today whose location isn't coming through." A missing
// dot doesn't say (an iPhone sitting still sends nothing until it moves); the
// setting does. lib/clientVersion reports it. Pure, tested under Node.

import type { TranslationKey } from './i18n'
import type { NeedsLocationFix, NeedsLocationWhy } from './clockInNeedsLocation'

export type LocationSetting = 'always' | 'while_using' | 'off' | 'not_asked'

/** servicesOn: location services for the whole phone; fg / bg: the app's
 *  foreground ("while using") and background ("always") permission status. */
export function locationSettingFrom(p: { servicesOn: boolean; fg: string | null | undefined; bg: string | null | undefined }): LocationSetting {
  if (!p.servicesOn) return 'off'
  if (p.fg === 'granted') return p.bg === 'granted' ? 'always' : 'while_using'
  if (p.fg === 'denied') return 'off'
  return 'not_asked'
}

/** Precise location (iOS "Precise Location", Android fine vs approximate):
 *  without it a phone knows only roughly where it is and fences don't work.
 *  null = the OS didn't say. */
export function preciseFrom(os: string, fg: { ios?: { accuracy?: string } | null; android?: { accuracy?: string } | null } | null | undefined): boolean | null {
  const a = os === 'ios' ? fg?.ios?.accuracy : fg?.android?.accuracy
  if (a === 'full' || a === 'fine') return true
  if (a === 'reduced' || a === 'coarse') return false
  return null
}

/** Report again only when it changed, or at most twice a day otherwise. */
export const LOCATION_REPORT_EVERY_MS = 12 * 60 * 60 * 1000
export function shouldReportLocation(last: { key: string; at: number } | null, key: string, nowMs: number): boolean {
  return !last || last.key !== key || nowMs - last.at >= LOCATION_REPORT_EVERY_MS
}

/** Don't ask for "Always" again for this long after "Not now". */
export const ALWAYS_DISCLOSURE_QUIET_MS = 24 * 60 * 60 * 1000
/**
 * Should the app explain "Always" (and then let the phone ask) now?
 * iOS shows its "Change to Always Allow" prompt once per install: after a
 * first ask, asking again shows nothing, so there's nothing to explain (the
 * Settings nudge covers it). Otherwise yes, unless "Not now" was tapped in
 * the last day.
 */
export function alwaysDisclosureDue(p: { os: string; askedBefore: boolean; declinedAt: number | null; now: number }): boolean {
  if (p.os === 'ios' && p.askedBefore) return false
  return !(p.declinedAt != null && p.declinedAt > 0 && p.now - p.declinedAt < ALWAYS_DISCLOSURE_QUIET_MS)
}

/**
 * The location block's steps and main button (components/LocationRequiredScreen)
 * for what is off and this phone. ask = the phone's own prompt; turn_on =
 * Android's "turn on location" window; settings = the Settings app (iOS can't
 * open Location Services itself, so its steps say where to go).
 */
export function blockPlan(b: { why: NeedsLocationWhy; fix: NeedsLocationFix }, os: string): { steps: TranslationKey; primary: 'ask' | 'turn_on' | 'settings' } {
  const ios = os === 'ios'
  if (b.why === 'services_off') {
    return ios ? { steps: 'needs_location_services_ios', primary: 'settings' } : { steps: 'needs_location_services_android', primary: 'turn_on' }
  }
  if (b.fix === 'ask') return { steps: b.why === 'not_precise' ? 'needs_location_precise_ask' : 'needs_location_ask', primary: 'ask' }
  if (b.why === 'not_precise' && !ios) return { steps: 'needs_location_precise_settings_android', primary: 'settings' }
  return { steps: ios ? 'needs_location_settings_ios' : 'needs_location_settings_android', primary: 'settings' }
}
