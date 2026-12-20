import React, { useState } from 'react'
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, Alert, TextInput, Linking } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { supabase } from '../lib/supabase'
import * as ImagePicker from 'expo-image-picker'
import { ensureCameraCapture, ensureMediaLibrary } from '../lib/permissions'
import { Image } from 'react-native'
import { useLang } from '../contexts/LangContext'
import { localeFor, ti } from '../lib/i18n'
import { planEmailSave, sameEmail, startEmailChange, confirmEmailChange, type EmailChangeIO, type EmailChangeFailure } from '../lib/loginEmail'
import { pendingOpCount, rejectedOps, clearRejected, flushOutbox } from '../lib/outbox'
import { SLATE_DARK, GOLD } from '../lib/theme'
import { CrewWeekCard } from '../components/CrewWeekCard'
import { currencySymbol } from '../lib/money'
import { crewTrainingUrl } from '../lib/trainingVideos'
import { signOutThisPhone, signOutConfirm, loadSignOutFacts, type SignOutFacts } from '../lib/signOutWarning'
import { openPunchesRead } from '../lib/locationTracker'
import { readSoon, readCacheEntry } from '../lib/dataCache'
import { dashTodayRead } from '../lib/jobReads'
import { overlayPending } from '../lib/outbox'
import { todayKey } from '../lib/timezone'
// JS API only — expo-updates is already in the native binary (it is what
// delivers OTAs), so reading these adds no native dependency and this screen
// stays OTA-shippable.
import * as Updates from 'expo-updates'
// Native store version + build number. A native dep — added at the same rebuild
// that switched runtimeVersion to the fingerprint policy, so it costs nothing
// extra; it is what lets this line keep saying "v1.1.4 (24)" now that
// Updates.runtimeVersion is a hash rather than the version.
import * as Application from 'expo-application'

// How long the Sign out confirm waits for a live "are they clocked in?"
// before using the saved copy, and the most it waits at all (nothing saved,
// no answer: it says nothing about the clock). A tap that sits silent feels
// broken.
const SIGN_OUT_FACTS_WAIT_MS = 1500
const SIGN_OUT_FACTS_DEADLINE_MS = 2500

const ROLE_KEYS: Record<string, string> = {
  owner: 'role_owner', manager: 'role_manager', dispatcher: 'role_dispatcher',
  lead_cleaner: 'role_lead_cleaner', cleaner: 'role_cleaner', trainee: 'role_trainee',
  laundry_runner: 'role_laundry_runner', inspector: 'role_inspector',
  maintenance: 'role_maintenance',
}

// onOpenMileage / onOpenTeam: the screen that isn't a tab for this person
// (App.tsx). The office of a day-shift company has Team today in Mileage's tab
// slot, so Mileage opens from here; an office on per-job tracking keeps the
// Mileage tab and opens Team today from here.
export function ProfileScreen({ user, onAvatarUpdate, onOpenMileage, onOpenTeam }: { user: any; onAvatarUpdate?: (url: string) => void; onOpenMileage?: () => void; onOpenTeam?: () => void }) {
  const { lang, setLang, t } = useLang()
  const initials = user.full_name?.split(' ').map((n: string) => n[0]).join('').slice(0,2).toUpperCase() || '?'
  const [avatarUrl, setAvatarUrl] = React.useState(user.avatar_url || null)
  const [uploading, setUploading] = React.useState(false)
  // Self-service contact edit
  const [editingContact, setEditingContact] = useState(false)
  const [contactEmail, setContactEmail] = useState(user.email || '')
  const [contactPhone, setContactPhone] = useState(user.phone || '')
  const [savingContact, setSavingContact] = useState(false)
  // Changing the email moves the sign-in too, by a code sent to the new
  // address (src/lib/loginEmail.ts). `emailStep` is the address waiting for
  // its code. `emailSaved` holds a just-saved address over the profile reload
  // the sign-in change triggers (that reload can read users.email a moment
  // before the new one lands); it lets go once the profile shows it.
  const [loginEmail, setLoginEmail] = useState<string | null>(null)
  const [emailSaved, setEmailSaved] = useState<string | null | undefined>(undefined)
  const shownEmail: string | null = emailSaved !== undefined ? emailSaved : (user.email || null)
  const setShownEmail = (e: string | null) => setEmailSaved(e)
  const [emailStep, setEmailStep] = useState<string | null>(null)
  const [emailCode, setEmailCode] = useState('')
  React.useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => setLoginEmail(session?.user?.email ?? null)).catch(() => {})
  }, [])
  React.useEffect(() => {
    if (emailSaved !== undefined && (user.email || null) === emailSaved) setEmailSaved(undefined)
  }, [user.email, emailSaved])
  const emailIO: EmailChangeIO = {
    requestCode: (email) => supabase.auth.updateUser({ email }),
    resendCode: (email) => supabase.auth.resend({ type: 'email_change', email }),
    verifyCode: (email, code) => supabase.auth.verifyOtp({ email, token: code, type: 'email_change' }),
    saveContact: (email) => supabase.from('users').update({ email }).eq('id', user.id),
  }
  const [checkingUpdate, setCheckingUpdate] = useState(false)

  // ── Manual update check ───────────────────────────────────────────────────
  // app.json sets fallbackToCacheTimeout: 0, so the app NEVER waits for an
  // update at launch — it boots from cache and downloads in the background. A
  // phone that is only opened briefly can therefore run a months-old bundle
  // forever with nothing on screen saying so. Todd's own device sat 12 days and
  // three updates behind on 2026-08-20, which is how this button came to exist.
  //
  // JS-only: expo-updates is already in the binary (it is what delivers OTAs),
  // so this whole screen stays OTA-shippable.
  async function checkForUpdate() {
    if (__DEV__ || !Updates.isEnabled) {
      Alert.alert(t('upd_title'), t('upd_unavailable'))
      return
    }
    setCheckingUpdate(true)
    try {
      const res = await Updates.checkForUpdateAsync()
      if (!res.isAvailable) {
        setCheckingUpdate(false)
        Alert.alert(t('upd_title'), t('upd_current'))
        return
      }
      // Download before offering the restart — reloading with nothing fetched
      // would just relaunch the same bundle and look broken.
      await Updates.fetchUpdateAsync()
      setCheckingUpdate(false)
      Alert.alert(t('upd_ready_title'), t('upd_ready_msg'), [
        { text: t('upd_later'), style: 'cancel' },
        { text: t('upd_restart'), onPress: () => { Updates.reloadAsync().catch(() => {}) } },
      ])
    } catch (e: any) {
      setCheckingUpdate(false)
      // Say WHY. A silent failure here is the exact problem this button exists
      // to end, so a failed check must be as visible as a successful one.
      Alert.alert(t('upd_failed_title'), ti(t('upd_failed_msg'), { error: String(e?.message || e) }))
    }
  }

  // ── Build identity ────────────────────────────────────────────────────────
  // One copyable line answering "which build is this?". Four parts, because any
  // one alone is ambiguous:
  //   version   — what the store installed, with its build number: "v1.1.4 (24)"
  //   runtime   — first 7 chars of the native fingerprint (the OTA lane). Two
  //               store versions can share one lane; this says whether they do.
  //   channel   — which release track it listens to
  //   update    — WHICH over-the-air bundle is actually running, or "store
  //               build" when running the one baked into the binary. Two phones
  //               on the same store version can be on different updates; this
  //               is the part that resolves that.
  //   date      — when that bundle was published
  // Everything is defensive: in a dev client these constants are null, and this
  // line must never be the reason the profile screen fails to render.
  const buildLine = React.useMemo(() => {
    const parts: string[] = []
    try {
      parts.push(`v${Application.nativeApplicationVersion ?? '?'} (${Application.nativeBuildVersion ?? '?'})`)
      if (Updates.runtimeVersion) parts.push(`rt ${Updates.runtimeVersion.slice(0, 7)}`)
      if (Updates.channel) parts.push(Updates.channel)
      if (Updates.isEmbeddedLaunch || !Updates.updateId) {
        parts.push(t('build_store'))
      } else {
        // Short form: enough to identify an update without a 36-char string on
        // a phone screen. Full id stays selectable via the same text.
        parts.push(`${Updates.updateId.slice(0, 8)}…${Updates.updateId.slice(-4)}`)
      }
      if (Updates.createdAt) {
        parts.push(new Date(Updates.createdAt).toLocaleDateString(localeFor(lang), {
          year: 'numeric', month: 'short', day: 'numeric',
        }))
      }
    } catch {
      // Dev client or a runtime without expo-updates wired up.
      if (parts.length === 0) parts.push(t('build_unavailable'))
    }
    return parts.join(' · ')
  }, [lang, t])

  // ── Time-off requests ─────────────────────────────────────────────────────
  const today = new Date().toISOString().split('T')[0]
  const TO_TYPES = ['pto', 'sick', 'personal', 'unpaid', 'holiday'] as const
  type TimeOffType = typeof TO_TYPES[number]
  const [toRequests, setToRequests] = useState<any[]>([])
  const [toLoading, setToLoading] = useState(true)
  const [toStart, setToStart] = useState(today)
  const [toEnd, setToEnd] = useState(today)
  // No type is picked until the crew member taps one. It used to start on
  // PTO, and crew whose agreement has no PTO sent PTO by leaving it (True
  // Shine 12/20): the office then had to change each one before approving.
  const [toType, setToType] = useState<TimeOffType | null>(null)
  const [toNote, setToNote] = useState('')
  const [toSubmitting, setToSubmitting] = useState(false)

  const [syncPending, setSyncPending] = useState(0)
  const [syncRejected, setSyncRejected] = useState(0)

  async function loadSyncStatus() {
    setSyncPending(await pendingOpCount())
    setSyncRejected((await rejectedOps()).length)
  }

  React.useEffect(() => { loadTimeOff() }, [])
  // Give the queue one more chance to drain before reporting it as stuck.
  React.useEffect(() => { flushOutbox().catch(() => {}).then(loadSyncStatus) }, [])

  async function loadTimeOff() {
    setToLoading(true)
    const { data } = await supabase.from('crew_time_off')
      .select('id, start_date, end_date, type, note, status, created_at')
      .eq('tenant_id', user.tenant_id)
      .eq('user_id', user.id)
      .order('start_date', { ascending: false })
    setToRequests(data || [])
    setToLoading(false)
  }

  const isValidDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + 'T12:00:00').getTime())

  async function submitTimeOff() {
    if (!isValidDate(toStart) || !isValidDate(toEnd)) { Alert.alert(t('error'), t('to_date_format')); return }
    if (toEnd < toStart) { Alert.alert(t('error'), t('to_end_after_start')); return }
    if (!toType) { Alert.alert(t('time_off'), t('to_type_required')); return }
    setToSubmitting(true)
    const { error } = await supabase.from('crew_time_off').insert({
      tenant_id: user.tenant_id,
      user_id: user.id,
      start_date: toStart,
      end_date: toEnd,
      type: toType,
      note: toNote.trim() || null,
      status: 'pending',
    })
    setToSubmitting(false)
    if (error) { Alert.alert(t('error'), error.message); return }
    setToNote(''); setToStart(today); setToEnd(today); setToType(null)
    Alert.alert(t('time_off'), t('request_submitted'))
    loadTimeOff()
  }

  const toTypeLabel = (ty: string) => t(('to_type_' + ty) as any) || ty
  const toStatusStyle = (st: string) =>
    st === 'approved' ? { color: '#047857', bg: '#ECFDF5', border: '#A7F3D0' }
    : st === 'denied' ? { color: '#B91C1C', bg: '#FEF2F2', border: '#FECACA' }
    : { color: '#B45309', bg: '#FFFBEB', border: '#FDE68A' }
  const fmtToDate = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString(localeFor(lang), { month: 'short', day: 'numeric', year: 'numeric' })

  function emailFailureText(failure: EmailChangeFailure, message: string) {
    return failure === 'taken' ? t('email_taken')
      : failure === 'rate_limited' ? t('email_rate_limited')
      : failure === 'network' ? t('login_network_error')
      : failure === 'bad_code' ? t('reset_code_invalid')
      : message || t('error')
  }

  async function saveContact() {
    const plan = planEmailSave(contactEmail, shownEmail, loginEmail)
    if (plan.kind === 'invalid') { Alert.alert(t('error'), t('email_invalid')); return }
    setSavingContact(true)
    // The phone, and an email that leaves the sign-in alone, save as before.
    // A new email is NOT written here: it waits for the code below.
    const patch: { phone: string | null; email?: string | null } = { phone: contactPhone.trim() || null }
    if (plan.kind === 'contact_only') patch.email = plan.email
    const { error } = await supabase.from('users').update(patch).eq('id', user.id)
    if (error) { setSavingContact(false); Alert.alert(t('error'), error.message); return }
    user.phone = contactPhone.trim()
    if (plan.kind === 'contact_only') {
      user.email = plan.email ?? ''; setShownEmail(plan.email)
      setSavingContact(false); setEditingContact(false)
      return
    }
    const r = await startEmailChange(emailIO, plan.email)
    setSavingContact(false)
    if (!r.ok) { Alert.alert(t('error'), emailFailureText(r.failure, r.message)); return }
    setEmailCode(''); setEmailStep(plan.email)
  }

  async function confirmEmail() {
    if (!emailStep) return
    const email = emailStep
    setSavingContact(true)
    const r = await confirmEmailChange(emailIO, email, emailCode)
    setSavingContact(false)
    if (!r.ok) { Alert.alert(t('error'), emailFailureText(r.failure, r.message)); return }
    setLoginEmail(email)
    if (r.contactSaved) { user.email = email; setShownEmail(email) }
    setEmailStep(null); setEditingContact(false)
    Alert.alert('✅', ti(t(r.contactSaved ? 'email_changed' : 'email_changed_contact_failed'), { email }))
  }

  async function resendEmailCode() {
    if (!emailStep) return
    setSavingContact(true)
    const r = await startEmailChange(emailIO, emailStep, true)
    setSavingContact(false)
    Alert.alert(r.ok ? '✅' : t('error'), r.ok ? ti(t('email_code_sent'), { email: emailStep }) : emailFailureText(r.failure, r.message))
  }

  // ── Sign out ──────────────────────────────────────────────────────────────
  // This phone only, and the confirm says what it costs: the password to get
  // back in, and (when known) that they're clocked in or have cleans left
  // today (lib/signOutWarning, CKS 2026-11-16). The clock waits at most
  // SIGN_OUT_FACTS_WAIT_MS for a live answer, then uses the saved copy;
  // cleans left today come from Home's saved copy only.
  const [signOutChecking, setSignOutChecking] = useState(false)
  async function confirmSignOut() {
    setSignOutChecking(true)
    let facts: SignOutFacts | null = null
    try {
      facts = await loadSignOutFacts({
        userId: user.id,
        today: todayKey(),
        openPunches: async () => (await readSoon<any[]>(openPunchesRead(user.id), SIGN_OUT_FACTS_WAIT_MS)).data ?? null,
        dayRows: () => readCacheEntry<any[]>(dashTodayRead(user, new Date()).key),
        overlay: overlayPending,
        deadlineMs: SIGN_OUT_FACTS_DEADLINE_MS,
      })
    } catch { facts = null }
    setSignOutChecking(false)
    const { title, body } = signOutConfirm(facts, t)
    Alert.alert(title, body, [
      { text: t('cancel'), style: 'cancel' },
      { text: t('sign_out'), style: 'destructive', onPress: () => { signOutThisPhone(supabase.auth).catch(() => {}) } },
    ])
  }

  async function pickAvatar() {
    Alert.alert(t('profile_photo'), t('choose_photo_source'), [
      { text: t('camera_btn'), onPress: takePhoto },
      { text: t('photo_library'), onPress: pickFromGallery },
      { text: t('cancel'), style: 'cancel' },
    ])
  }

  async function takePhoto() {
    if (await ensureCameraCapture() !== 'granted') return
    try {
      const result = await ImagePicker.launchCameraAsync({ allowsEditing: true, aspect: [1,1], quality: 0.7 })
      if (result.canceled) return
      uploadAvatar(result.assets[0].uri)
    } catch { /* no crash */ }
  }

  async function pickFromGallery() {
    if (await ensureMediaLibrary() !== 'granted') return
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.Images, allowsEditing: true, aspect: [1,1], quality: 0.7 })
      if (result.canceled) return
      uploadAvatar(result.assets[0].uri)
    } catch { /* no crash */ }
  }

  async function uploadAvatar(uri: string) {
    setUploading(true)
    try {
      const fileName = user.id + '/avatar.jpg'
      const formData = new FormData()
      formData.append('file', { uri, name: fileName, type: 'image/jpeg' } as any)
      const { data: { session } } = await supabase.auth.getSession()
      const token = session?.access_token
      const res = await fetch(
        'https://cbnbhwclbtowfbjylnph.supabase.co/storage/v1/object/avatars/' + fileName,
        { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'x-upsert': 'true' }, body: formData }
      )
      if (!res.ok) throw new Error(t('upload_failed'))
      const url = 'https://cbnbhwclbtowfbjylnph.supabase.co/storage/v1/object/public/avatars/' + fileName + '?t=' + Date.now()
      await supabase.from('users').update({ avatar_url: url }).eq('id', user.id)
      setAvatarUrl(url)
      onAvatarUpdate?.(url)
      Alert.alert(`✅ ${t('photo_updated')}`)
    } catch(e: any) {
      Alert.alert(t('error'), e.message)
    }
    setUploading(false)
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}><Text style={styles.headerTitle}>◉ {t('profile_title')}</Text></View>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.avatarSection}>
          <TouchableOpacity onPress={pickAvatar} disabled={uploading}>
            {avatarUrl ? (
              <Image source={{ uri: avatarUrl }} style={styles.avatarPhoto} />
            ) : (
              <View style={styles.avatar}><Text style={styles.avatarText}>{initials}</Text></View>
            )}
            <View style={styles.avatarEditBadge}>
              <Text style={{ fontSize: 10, color: '#fff' }}>{uploading ? '...' : '📷'}</Text>
            </View>
          </TouchableOpacity>
          <Text style={styles.name}>{user.full_name}</Text>
          <View style={styles.roleBadge}><Text style={styles.roleText}>{t((ROLE_KEYS[user.role] || 'role_cleaner') as any)}</Text></View>
        </View>
        <View style={styles.card}>
          {onOpenTeam && (
            <TouchableOpacity style={styles.row} onPress={onOpenTeam}>
              <Text style={styles.openRowText}>👥  {t('team_title')}</Text>
              <Text style={styles.openRowChev}>›</Text>
            </TouchableOpacity>
          )}
          {onOpenMileage && (
            <TouchableOpacity style={styles.row} onPress={onOpenMileage}>
              <Text style={styles.openRowText}>↗  {t('my_mileage')}</Text>
              <Text style={styles.openRowChev}>›</Text>
            </TouchableOpacity>
          )}
          {/* Everyone gets this row, crew and office alike: it opens the
              training videos on rinsebase.com in the app's language
              (lib/trainingVideos). Opens in the phone's browser, so the
              videos play full screen with the system player. */}
          <TouchableOpacity style={[styles.row, styles.rowLast]} accessibilityRole="link"
            onPress={() => { Linking.openURL(crewTrainingUrl(lang)).catch(() => {}) }}>
            <View style={{ flex: 1, paddingRight: 12 }}>
              <Text style={styles.openRowText}>▶  {t('training_videos')}</Text>
              <Text style={styles.openRowSub}>{t('training_videos_sub')}</Text>
            </View>
            <Text style={styles.openRowChev}>›</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.card}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={styles.sectionTitle}>{t('contact_info')}</Text>
            {!editingContact && (
              <TouchableOpacity onPress={() => { setContactEmail(shownEmail || ''); setContactPhone(user.phone || ''); setEmailStep(null); setEditingContact(true) }}>
                <Text style={{ color: GOLD, fontSize: 13, fontWeight: '700' }}>{t('edit')}</Text>
              </TouchableOpacity>
            )}
          </View>
          {editingContact && emailStep ? (
            <>
              <Text style={styles.contactNote}>{ti(t('email_code_sent'), { email: emailStep })}</Text>
              <Text style={[styles.rowLabel, { marginTop: 10 }]}>{t('reset_code_label')}</Text>
              <TextInput value={emailCode} onChangeText={setEmailCode} keyboardType="number-pad" maxLength={12} autoFocus
                style={[styles.input, { letterSpacing: 4, fontWeight: '700' }]} placeholder="········" placeholderTextColor="#9E8E72" />
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
                <TouchableOpacity style={[styles.contactBtn, { backgroundColor: '#F1F5F9' }]} onPress={() => { setEmailStep(null); setEditingContact(false) }} disabled={savingContact}>
                  <Text style={{ color: '#475569', fontWeight: '700', fontSize: 13 }}>{t('cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.contactBtn, { backgroundColor: GOLD }]} onPress={confirmEmail} disabled={savingContact}>
                  <Text style={{ color: '#1A1408', fontWeight: '800', fontSize: 13 }}>{savingContact ? t('saving') : t('email_code_confirm')}</Text>
                </TouchableOpacity>
              </View>
              <TouchableOpacity onPress={resendEmailCode} disabled={savingContact} style={{ marginTop: 12, alignItems: 'center' }}>
                <Text style={{ color: '#475569', fontWeight: '700', fontSize: 13 }}>{t('reset_resend')}</Text>
              </TouchableOpacity>
            </>
          ) : editingContact ? (
            <>
              <Text style={styles.rowLabel}>{t('email')}</Text>
              <TextInput value={contactEmail} onChangeText={setContactEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address"
                style={styles.input} placeholderTextColor="#9E8E72" />
              <Text style={styles.contactNote}>{t('email_login_note')}</Text>
              <Text style={[styles.rowLabel, { marginTop: 10 }]}>{t('phone')}</Text>
              <TextInput value={contactPhone} onChangeText={setContactPhone} keyboardType="phone-pad"
                style={styles.input} placeholderTextColor="#9E8E72" />
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
                <TouchableOpacity style={[styles.contactBtn, { backgroundColor: '#F1F5F9' }]} onPress={() => setEditingContact(false)} disabled={savingContact}>
                  <Text style={{ color: '#475569', fontWeight: '700', fontSize: 13 }}>{t('cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[styles.contactBtn, { backgroundColor: GOLD }]} onPress={saveContact} disabled={savingContact}>
                  <Text style={{ color: '#1A1408', fontWeight: '800', fontSize: 13 }}>{savingContact ? t('saving') : t('save')}</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <>
              {[[t('email'), shownEmail || t('not_set')], [t('phone'), user.phone || t('not_set')]].map(([l, v]) => (
                <View key={l} style={styles.row}>
                  <Text style={styles.rowLabel}>{l}</Text>
                  <Text style={styles.rowValue}>{v}</Text>
                </View>
              ))}
              {/* The sign-in email, only when it isn't the contact email (a
                  change made before this screen moved the login, or one the
                  office made). Saving the contact email again moves it. */}
              {loginEmail && !sameEmail(loginEmail, shownEmail) && (
                <>
                  <View style={styles.row}>
                    <Text style={styles.rowLabel}>{t('signin_email')}</Text>
                    <Text style={styles.rowValue}>{loginEmail}</Text>
                  </View>
                  {!!shownEmail && <Text style={styles.contactNote}>{ti(t('signin_email_differs'), { email: shownEmail })}</Text>}
                </>
              )}
            </>
          )}
        </View>
        {/* Own pay, loaded with the profile through user_private_details()
            (App.tsx loadUser). Not loaded, the card is left out rather than
            showing every pay type as "mixed". */}
        {user.pay_type ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('pay_structure')}</Text>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>{t('pay_type')}</Text>
            <Text style={styles.rowValue}>{user.pay_type === 'hourly' ? t('hourly') : user.pay_type === 'per_job' ? t('per_job') : t('mixed_pay')}</Text>
          </View>
          {user.hourly_rate && <View style={styles.row}><Text style={styles.rowLabel}>{t('hourly_rate')}</Text><Text style={styles.rowValue}>{ti(t('rate_per_hour'), { amt: currencySymbol() + Number(user.hourly_rate).toFixed(2) })}</Text></View>}
          {user.per_job_rate && <View style={styles.row}><Text style={styles.rowLabel}>{t('per_job_rate')}</Text><Text style={styles.rowValue}>{ti(t('rate_per_job'), { amt: currencySymbol() + Number(user.per_job_rate).toFixed(2) })}</Text></View>}
        </View>
        ) : null}
        {/* Sync health — rendered only when something needs attention. Rejected
            ops are writes the crew was told were "queued" (possibly pay); they
            must stay visible here until acknowledged, and dismissing warns to
            tell the office first. */}
        {(syncPending > 0 || syncRejected > 0) && (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>{t('sync_issues')}</Text>
            {syncRejected > 0 && (
              <>
                <Text style={{ color: '#B45309', fontSize: 13, lineHeight: 19, marginBottom: 10 }}>
                  {ti(t('sync_rejected_note'), { n: String(syncRejected) })}
                </Text>
                <TouchableOpacity
                  onPress={() => Alert.alert(t('sync_dismiss'), t('sync_dismiss_confirm'), [
                    { text: t('cancel'), style: 'cancel' },
                    {
                      text: t('sync_dismiss'), style: 'destructive',
                      onPress: () => { clearRejected().then(loadSyncStatus) },
                    },
                  ])}
                  style={{ alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: '#B45309', marginBottom: syncPending > 0 ? 10 : 0 }}>
                  <Text style={{ color: '#B45309', fontSize: 12, fontWeight: '600' }}>{t('sync_dismiss')}</Text>
                </TouchableOpacity>
              </>
            )}
            {syncPending > 0 && (
              <Text style={{ color: '#6B5E42', fontSize: 13 }}>
                {ti(t('sync_pending_note'), { n: String(syncPending) })}
              </Text>
            )}
          </View>
        )}

        <CrewWeekCard tenantId={user.tenant_id} userId={user.id} />

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t('time_off')}</Text>
          <Text style={styles.toHint}>{t('time_off_hint')}</Text>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowLabel}>{t('to_start_date')}</Text>
              <TextInput value={toStart} onChangeText={setToStart} placeholder={t('date_placeholder')} autoCapitalize="none"
                keyboardType="numbers-and-punctuation" style={styles.input} placeholderTextColor="#9E8E72" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowLabel}>{t('to_end_date')}</Text>
              <TextInput value={toEnd} onChangeText={setToEnd} placeholder={t('date_placeholder')} autoCapitalize="none"
                keyboardType="numbers-and-punctuation" style={styles.input} placeholderTextColor="#9E8E72" />
            </View>
          </View>

          <Text style={[styles.rowLabel, { marginTop: 12 }]}>
            {t('to_type')}{!toType && <Text style={styles.toTypeHint}>{'  '}{t('to_type_pick')}</Text>}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            {TO_TYPES.map(ty => (
              <TouchableOpacity key={ty} onPress={() => setToType(ty)}
                style={[styles.typeChip, toType === ty && styles.typeChipActive]}>
                <Text style={[styles.typeChipText, toType === ty && styles.typeChipTextActive]}>{toTypeLabel(ty)}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.rowLabel, { marginTop: 12 }]}>{t('to_note')}</Text>
          <TextInput value={toNote} onChangeText={setToNote} placeholder={t('to_note_ph')} multiline
            style={[styles.input, { minHeight: 44 }]} placeholderTextColor="#9E8E72" />

          <TouchableOpacity style={[styles.contactBtn, { backgroundColor: GOLD, marginTop: 12 }]}
            onPress={submitTimeOff} disabled={toSubmitting}>
            <Text style={{ color: '#1A1408', fontWeight: '800', fontSize: 13 }}>
              {toSubmitting ? t('submitting') : t('submit_request')}
            </Text>
          </TouchableOpacity>

          <Text style={[styles.sectionTitle, { marginTop: 20 }]}>{t('my_requests')}</Text>
          {toLoading ? (
            <Text style={styles.toEmpty}>{t('loading')}</Text>
          ) : toRequests.length === 0 ? (
            <Text style={styles.toEmpty}>{t('no_requests_yet')}</Text>
          ) : (
            toRequests.map(r => {
              const s = toStatusStyle(r.status)
              return (
                <View key={r.id} style={styles.toRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.toRowDates}>
                      {fmtToDate(r.start_date)}{r.end_date !== r.start_date ? ` – ${fmtToDate(r.end_date)}` : ''}
                    </Text>
                    <Text style={styles.toRowMeta}>{toTypeLabel(r.type)}{r.note ? ` · ${r.note}` : ''}</Text>
                  </View>
                  <View style={[styles.toBadge, { backgroundColor: s.bg, borderColor: s.border }]}>
                    <Text style={[styles.toBadgeText, { color: s.color }]}>{t(('to_status_' + r.status) as any)}</Text>
                  </View>
                </View>
              )
            })
          )}
        </View>

        <View style={styles.langRow}>
          {([['en', '🇺🇸 English'], ['es', '🇲🇽 Español'], ['pt', '🇧🇷 Português']] as const).map(([code, label]) => (
            <TouchableOpacity key={code} style={[styles.langOpt, lang === code && styles.langOptActive]} onPress={() => setLang(code)}>
              <Text style={[styles.langOptText, lang === code && styles.langOptTextActive]}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <TouchableOpacity style={[styles.signOutBtn, signOutChecking && { opacity: 0.6 }]} onPress={confirmSignOut} disabled={signOutChecking}>
          <Text style={styles.signOutText}>{t('sign_out')}</Text>
        </TouchableOpacity>

        {/* Build identity. Asked for by a customer running a controlled
            evaluation: without it there is no way to say WHICH build a test
            result belongs to, and "we tested the app" is not a reportable fact.
            Support needs the same string whenever someone says "it does X" —
            the store version alone can't tell you which OTA they are on.

            selectable rather than a copy button: expo-clipboard is not
            installed, and adding it would make this screen need a native
            rebuild, which defeats the point of shipping it over the air. */}
        <View style={styles.buildBox}>
          <Text style={styles.buildLabel}>{t('build_info')}</Text>
          <Text style={styles.buildText} selectable>{buildLine}</Text>
          <TouchableOpacity onPress={checkForUpdate} disabled={checkingUpdate}
            style={[styles.updateBtn, checkingUpdate && { opacity: 0.5 }]}>
            <Text style={styles.updateBtnText}>
              {checkingUpdate ? t('upd_checking') : `⟳ ${t('upd_check')}`}
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  header: { backgroundColor: SLATE_DARK, padding: 20 },
  headerTitle: { color: '#fff', fontSize: 20, fontWeight: '800' },
  scroll: { padding: 16, paddingBottom: 100 },
  avatarSection: { alignItems: 'center', marginBottom: 20, marginTop: 8 },
  avatar: { width: 80, height: 80, borderRadius: 40, backgroundColor: GOLD, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  avatarPhoto: { width: 80, height: 80, borderRadius: 40, marginBottom: 12 },
  avatarEditBadge: { position: 'absolute', bottom: 12, right: 0, width: 22, height: 22, borderRadius: 11, backgroundColor: SLATE_DARK, borderWidth: 2, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#fff', fontSize: 28, fontWeight: '800' },
  name: { fontSize: 22, fontWeight: '800', color: '#0F172A', marginBottom: 8 },
  roleBadge: { backgroundColor: '#F1F5F9', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 20 },
  roleText: { fontSize: 12, color: '#64748B', fontWeight: '600' },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, marginBottom: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 2, borderWidth: 1, borderColor: '#E2E8F0' },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: '#334155', marginBottom: 12 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#F8FAFC' },
  rowLabel: { fontSize: 13, color: '#94A3B8' },
  rowValue: { fontSize: 13, color: '#0F172A', fontWeight: '500' },
  openRowText: { fontSize: 15, color: '#0F172A', fontWeight: '700' },
  openRowChev: { fontSize: 20, color: '#CBD5E1', fontWeight: '600' },
  openRowSub: { fontSize: 12, color: '#94A3B8', marginTop: 2, marginLeft: 26 },
  rowLast: { borderBottomWidth: 0 },
  input: { borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12, fontSize: 14, color: '#0F172A', backgroundColor: '#fff', marginTop: 4 },
  contactBtn: { flex: 1, paddingVertical: 11, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  contactNote: { fontSize: 12, color: '#64748B', lineHeight: 17, marginTop: 6 },
  langRow: { flexDirection: 'row', gap: 8, marginTop: 8, marginBottom: 8 },
  langOpt: { flex: 1, backgroundColor: '#EFF6FF', borderWidth: 1, borderColor: '#BFDBFE', borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  langOptActive: { backgroundColor: '#1D4ED8', borderColor: '#1D4ED8' },
  langOptText: { color: '#1D4ED8', fontSize: 13, fontWeight: '700' },
  langOptTextActive: { color: '#fff' },
  signOutBtn: { backgroundColor: '#FEE2E2', borderWidth: 1, borderColor: '#FECACA', borderRadius: 14, padding: 16, alignItems: 'center', marginTop: 8 },
  signOutText: { color: '#DC2626', fontSize: 15, fontWeight: '700' },
  buildBox: { marginTop: 20, alignItems: 'center' },
  buildLabel: { color: '#94A3B8', fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 3 },
  buildText: { color: '#64748B', fontSize: 11, textAlign: 'center' },
  updateBtn: {
    marginTop: 10, alignSelf: 'center', paddingHorizontal: 16, paddingVertical: 8,
    borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#fff',
  },
  updateBtnText: { color: SLATE_DARK, fontSize: 12, fontWeight: '700' },
  toHint: { fontSize: 12, color: '#94A3B8', marginBottom: 12, lineHeight: 17 },
  typeChip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#fff' },
  typeChipActive: { backgroundColor: GOLD, borderColor: GOLD },
  typeChipText: { fontSize: 12, color: '#475569', fontWeight: '600' },
  typeChipTextActive: { color: '#1A1408', fontWeight: '800' },
  toTypeHint: { color: '#B45309', fontWeight: '600' },
  toEmpty: { fontSize: 13, color: '#94A3B8', paddingVertical: 6 },
  toRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F1F5F9', gap: 10 },
  toRowDates: { fontSize: 13, color: '#0F172A', fontWeight: '700' },
  toRowMeta: { fontSize: 12, color: '#94A3B8', marginTop: 2 },
  toBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, borderWidth: 1 },
  toBadgeText: { fontSize: 11, fontWeight: '700' },
})
