// src/lib/locationSettingRules.ts
// What this phone's location setting is, in the words the office's Team page
// uses (rinsebase-app 20261023210300_client_versions_location_setting): whose
// map dot and arrive/leave record can be relied on. CKS (2026-10-23): "there's
// no way for me to tell today whose location isn't coming through." A missing
// dot doesn't say (an iPhone sitting still sends nothing until it moves); the
// setting does. lib/clientVersion reports it. Pure, tested under Node.

import type { TranslationKey } from './i18n'
import type { NeedsLocationFix, NeedsLocationWhy } from './clockInNeedsLocation'

export type LocationSetting = 'always' | 'while_using' | 'allow_once' | 'off' | 'not_asked'

/** servicesOn: location services for the whole phone; fg / bg: the app's
 *  foreground ("while using") and background ("always") permission status;
 *  allowOnce: this iPhone is on Allow Once (allowOnceFrom). */
export function locationSettingFrom(p: { servicesOn: boolean; fg: string | null | undefined; bg: string | null | undefined; allowOnce?: boolean }): LocationSetting {
  if (!p.servicesOn) return 'off'
  if (p.fg === 'granted') return p.bg === 'granted' ? 'always' : p.allowOnce ? 'allow_once' : 'while_using'
  if (p.fg === 'denied') return 'off'
  return p.allowOnce ? 'allow_once' : 'not_asked'
}

/** Allowed on the first look after a launch, or after this long away: iOS
 *  had time to end an Allow Once (it does soon after the app leaves the
 *  screen; one True Shine iPhone, 2026-12-09, was reset within 19 minutes),
 *  so the permission is kept: While using. */
export const ALLOW_ONCE_KEPT_AWAY_MS = 60 * 60 * 1000

/**
 * Is this iPhone on "Allow Once" (or "Ask Next Time Or When I Share" in
 * Settings)? Location is on for one visit, then iOS puts the app back to
 * "never asked", so the Team page read "Location not asked yet" for a crew
 * member whose every clock-in carried GPS (True Shine, 2026-12-09), and the
 * office couldn't see why they dropped off the map between visits.
 *
 * Nothing in iOS says so; the sign is "never asked" on an install that asked
 * before (or saw location allowed). It stays until something proves otherwise:
 *   - Always (Allow Once can't be Always) or Don't Allow (a choice): no;
 *   - allowed on the first look after a launch, or after ALLOW_ONCE_KEPT_AWAY_MS
 *     away (`firstLook`, `awayMs` null for a launch): kept, so While using;
 *   - allowed at any other look (right after the phone's own prompt, back
 *     from a short trip away): unchanged, because Allow Once is allowed then too.
 * Android's "Only this time" reads "denied" once it ends, so it counts as off,
 * never as this.
 */
export function allowOnceFrom(p: {
  os: string
  prev: boolean
  fg: string | null | undefined
  bg: string | null | undefined
  askedBefore: boolean
  firstLook: boolean
  awayMs: number | null
}): boolean {
  if (p.os !== 'ios') return false
  if (p.bg === 'granted' || p.fg === 'denied') return false
  if (p.fg === 'granted') {
    const kept = p.firstLook && (p.awayMs == null || p.awayMs >= ALLOW_ONCE_KEPT_AWAY_MS)
    return kept ? false : p.prev
  }
  return p.askedBefore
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
