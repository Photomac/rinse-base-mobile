import React, { useState, useEffect, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, TextInput, Alert, RefreshControl, ActivityIndicator } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as Location from 'expo-location'
import { supabase } from '../lib/supabase'
import { fmtDate } from '../lib/timezone'
import { useLang } from '../contexts/LangContext'
import { ti, localeFor } from '../lib/i18n'
import { SLATE_DARK, GOLD } from '../lib/theme'
import { currencySymbol } from '../lib/money'
import { startTrip, stopTrip, getTripState, accumulate } from '../lib/mileageTracker'
import { overlayPending, flushOutbox, onOutboxDrained } from '../lib/outbox'
import { cachedQuery } from '../lib/dataCache'
import { saveMileageTrip, type TripSaveResult } from '../lib/mileageSave'

// A trip logged here is priced by the database at miles x the company's
// mileage rate (stamp_mileage_log_pay, web 20261016175210), whatever this
// screen sends, and refused above 500 miles. So the screen shows the company's
// rate exactly, 0 included, and never a made-up one: until it loads, estimates
// read "—" and saving fetches it first. (It used to start at a $0.70 IRS
// fallback, which a trip saved before the rate loaded was priced at.) The rate
// is kept on the phone (lib/dataCache), so with no signal it is the last one
// this phone read; the database re-prices a crew member's trip when it lands.
//
// A trip saved with no signal is kept on the phone and sent when signal comes
// back (lib/mileageSave, through lib/outbox). It used to be lost: Stop and
// save had already cleared the GPS odometer when the insert failed, and
// "please try again" had nothing left to try (Five Star, 2026-12-13).
const MAX_TRIP_MILES = 500
function rateOf(row: { mileage_rate?: unknown } | null | undefined): number | null {
  const raw = row?.mileage_rate
  if (raw == null || raw === '') return null
  const rate = Number(raw)
  return Number.isFinite(rate) && rate >= 0 ? rate : null
}
function priceTrip(miles: number, rate: number) { return Math.round(miles * rate * 100) / 100 }
const PURPOSES_KEYS = ['job_travel', 'supply_run_miles', 'equipment_pickup', 'client_meeting', 'training', 'other'] as const
type PurposeKey = typeof PURPOSES_KEYS[number]

function fmt$(n: number) { return currencySymbol() + n.toFixed(2) }
function fmtEstimate(miles: number, rate: number | null) { return rate == null || !Number.isFinite(miles) ? '—' : fmt$(miles * rate) }
function fmtDuration(ms: number) {
  const mins = Math.floor(ms / 60000)
  if (mins < 60) return `${mins}m`
  return `${Math.floor(mins / 60)}h ${mins % 60}m`
}

// onBack: opened full screen from Profile (the office of a day-shift company,
// whose tab slot holds Team today), not as a tab.
export function MileageScreen({ user, onBack }: { user: any; onBack?: () => void }) {
  const { t, lang } = useLang()
  const [trips, setTrips] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({ date: new Date().toISOString().split('T')[0], from: '', to: '', miles: '', purpose: 'job_travel' as PurposeKey, notes: '' })

  // GPS tracking state
  const [tracking, setTracking] = useState(false)
  const [trackingStart, setTrackingStart] = useState<Date | null>(null)
  const [trackingMiles, setTrackingMiles] = useState(0)
  const [trackingPurpose, setTrackingPurpose] = useState<PurposeKey>('job_travel')
  const [elapsed, setElapsed] = useState(0)
  const locationSub = useRef<any>(null)
  const timerRef = useRef<any>(null)
  const pollRef = useRef<any>(null)
  const [mileageRate, setMileageRate] = useState<number | null>(null)
  // The last trip list the server gave (kept up when a reload has no signal),
  // and which of the trips shown are still waiting on the phone to be sent.
  const serverTrips = useRef<any[] | null>(null)
  const [queuedIds, setQueuedIds] = useState<Set<string>>(new Set())

  async function readRate(): Promise<number | null> {
    const res = await cachedQuery(`mileageRate:${user.tenant_id}`,
      supabase.from('tenants').select('mileage_rate').eq('id', user.tenant_id).single())
    return rateOf(res.data)
  }

  async function load() {
    flushOutbox().catch(() => {})
    try {
      const [tripsRes, rate] = await Promise.all([
        supabase.from('mileage_logs').select('*')
          .eq('tenant_id', user.tenant_id).eq('user_id', user.id)
          .order('started_at', { ascending: false }).limit(50),
        readRate(),
      ])
      if (!tripsRes.error) serverTrips.current = tripsRes.data ?? []
      const base = serverTrips.current ?? []
      const onServer = new Set(base.map(r => r.id))
      const rows = await overlayPending('mileage_logs', base, v => v.user_id === user.id && v.tenant_id === user.tenant_id)
      rows.sort((a, b) => (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0))
      setTrips(rows)
      setQueuedIds(new Set(rows.filter(r => !onServer.has(r.id)).map(r => r.id)))
      if (rate != null) setMileageRate(rate)
    } catch (err) {
      console.warn('Failed to load mileage data:', err)
    }
    setLoading(false)
    setRefreshing(false)
  }

  useEffect(() => { load() }, [])
  // Signal came back and the waiting trips went: show them as sent.
  useEffect(() => onOutboxDrained(() => { load() }), [])

  // The company's rate for a save: the loaded one, else one more read (the
  // first may have failed on a weak signal). null = still unknown: don't save.
  async function ensureRate(): Promise<number | null> {
    if (mileageRate != null) return mileageRate
    const rate = await readRate()
    if (rate != null) setMileageRate(rate)
    return rate
  }

  // One trip: sent now, or kept on the phone until there's signal ('queued',
  // which is saved as far as the crew member is concerned). 'failed' is a
  // real answer from the server, not the signal.
  function saveTrip(row: Record<string, any>): Promise<TripSaveResult> {
    return saveMileageTrip(user, row)
  }

  // A trip may already be running (screen re-opened mid-drive, or the app was
  // killed and relaunched) — the odometer lives in persisted state, so pick it
  // back up instead of showing an idle screen while the OS task keeps counting.
  useEffect(() => {
    (async () => {
      const s = await getTripState()
      if (s) {
        setTracking(true)
        setTrackingStart(new Date(s.startedAt))
        setTrackingMiles(s.miles)
        startPollingMiles()
      }
    })()
    return () => clearInterval(pollRef.current)
  }, [])

  // The background task writes miles to persisted state; the screen just reads.
  function startPollingMiles() {
    clearInterval(pollRef.current)
    pollRef.current = setInterval(async () => {
      const s = await getTripState()
      if (s) setTrackingMiles(s.miles)
    }, 3000)
  }

  // Elapsed timer
  useEffect(() => {
    if (tracking && trackingStart) {
      timerRef.current = setInterval(() => {
        setElapsed(Date.now() - trackingStart.getTime())
      }, 1000)
    } else {
      clearInterval(timerRef.current)
    }
    return () => clearInterval(timerRef.current)
  }, [tracking, trackingStart])

  async function startTracking() {
    // User explicitly tapped Start tracking — the right moment for the
    // location permission prompts. Background mode survives Google Maps /
    // screen-off / app kill; foreground fallback warns to keep the app open.
    const mode = await startTrip({ title: t('mileage_notif_title'), body: t('mileage_notif_body') })
    if (mode === 'denied') return
    setTrackingMiles(0)
    setTrackingStart(new Date())
    setTracking(true)
    startPollingMiles()

    if (mode === 'foreground') {
      Alert.alert(t('mileage_fg_only_title'), t('mileage_fg_only_msg'))
      locationSub.current = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.High, distanceInterval: 10, timeInterval: 5000 },
        (loc) => { accumulate([loc.coords]).catch(() => {}) }
      )
    }
  }

  async function stopTracking() {
    clearInterval(pollRef.current)
    if (locationSub.current) {
      locationSub.current.remove()
      locationSub.current = null
    }
    const trip = await stopTrip()
    setTracking(false)
    const miles = Math.round((trip?.miles ?? 0) * 100) / 100

    if (miles < 0.1) {
      Alert.alert(t('trip_too_short'), t('trip_too_short_msg'))
      setTrackingMiles(0)
      return
    }
    if (miles > MAX_TRIP_MILES) {
      Alert.alert(t('error'), t('trip_over_max_miles'))
      setTrackingMiles(0)
      return
    }
    const rate = await ensureRate()
    if (rate == null) {
      // Nothing is lost: the trip's miles move to the manual form, which
      // saves the same trip once the rate can be read.
      Alert.alert(t('error'), t('mileage_rate_unavailable') + '\n\n' + t('gps_trip_kept_in_form'))
      setForm(fm => ({ ...fm, from: 'GPS tracked', to: 'GPS tracked', miles: String(miles), purpose: trackingPurpose }))
      setShowForm(true)
      setTrackingMiles(0)
      return
    }

    Alert.alert(
      ti(t('save_trip_title'), { miles: String(miles) }),
      ti(t('estimated_reimbursement'), { amt: fmt$(miles * rate) }),
      [
        { text: t('cancel'), style: 'cancel' },
        {
          text: t('submit_approval'),
          onPress: async () => {
            setSaving(true)
            const result = await saveTrip({
              started_at: trip?.startedAt || trackingStart?.toISOString() || new Date().toISOString(),
              origin_label: 'GPS tracked', dest_label: 'GPS tracked',
              distance_miles: miles,
              reimbursement_amt: priceTrip(miles, rate),
              purpose: trackingPurpose, notes: t('auto_tracked_gps'),
            })
            setSaving(false)
            setTrackingMiles(0)
            if (result === 'failed') {
              // The odometer is already cleared: the miles move to the manual
              // form, so the trip isn't lost and can be sent again from there.
              setForm(fm => ({ ...fm, from: 'GPS tracked', to: 'GPS tracked', miles: String(miles), purpose: trackingPurpose }))
              setShowForm(true)
              Alert.alert(t('error'), t('trip_save_failed') + '\n\n' + t('gps_trip_kept_in_form'))
              return
            }
            if (result === 'queued') Alert.alert(t('trip_queued_title'), t('trip_queued_msg'))
            load()
          }
        }
      ]
    )
  }

  async function handleSubmit() {
    if (!form.from || !form.to) { Alert.alert(t('error'), t('enter_origin_dest')); return }
    const miles = parseFloat(form.miles)
    if (!miles || miles <= 0) { Alert.alert(t('error'), t('enter_valid_miles')); return }
    if (miles > MAX_TRIP_MILES) { Alert.alert(t('error'), t('trip_over_max_miles')); return }
    setSaving(true)
    const rate = await ensureRate()
    if (rate == null) { setSaving(false); Alert.alert(t('error'), t('mileage_rate_unavailable')); return }
    const result = await saveTrip({
      started_at: new Date(form.date + 'T08:00:00').toISOString(),
      origin_label: form.from.trim(), dest_label: form.to.trim(),
      distance_miles: miles, reimbursement_amt: priceTrip(miles, rate),
      purpose: form.purpose, notes: form.notes.trim() || null,
    })
    setSaving(false)
    if (result === 'failed') { Alert.alert(t('error'), t('mileage_save_failed')); return }
    setForm({ date: new Date().toISOString().split('T')[0], from: '', to: '', miles: '', purpose: 'job_travel', notes: '' })
    setShowForm(false)
    if (result === 'queued') Alert.alert(t('trip_queued_title'), t('trip_queued_msg'))
    load()
  }

  const totalMiles = trips.reduce((s, t) => s + Number(t.distance_miles || 0), 0)
  const approvedAmt = trips.filter(t => t.approved_at).reduce((s, t) => s + Number(t.reimbursement_amt || 0), 0)
  const pendingAmt = trips.filter(t => !t.approved_at && !t.flagged).reduce((s, t) => s + Number(t.reimbursement_amt || 0), 0)
  const f = (k: string, v: string) => setForm(prev => ({ ...prev, [k]: v }))

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          {onBack && (
            <TouchableOpacity onPress={onBack} accessibilityLabel={t('back')}>
              <Text style={styles.backText}>‹ {t('back')}</Text>
            </TouchableOpacity>
          )}
          <Text style={styles.headerTitle}>↗ {t('my_mileage')}</Text>
        </View>
        <TouchableOpacity style={styles.addBtn} onPress={() => setShowForm(v => !v)}>
          <Text style={styles.addBtnText}>{showForm ? '✕' : '+ ' + t('log_trip')}</Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load() }} tintColor={GOLD} />}
      >
        {/* KPIs */}
        <View style={styles.kpiRow}>
          <View style={styles.kpi}><Text style={styles.kpiValue}>{totalMiles.toFixed(1)}</Text><Text style={styles.kpiLabel}>{t('total_miles')}</Text></View>
          <View style={[styles.kpi, styles.kpiMiddle]}><Text style={[styles.kpiValue, { color: '#F59E0B' }]}>{fmt$(pendingAmt)}</Text><Text style={styles.kpiLabel}>{t('pending')}</Text></View>
          <View style={styles.kpi}><Text style={[styles.kpiValue, { color: '#10B981' }]}>{fmt$(approvedAmt)}</Text><Text style={styles.kpiLabel}>{t('approved')}</Text></View>
        </View>

        {/* GPS Tracker */}
        <View style={[styles.gpsCard, tracking && styles.gpsCardActive]}>
          <View style={styles.gpsHeader}>
            <Text style={styles.gpsTitle}>{tracking ? '📍 ' + t('trip_tracking') : '🚗 ' + t('log_trip')}</Text>
            {tracking && <View style={styles.gpsPulse} />}
          </View>

          {tracking ? (
            <>
              <View style={styles.gpsStats}>
                <View style={styles.gpsStat}>
                  <Text style={styles.gpsStatValue}>{trackingMiles.toFixed(2)}</Text>
                  <Text style={styles.gpsStatLabel}>{t('miles')}</Text>
                </View>
                <View style={styles.gpsStatDivider} />
                <View style={styles.gpsStat}>
                  <Text style={styles.gpsStatValue}>{fmtDuration(elapsed)}</Text>
                  <Text style={styles.gpsStatLabel}>{t('trip_time')}</Text>
                </View>
                <View style={styles.gpsStatDivider} />
                <View style={styles.gpsStat}>
                  <Text style={[styles.gpsStatValue, { color: '#10B981' }]}>{fmtEstimate(trackingMiles, mileageRate)}</Text>
                  <Text style={styles.gpsStatLabel}>{t('estimated')}</Text>
                </View>
              </View>
              <TouchableOpacity style={styles.stopBtn} onPress={stopTracking}>
                <Text style={styles.stopBtnText}>{t('stop_and_save')}</Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <Text style={styles.gpsSubtitle}>{t('gps_subtitle')}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 10 }}>
                {PURPOSES_KEYS.map(key => (
                  <TouchableOpacity key={key} style={[styles.chip, trackingPurpose === key && styles.chipActive]} onPress={() => setTrackingPurpose(key)}>
                    <Text style={[styles.chipText, trackingPurpose === key && styles.chipTextActive]}>{t(key)}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
              <TouchableOpacity style={styles.startBtn} onPress={startTracking}>
                <Text style={styles.startBtnText}>{t('start_tracking')}</Text>
              </TouchableOpacity>
            </>
          )}
        </View>

        {/* Manual form */}
        {showForm && (
          <View style={styles.card}>
            <Text style={styles.formTitle}>{t('log_manually')}</Text>
            <Text style={styles.fieldLabel}>{t('date')}</Text>
            <TextInput style={styles.input} value={form.date} onChangeText={v => f('date', v)} placeholderTextColor="#94A3B8" />
            <Text style={styles.fieldLabel}>{t('from_label')} *</Text>
            <TextInput style={styles.input} value={form.from} onChangeText={v => f('from', v)} placeholder={t('from_label')} placeholderTextColor="#94A3B8" />
            <Text style={styles.fieldLabel}>{t('to_label')} *</Text>
            <TextInput style={styles.input} value={form.to} onChangeText={v => f('to', v)} placeholder={t('to_label')} placeholderTextColor="#94A3B8" />
            <Text style={styles.fieldLabel}>{t('miles')} *</Text>
            <TextInput style={styles.input} value={form.miles} onChangeText={v => f('miles', v)} placeholder="0.0" keyboardType="decimal-pad" placeholderTextColor="#94A3B8" />
            {form.miles && parseFloat(form.miles) > 0 && (
              <View style={styles.estimateBadge}><Text style={styles.estimateText}>💰 {fmtEstimate(parseFloat(form.miles), mileageRate)}</Text></View>
            )}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 8 }}>
              {PURPOSES_KEYS.map(key => (
                <TouchableOpacity key={key} style={[styles.chip, form.purpose === key && styles.chipActive]} onPress={() => f('purpose', key)}>
                  <Text style={[styles.chipText, form.purpose === key && styles.chipTextActive]}>{t(key)}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity style={[styles.submitBtn, saving && { opacity: 0.6 }]} onPress={handleSubmit} disabled={saving}>
              {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.submitBtnText}>{t('save_trip')}</Text>}
            </TouchableOpacity>
          </View>
        )}

        {/* Trip history */}
        {loading ? <ActivityIndicator color={GOLD} style={{ marginTop: 40 }} /> : trips.length === 0 ? (
          <View style={styles.empty}>
            <Text style={styles.emptyIcon}>🚗</Text>
            <Text style={styles.emptyTitle}>{t('no_trips')}</Text>
            <Text style={styles.emptyText}>{t('no_trips_sub')}</Text>
          </View>
        ) : trips.map(trip => {
          const isApproved = !!trip.approved_at
          const isFlagged = !!trip.flagged
          const isWaiting = queuedIds.has(trip.id)
          const isGPS = trip.notes?.includes('GPS')
          return (
            <View key={trip.id} style={styles.tripRow}>
              <View style={[styles.dot, { backgroundColor: isApproved ? '#10B981' : isWaiting ? '#94A3B8' : isFlagged ? '#EF4444' : '#F59E0B' }]} />
              <View style={styles.tripInfo}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={styles.tripRoute} numberOfLines={1}>
                    {isGPS ? '📍 ' + t('auto_tracked_gps') : `${trip.origin_label} → ${trip.dest_label}`}
                  </Text>
                </View>
                <Text style={styles.tripMeta}>{fmtDate(trip.started_at, localeFor(lang))} · {t(trip.purpose as PurposeKey) || trip.purpose}</Text>
              </View>
              <View style={styles.tripRight}>
                <Text style={styles.tripMiles}>{Number(trip.distance_miles).toFixed(1)} mi</Text>
                <Text style={[styles.tripAmt, isApproved && { color: '#10B981' }]}>{fmt$(Number(trip.reimbursement_amt))}</Text>
                <View style={[styles.tripStatus, { backgroundColor: isApproved ? '#DCFCE7' : isWaiting ? '#E2E8F0' : isFlagged ? '#FEE2E2' : '#FEF9C3' }]}>
                  <Text style={[styles.tripStatusText, { color: isApproved ? '#15803D' : isWaiting ? '#475569' : isFlagged ? '#DC2626' : '#854D0E' }]}>
                    {isApproved ? '✓ ' + t('approved') : isWaiting ? '⏳ ' + t('trip_waiting_signal') : isFlagged ? '⚑ ' + t('flagged') : '• ' + t('pending')}
                  </Text>
                </View>
              </View>
            </View>
          )
        })}
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  header: { backgroundColor: SLATE_DARK, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 20 },
  headerTitle: { color: '#fff', fontSize: 20, fontWeight: '800' },
  backText: { color: GOLD, fontSize: 15, fontWeight: '700' },
  addBtn: { backgroundColor: 'rgba(255,255,255,0.12)', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  addBtnText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  scroll: { padding: 16, paddingBottom: 40 },
  kpiRow: { flexDirection: 'row', backgroundColor: '#fff', borderRadius: 16, marginBottom: 12, overflow: 'hidden', borderWidth: 1, borderColor: '#E2E8F0' },
  kpi: { flex: 1, alignItems: 'center', padding: 16 },
  kpiMiddle: { borderLeftWidth: 1, borderRightWidth: 1, borderColor: '#E2E8F0' },
  kpiValue: { fontSize: 22, fontWeight: '900', color: GOLD, marginBottom: 2 },
  kpiLabel: { fontSize: 10, color: '#94A3B8', fontWeight: '600', textTransform: 'uppercase' },
  gpsCard: { backgroundColor: '#fff', borderRadius: 16, padding: 18, marginBottom: 12, borderWidth: 1.5, borderColor: '#E2E8F0' },
  gpsCardActive: { borderColor: GOLD, backgroundColor: '#FFFBF0' },
  gpsHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  gpsTitle: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  gpsPulse: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#10B981' },
  gpsSubtitle: { fontSize: 12, color: '#64748B', lineHeight: 18, marginBottom: 4 },
  gpsStats: { flexDirection: 'row', backgroundColor: '#F8FAFC', borderRadius: 12, padding: 14, marginBottom: 14 },
  gpsStat: { flex: 1, alignItems: 'center' },
  gpsStatDivider: { width: 1, backgroundColor: '#E2E8F0' },
  gpsStatValue: { fontSize: 20, fontWeight: '900', color: GOLD },
  gpsStatLabel: { fontSize: 10, color: '#94A3B8', fontWeight: '600', textTransform: 'uppercase', marginTop: 2 },
  startBtn: { backgroundColor: GOLD, borderRadius: 12, padding: 14, alignItems: 'center' },
  startBtnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  stopBtn: { backgroundColor: '#EF4444', borderRadius: 12, padding: 14, alignItems: 'center' },
  stopBtnText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: '#E2E8F0' },
  formTitle: { fontSize: 15, fontWeight: '800', color: '#0F172A', marginBottom: 14 },
  fieldLabel: { fontSize: 10, fontWeight: '700', color: '#94A3B8', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 5, marginTop: 10 },
  input: { borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 10, padding: 12, fontSize: 14, color: '#0F172A' },
  estimateBadge: { backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#6EE7B7', borderRadius: 10, padding: 10, marginTop: 8 },
  estimateText: { color: '#065F46', fontSize: 13, fontWeight: '700', textAlign: 'center' },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: '#E2E8F0', backgroundColor: '#F8FAFC', marginRight: 8 },
  chipActive: { backgroundColor: GOLD, borderColor: GOLD },
  chipText: { fontSize: 12, color: '#64748B', fontWeight: '600' },
  chipTextActive: { color: '#fff' },
  submitBtn: { backgroundColor: GOLD, borderRadius: 12, padding: 14, alignItems: 'center', marginTop: 12 },
  submitBtnText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  empty: { alignItems: 'center', paddingTop: 60 },
  emptyIcon: { fontSize: 40, marginBottom: 12, opacity: 0.3 },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: '#0F172A', marginBottom: 4 },
  emptyText: { fontSize: 13, color: '#94A3B8' },
  tripRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderRadius: 12, padding: 14, marginBottom: 8, gap: 10, borderWidth: 1, borderColor: '#E2E8F0' },
  dot: { width: 10, height: 10, borderRadius: 5, flexShrink: 0 },
  tripInfo: { flex: 1 },
  tripRoute: { fontSize: 13, fontWeight: '600', color: '#0F172A', marginBottom: 2 },
  tripMeta: { fontSize: 11, color: '#94A3B8' },
  tripRight: { alignItems: 'flex-end', gap: 2 },
  tripMiles: { fontSize: 13, fontWeight: '700' },
  tripAmt: { fontSize: 13, fontWeight: '800', color: '#334155' },
  tripStatus: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10 },
  tripStatusText: { fontSize: 9, fontWeight: '700' },
})
