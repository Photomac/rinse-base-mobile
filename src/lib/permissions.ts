// src/lib/permissions.ts
// Centralized permission flow so we don't fire request*PermissionsAsync on
// every screen mount / app launch. Each helper:
//   1. Reads the current OS permission state (no prompt).
//   2. If undetermined, requests once.
//   3. If denied/blocked, surfaces a Settings deep-link Alert instead of
//      re-firing the request (which on iOS silently no-ops anyway).
//   4. Persists an "asked once" flag so multi-screen flows don't show the
//      request prompt again on the same install.

import { Alert, Linking, Platform } from 'react-native'
import * as Location from 'expo-location'
import * as Notifications from 'expo-notifications'
import * as ImagePicker from 'expo-image-picker'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { tStatic } from './i18n'
import { alwaysDisclosureDue, preciseFrom } from './locationSettingRules'
import type { LocationAccess } from './clockInNeedsLocation'

const FG_LOCATION_ASKED = 'perm:location:fg:asked'
const BG_LOCATION_ASKED = 'perm:location:bg:asked'
const NOTIFICATIONS_ASKED = 'perm:notifications:asked'
const CAMERA_ASKED = 'perm:camera:asked'
const MEDIA_ASKED = 'perm:media:asked'
const BG_DISCLOSURE_DECLINED_AT = 'perm:location:bg:declined_at'
// Set by lib/clientVersion whenever it reads location allowed: covers installs
// whose first ask came before FG_LOCATION_ASKED existed.
const FG_LOCATION_SEEN_ALLOWED = 'perm:location:fg:seen_allowed'

type Status = 'granted' | 'denied' | 'undetermined'

/**
 * Has this install asked for location before, or seen it allowed? An iPhone
 * that reads "never asked" after that is on Allow Once
 * (lib/locationSettingRules allowOnceFrom). `allowedNow` records it as seen.
 * Never prompts, never throws.
 */
export async function locationAskedBefore(allowedNow: boolean): Promise<boolean> {
  try {
    if (allowedNow) {
      await AsyncStorage.setItem(FG_LOCATION_SEEN_ALLOWED, '1')
      return true
    }
    const [asked, seen] = await Promise.all([AsyncStorage.getItem(FG_LOCATION_ASKED), AsyncStorage.getItem(FG_LOCATION_SEEN_ALLOWED)])
    return !!asked || !!seen
  } catch {
    return false
  }
}

export async function openAppSettings() {
  if (Platform.OS === 'ios') await Linking.openURL('app-settings:')
  else await Linking.openSettings()
}

function showSettingsAlert(title: string, body: string) {
  Alert.alert(title, body, [
    { text: tStatic('cancel'), style: 'cancel' },
    { text: tStatic('open_settings'), onPress: openAppSettings },
  ])
}

// ── Foreground location ───────────────────────────────────────────
export async function ensureForegroundLocation(opts?: { silent?: boolean }): Promise<Status> {
  const current = await Location.getForegroundPermissionsAsync()
  if (current.status === 'granted') return 'granted'

  // If iOS reports we can ask again, do so. Same for Android.
  if (current.canAskAgain) {
    const requested = await Location.requestForegroundPermissionsAsync()
    await AsyncStorage.setItem(FG_LOCATION_ASKED, '1')
    return requested.status as Status
  }

  // Permission was denied and OS won't show the prompt again — only Settings can fix it.
  if (!opts?.silent) {
    showSettingsAlert(
      tStatic('perm_location_off_title'),
      tStatic('perm_location_off_msg'),
    )
  }
  return 'denied'
}

// ── Background location ───────────────────────────────────────────
// Only call this AFTER foreground is granted. Background requires the user
// to choose "Always" on iOS or "Allow all the time" on Android, which is a
// stronger ask — gate it behind a button or onboarding step, not a startup
// barrage.
export async function ensureBackgroundLocation(opts?: { silent?: boolean }): Promise<Status> {
  const fg = await Location.getForegroundPermissionsAsync()
  if (fg.status !== 'granted') return 'denied'

  const current = await Location.getBackgroundPermissionsAsync()
  if (current.status === 'granted') return 'granted'

  if (current.canAskAgain) {
    // Our own words first (Google Play's prominent disclosure: what is
    // collected, why, and that it runs with the app closed), then the phone's
    // prompt only on "Continue".
    if (!(await alwaysDisclosureAccepted())) return current.status as Status
    const requested = await Location.requestBackgroundPermissionsAsync()
    await AsyncStorage.setItem(BG_LOCATION_ASKED, '1')
    return requested.status as Status
  }

  if (!opts?.silent) {
    showSettingsAlert(
      tStatic('perm_bg_location_title'),
      Platform.OS === 'ios'
        ? tStatic('perm_bg_location_ios')
        : tStatic('perm_bg_location_android'),
    )
  }
  return 'denied'
}

// ── "Always": explained before the phone asks ─────────────────────
// Location "Always" is a strong nudge, never a requirement: neither store lets
// an app make it a condition of use. Before the phone's own prompt, the app
// says in its own words what it collects, why, and that it runs with the app
// closed (Google Play's prominent disclosure, shown right before the runtime
// request and answered with a tap). "Not now" skips the phone's prompt and
// isn't asked again for a day (lib/locationSettingRules alwaysDisclosureDue).
let disclosureShownAt = 0
/** When the "Always" explanation last showed: locationTracker's own nudges
 *  stay quiet right after it, so nobody gets two windows in a row. */
export const alwaysDisclosureShownAt = () => disclosureShownAt

async function alwaysDisclosureAccepted(): Promise<boolean> {
  try {
    const [askedBefore, declined] = await Promise.all([
      AsyncStorage.getItem(BG_LOCATION_ASKED),
      AsyncStorage.getItem(BG_DISCLOSURE_DECLINED_AT),
    ])
    if (!alwaysDisclosureDue({ os: Platform.OS, askedBefore: !!askedBefore, declinedAt: Number(declined) || null, now: Date.now() })) return false
    disclosureShownAt = Date.now()
    const ok = await new Promise<boolean>(resolve => {
      Alert.alert(
        tStatic('always_disclosure_title'),
        Platform.OS === 'ios' ? tStatic('always_disclosure_body_ios') : tStatic('always_disclosure_body_android'),
        [
          { text: tStatic('always_disclosure_not_now'), style: 'cancel', onPress: () => resolve(false) },
          { text: tStatic('always_disclosure_continue'), onPress: () => resolve(true) },
        ],
        // Android: a tap outside doesn't count as an answer.
        { cancelable: false },
      )
    })
    if (!ok) await AsyncStorage.setItem(BG_DISCLOSURE_DECLINED_AT, String(Date.now()))
    return ok
  } catch {
    return false
  }
}

// ── Location required to clock in (lib/needsLocation) ─────────────
/**
 * What the phone says about location for this app, for
 * lib/clockInNeedsLocation. Never prompts. Null when it can't tell.
 * Precise: Android says fine or approximate; iOS doesn't through
 * expo-location 19 (only the scope), so an iPhone's is null and never a block.
 */
export async function readLocationAccess(): Promise<LocationAccess | null> {
  try {
    const [servicesOn, fg] = await Promise.all([
      Location.hasServicesEnabledAsync().then(v => v, () => null),
      Location.getForegroundPermissionsAsync(),
    ])
    const status = fg?.status
    if (status !== 'granted' && status !== 'denied' && status !== 'undetermined') return null
    return {
      status,
      // iOS never shows its prompt again once answered. Android may ask once
      // more after a first "Don't allow", and can turn approximate into precise.
      canAskAgain: status === 'granted' ? Platform.OS === 'android' && fg.canAskAgain !== false : fg.canAskAgain !== false,
      precise: preciseFrom(Platform.OS, fg as any),
      servicesOn: typeof servicesOn === 'boolean' ? servicesOn : null,
    }
  } catch {
    return null
  }
}

/** The phone's own prompt for location while using the app (the block's Allow button). Never throws. */
export async function askForegroundLocation(): Promise<void> {
  try {
    await Location.requestForegroundPermissionsAsync()
    await AsyncStorage.setItem(FG_LOCATION_ASKED, '1')
  } catch { /* the block re-checks either way */ }
}

/** The phone's own location switch: Android's system window, iOS's Settings. Never throws. */
export async function turnOnLocationServices(): Promise<void> {
  try {
    if (Platform.OS === 'android') await Location.enableNetworkProviderAsync()
    else await openAppSettings()
  } catch { /* turned down: the block stays, with Open Settings */ }
}

// ── Notifications (push) ──────────────────────────────────────────
export async function ensureNotifications(opts?: { silent?: boolean }): Promise<Status> {
  const current = await Notifications.getPermissionsAsync()
  if (current.status === 'granted') return 'granted'

  if (current.canAskAgain) {
    const requested = await Notifications.requestPermissionsAsync()
    await AsyncStorage.setItem(NOTIFICATIONS_ASKED, '1')
    return requested.status as Status
  }

  if (!opts?.silent) {
    showSettingsAlert(
      tStatic('perm_notifications_title'),
      tStatic('perm_notifications_msg'),
    )
  }
  return 'denied'
}

// ── Camera ────────────────────────────────────────────────────────
// Call this BEFORE ImagePicker.launchCameraAsync — the picker throws
// "Missing camera or camera roll permission" if launched without it, which
// otherwise surfaces as an uncaught crash.
export async function ensureCamera(opts?: { silent?: boolean }): Promise<Status> {
  const current = await ImagePicker.getCameraPermissionsAsync()
  if (current.status === 'granted') return 'granted'

  if (current.canAskAgain) {
    const requested = await ImagePicker.requestCameraPermissionsAsync()
    await AsyncStorage.setItem(CAMERA_ASKED, '1')
    return requested.status as Status
  }

  if (!opts?.silent) {
    showSettingsAlert(tStatic('perm_camera_title'), tStatic('perm_camera_msg'))
  }
  return 'denied'
}

// ── Camera capture (camera + iOS photo roll) ──────────────────────
// Call this BEFORE ImagePicker.launchCameraAsync instead of bare
// ensureCamera(). On iOS the picker needs BOTH the camera permission and
// photo-library access — its error is literally "Missing camera or camera
// roll permission" — so a user who granted Camera but denied Photos still
// crashed through the ensureCamera-only gate (Sentry RINSEBASE-MOBILE-1
// regression, 2026-08-18: MLC owner on release 1.1.4 (22)). Android's
// camera capture doesn't touch the media library, so it isn't prompted.
export async function ensureCameraCapture(opts?: { silent?: boolean }): Promise<Status> {
  const cam = await ensureCamera(opts)
  if (cam !== 'granted') return cam
  if (Platform.OS !== 'ios') return 'granted'
  return ensureMediaLibrary(opts)
}

// ── Media library (photo roll) ────────────────────────────────────
// Call this BEFORE ImagePicker.launchImageLibraryAsync.
export async function ensureMediaLibrary(opts?: { silent?: boolean }): Promise<Status> {
  const current = await ImagePicker.getMediaLibraryPermissionsAsync()
  if (current.status === 'granted') return 'granted'

  if (current.canAskAgain) {
    const requested = await ImagePicker.requestMediaLibraryPermissionsAsync()
    await AsyncStorage.setItem(MEDIA_ASKED, '1')
    return requested.status as Status
  }

  if (!opts?.silent) {
    showSettingsAlert(tStatic('perm_media_title'), tStatic('perm_media_msg'))
  }
  return 'denied'
}

// ── Read-only helpers (no prompt, no Settings alert) ──────────────
export async function getForegroundLocationStatus(): Promise<Status> {
  const r = await Location.getForegroundPermissionsAsync()
  return r.status as Status
}

export async function getBackgroundLocationStatus(): Promise<Status> {
  const r = await Location.getBackgroundPermissionsAsync()
  return r.status as Status
}
