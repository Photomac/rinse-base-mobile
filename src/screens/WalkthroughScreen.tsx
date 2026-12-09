// Walkthrough video: the crew records the property as found (arrival) or as
// left (finished), as proof for the owner and their client. Recorded inside
// the app — never picked from the camera roll — so it can't be an old video.
//
// Saving a Finished video on a clean with no stay rating hands back to the
// clean's screen (onSaved), which asks "How did the guests leave it?" right
// then (CKS 2026-11-13, lib/stayAsk asksAfterVideo). At a company that rates
// at arrival, an Arrival video does (CKS 2026-11-17), and Start opens this
// screen on Arrival.
//
// On an inspection (CKS 2026-12-09, a company switch: lib/inspectionVideos) the
// two kinds are Walk-through (stored 'after', where it opens) and Problem
// found (stored 'before'), and the videos go to the property owner with the
// clean. There is no arrival there: no guess from what the clean has or the
// clock, no late-arrival note, and the job's screen asks no stay rating.
//
// Line mode (`line`): a clip for one checklist line that asks for a video
// (lib/lineVideos). Same camera, sound off, same queue; no Arrival/Finished,
// at most a minute, at least 3 seconds to count, and saving it ticks the line
// (onLineSaved) and goes back to the clean.
//
// Everything here uses native modules already in the store builds (expo-camera
// has shipped since v1, expo-keep-awake comes with expo), so it ships over the
// air. Recording is MUTED: no microphone prompt (the app's microphone text
// describes SOS, not video), no crew conversations recorded in a client's home,
// smaller files.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, Platform, ScrollView, Alert, ActivityIndicator } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { CameraView } from 'expo-camera'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import * as FileSystem from 'expo-file-system/legacy'
import { ensureCamera } from '../lib/permissions'
import { supabase } from '../lib/supabase'
import {
  enqueueVideo, flushVideoQueue, queuedJobVideos, QueuedJobVideo, WalkthroughType, VideoType,
  WALKTHROUGH_MAX_SECONDS, WALKTHROUGH_MAX_BYTES, WALKTHROUGH_BITRATE,
} from '../lib/videoQueue'
import { LINE_CLIP_MAX_SECONDS, LINE_CLIP_MIN_SECONDS, lineClipCaption } from '../lib/lineVideos'
import { WALKTHROUGH_MIN_SECONDS, arrivalOnClean } from '../lib/videosOwed'
import { arrivalIsLate, walkthroughDefault } from '../lib/finishedClean'
import { walkthroughTypes, walkthroughTypeKey } from '../lib/inspectionVideos'
import { useLang } from '../contexts/LangContext'
import { ti } from '../lib/i18n'
import { SLATE_DARK, GOLD } from '../lib/theme'

const NAVY = SLATE_DARK
const KEEP_AWAKE_TAG = 'walkthrough-recording'

function fmtClock(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function fmtMb(bytes: number | null): string {
  return bytes == null ? '' : `${Math.max(1, Math.round(bytes / 1024 / 1024))} MB`
}

interface Props {
  job: any
  user: any
  /** Arrival when the clean hasn't started (or just has), finished otherwise. */
  defaultType: WalkthroughType
  /** The app asked for this video by name (a required video), so keep to it. */
  asked?: boolean
  started?: boolean
  startedAt?: string | null
  /** The videos the company still needs for this clean: a clip too short for one says so. */
  owed?: WalkthroughType[]
  /** Line mode: the checklist line this clip is for (its job_checklist_items id). */
  line?: { id: string; room: string | null; title: string; label: string } | null
  /** Line mode: a clip long enough to count was saved (the clean's screen ticks the line). */
  onLineSaved?: (seconds: number) => void
  /** An Arrival or Finished video was saved (on the phone, its upload queued).
   *  true = the clean's screen takes over from here (it closes this one to ask
   *  for the stay rating after a Finished video, or an Arrival one at a company
   *  that rates at arrival, lib/stayAsk asksAfterVideo). */
  onSaved?: (type: WalkthroughType) => boolean
  onBack: () => void
}

interface Row {
  key: string
  video_type: VideoType
  duration_seconds: number | null
  size_bytes: number | null
  state: 'uploaded' | 'waiting' | 'failing' | 'stuck' | 'gone'
  lastError?: string | null
  /** A big clip going up in pieces: bytes the server has so far. */
  sent_bytes?: number | null
  /** Waiting for a clock-out, Complete or photos to send first. */
  paused?: boolean
}

const rowTrouble = (r: Row) => r.state === 'failing' || r.state === 'stuck' || r.state === 'gone'

export function WalkthroughScreen({ job, user, defaultType, asked = false, started = false, startedAt: cleanStartedAt = null, owed = [], line = null, onLineSaved, onSaved, onBack }: Props) {
  const { t } = useLang()
  const cameraRef = useRef<CameraView>(null)
  const [perm, setPerm] = useState<'checking' | 'granted' | 'denied'>('checking')
  // The camera opens in picture mode with mute already applied and switches to
  // video once ready. On iOS, entering video mode while mute is still unset
  // attaches the microphone (and prompts for it) before mute can remove it.
  const [mode, setMode] = useState<'picture' | 'video'>('picture')
  const [videoReady, setVideoReady] = useState(false)
  const [videoType, setVideoType] = useState<WalkthroughType>(defaultType)
  // defaultType is the clock's guess, until the list says what the clean has.
  // Once the crew choose or start recording, it stays theirs.
  const typeSettled = useRef(asked)
  const [hasArrival, setHasArrival] = useState<boolean | null>(null)
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const startedAt = useRef(0)
  const [recorded, setRecorded] = useState<{ uri: string; duration: number; recordedAt: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [retrying, setRetrying] = useState(false)

  const addr = job.client_addresses as any
  const client = job.clients as any
  // An inspection's own videos (not a checklist line's clip on one).
  const inspection = !line && job?.job_type === 'inspection'
  const typeLabel = (tp: VideoType) => t(tp === 'line' ? 'line_video_clip' : walkthroughTypeKey(tp, inspection))
  const lineId = line?.id ?? null
  const maxSeconds = lineId ? LINE_CLIP_MAX_SECONDS : WALKTHROUGH_MAX_SECONDS

  useEffect(() => {
    ensureCamera().then(s => setPerm(s === 'granted' ? 'granted' : 'denied')).catch(() => setPerm('denied'))
  }, [])

  const loadList = useCallback(async () => {
    // Line mode lists that line's clips; the walkthrough lists the walkthroughs,
    // never a line clip as an Arrival or Finished video.
    const videos = supabase.from('job_videos')
      .select('id, video_type, duration_seconds, size_bytes, created_at')
      .eq('job_id', job.id)
    const [serverRes, announcedRes, allQueued] = await Promise.all([
      (lineId ? videos.eq('checklist_item_id', lineId) : videos.in('video_type', ['before', 'after']))
        .order('created_at', { ascending: false }),
      lineId ? Promise.resolve({ data: [], error: null }) : supabase.from('job_videos_on_the_way')
        .select('video_type, duration_seconds')
        .eq('job_id', job.id),
      queuedJobVideos(job.id).catch((): QueuedJobVideo[] => []),
    ])
    const queued = allQueued.filter(v => (lineId ? v.video_type === 'line' && v.checklist_item_id === lineId : v.video_type !== 'line'))
    // (Line mode has no Arrival / Finished to settle, and an inspection has no
    // arrival: its 'before' is Problem found, so it stays where it opened.)
    const arrival = lineId || inspection ? null : arrivalOnClean([serverRes.error ? null : ((serverRes.data as any[]) ?? []), announcedRes.error ? null : ((announcedRes.data as any[]) ?? []), queued])
    setHasArrival(arrival)
    if (arrival !== null && !typeSettled.current) {
      typeSettled.current = true
      setVideoType(walkthroughDefault({ started, startedAt: cleanStartedAt, now: Date.now(), hasArrival: arrival, completed: job.status === 'completed' }))
    }
    const server = ((serverRes.data as any[]) ?? [])
    const serverIds = new Set(server.map(r => r.id))
    // A queued entry whose row already landed (response lost) shows once, as uploaded.
    const onDevice: Row[] = queued
      .filter(v => !serverIds.has(v.id))
      .sort((a, b) => b.created_at - a.created_at)
      .map(v => ({
        key: `q:${v.id}`, video_type: v.video_type, duration_seconds: v.duration_seconds, size_bytes: v.size_bytes,
        state: v.fileGone ? 'gone' : v.failing ? 'failing' : v.stuck ? 'stuck' : 'waiting', lastError: v.lastError,
        sent_bytes: v.sent_bytes, paused: v.paused,
      }))
    const uploaded: Row[] = server.map(r => ({
      key: r.id, video_type: r.video_type, duration_seconds: r.duration_seconds, size_bytes: r.size_bytes, state: 'uploaded',
    }))
    setRows([...onDevice, ...uploaded])
  }, [job.id, job.status, started, cleanStartedAt, lineId, inspection])

  useEffect(() => {
    loadList().catch(() => {})
    flushVideoQueue().then(({ uploaded }) => { if (uploaded > 0) loadList().catch(() => {}) }).catch(() => {})
  }, [loadList])

  // While anything is still on the phone, keep trying and keep the list honest.
  const hasWaiting = rows.some(r => r.state !== 'uploaded')
  useEffect(() => {
    if (!hasWaiting) return
    const iv = setInterval(() => {
      flushVideoQueue().catch(() => {}).finally(() => { loadList().catch(() => {}) })
    }, 15_000)
    return () => clearInterval(iv)
  }, [hasWaiting, loadList])

  useEffect(() => {
    if (!recording) return
    const iv = setInterval(() => setElapsed((Date.now() - startedAt.current) / 1000), 250)
    return () => clearInterval(iv)
  }, [recording])

  useEffect(() => {
    if (mode !== 'video') return
    // The capture session reconfigures asynchronously after the switch;
    // recording before it settles fails on some devices.
    const tmr = setTimeout(() => setVideoReady(true), 800)
    return () => clearTimeout(tmr)
  }, [mode])

  // Leaving mid-recording: stop the camera and release the screen lock.
  useEffect(() => () => {
    try { cameraRef.current?.stopRecording() } catch { /* not recording */ }
    deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {})
  }, [])

  async function startRecording() {
    if (!cameraRef.current || !videoReady || recording) return
    typeSettled.current = true
    setJustSaved(false)
    startedAt.current = Date.now()
    setElapsed(0)
    setRecording(true)
    // A walkthrough runs longer than a phone's auto-lock; locking would stop it.
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {})
    const recordedAt = new Date().toISOString()
    try {
      const res = await cameraRef.current.recordAsync({
        maxDuration: maxSeconds,
        maxFileSize: WALKTHROUGH_MAX_BYTES,
        // H.264. iPhones default to HEVC, which Firefox and many Windows PCs
        // can't play; the bitrate cap also only applies with a codec set.
        ...(Platform.OS === 'ios' ? { codec: 'avc1' as const } : {}),
      })
      const secs = Math.min(maxSeconds, (Date.now() - startedAt.current) / 1000)
      if (res?.uri) setRecorded({ uri: res.uri, duration: secs, recordedAt })
    } catch (e: any) {
      Alert.alert(t('walkthrough_failed'), e?.message ? String(e.message) : '')
    } finally {
      setRecording(false)
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {})
    }
  }

  function stopRecording() {
    try { cameraRef.current?.stopRecording() } catch { /* already stopped */ }
  }

  // A line clip under 3 seconds wouldn't count for the line: retake only.
  const lineTooShort = !!line && !!recorded && recorded.duration < LINE_CLIP_MIN_SECONDS

  async function save() {
    if (!recorded || saving || lineTooShort) return
    setSaving(true)
    try {
      await enqueueVideo({
        uri: recorded.uri, tenant_id: user.tenant_id, job_id: job.id, user_id: user.id,
        video_type: line ? 'line' : videoType, duration_seconds: recorded.duration, recorded_at: recorded.recordedAt,
        ...(line ? { checklist_item_id: line.id, caption: lineClipCaption(line.room, line.title) } : {}),
      })
      if (line) {
        // The clip is on the phone and its record is on the way: the line is
        // done, and the crew goes back to the clean.
        flushVideoQueue().catch(() => {})
        setRecorded(null)
        onLineSaved?.(recorded.duration)
        onBack()
        return
      }
      setRecorded(null)
      setJustSaved(true)
      // The clean's screen can take over (a Finished video asks for the stay
      // rating right then): this screen closes, and the upload carries on
      // from the queue, as it does for a line clip.
      if (onSaved?.(videoType)) {
        flushVideoQueue().catch(() => {})
        return
      }
      await loadList()
      flushVideoQueue().catch(() => {}).finally(() => { loadList().catch(() => {}) })
    } catch (e: any) {
      Alert.alert(t('walkthrough_failed'), e?.message ? String(e.message) : '')
    } finally {
      setSaving(false)
    }
  }

  function retake() {
    const uri = recorded?.uri
    setRecorded(null)
    if (uri) FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {})
  }

  async function retry() {
    setRetrying(true)
    try { await flushVideoQueue({ force: true }) } catch { /* list shows the state */ }
    await loadList().catch(() => {})
    setRetrying(false)
  }

  function goBack() {
    if (recording) return
    if (!recorded) { onBack(); return }
    Alert.alert(t('walkthrough_discard_confirm'), '', [
      { text: t('cancel'), style: 'cancel' },
      { text: t('walkthrough_discard'), style: 'destructive', onPress: () => { retake(); onBack() } },
    ])
  }

  const header = (
    <View style={styles.header}>
      <TouchableOpacity onPress={goBack} style={styles.backBtn} disabled={recording}>
        <Text style={[styles.backText, recording && { opacity: 0.35 }]}>← {t('back')}</Text>
      </TouchableOpacity>
      <Text style={styles.headerTitle}>🎥 {t(line ? 'line_video_title' : 'walkthrough_title')}</Text>
      <View style={{ width: 60 }} />
    </View>
  )

  if (perm !== 'granted') {
    return (
      <SafeAreaView style={styles.container} edges={['top']}>
        {header}
        <View style={styles.center}>
          {perm === 'checking' ? <ActivityIndicator color={GOLD} /> : (
            <>
              <Text style={styles.permText}>{t('walkthrough_camera_needed')}</Text>
              <TouchableOpacity style={styles.primaryBtn}
                onPress={() => { ensureCamera().then(s => setPerm(s === 'granted' ? 'granted' : 'denied')).catch(() => {}) }}>
                <Text style={styles.primaryBtnText}>{t('walkthrough_allow_camera')}</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      </SafeAreaView>
    )
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {header}
      <View style={styles.jobInfo}>
        <Text style={styles.jobName}>{addr?.nickname || client?.full_name || addr?.street}</Text>
        {!!addr?.street && <Text style={styles.jobAddr}>{addr.street}{addr?.city ? `, ${addr.city}` : ''}</Text>}
        {!!line && <Text style={styles.lineLabel}>{line.label}</Text>}
      </View>

      {!line && <View style={styles.typeRow}>
        {walkthroughTypes(inspection).map(tp => (
          <TouchableOpacity key={tp} disabled={recording || !!recorded} onPress={() => { typeSettled.current = true; setVideoType(tp) }}
            style={[styles.typeBtn, videoType === tp && styles.typeBtnOn, (recording || !!recorded) && videoType !== tp && { opacity: 0.4 }]}>
            <Text style={[styles.typeBtnText, videoType === tp && styles.typeBtnTextOn]} numberOfLines={1}>{typeLabel(tp)}</Text>
          </TouchableOpacity>
        ))}
      </View>}

      {!line && videoType === 'before' && hasArrival === false && job.status !== 'completed' && !recording && !recorded
        && arrivalIsLate({ started, startedAt: cleanStartedAt, now: Date.now() }) && (
        <Text style={styles.lateNote}>{t('walkthrough_arrival_late')}</Text>
      )}

      {/* Who sees what an inspector films (CKS 2026-12-09). */}
      {inspection && !recording && !recorded && <Text style={styles.inspNote}>{t('insp_video_note')}</Text>}

      <View style={styles.cameraWrap}>
        <CameraView
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          facing="back"
          mode={mode}
          mute
          videoQuality="720p"
          videoBitrate={WALKTHROUGH_BITRATE}
          responsiveOrientationWhenOrientationLocked
          onCameraReady={() => { if (mode === 'picture') setMode('video') }}
          onMountError={e => Alert.alert(t('walkthrough_failed'), e?.message || '')}
        />
        {recording && (
          <View style={styles.recBadge}>
            <View style={styles.recDot} />
            <Text style={styles.recText}>
              {fmtClock(elapsed)} · {ti(t('walkthrough_time_left'), { time: fmtClock(maxSeconds - elapsed) })}
            </Text>
          </View>
        )}
        {recorded ? (
          <View style={styles.reviewOverlay}>
            <Text style={styles.reviewTitle}>{ti(t('walkthrough_recorded'), { time: fmtClock(recorded.duration) })}</Text>
            <Text style={styles.reviewSub}>{line ? line.label : typeLabel(videoType)}</Text>
            {!line && owed.includes(videoType) && recorded.duration < WALKTHROUGH_MIN_SECONDS && (
              <Text style={styles.reviewWarn}>{t('walkthrough_too_short')}</Text>
            )}
            {lineTooShort && <Text style={styles.reviewWarn}>{t('line_video_too_short')}</Text>}
            <View style={styles.reviewBtns}>
              <TouchableOpacity style={styles.secondaryBtn} onPress={retake} disabled={saving}>
                <Text style={styles.secondaryBtnText}>{t('walkthrough_retake')}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.primaryBtn, { flex: 1 }, lineTooShort && { opacity: 0.4 }]} onPress={save} disabled={saving || lineTooShort}>
                {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>{t('walkthrough_save')}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <View style={styles.controls}>
            <TouchableOpacity
              onPress={recording ? stopRecording : startRecording}
              disabled={!recording && !videoReady}
              style={[styles.recBtn, !recording && !videoReady && { opacity: 0.4 }]}
              accessibilityRole="button"
              accessibilityLabel={recording ? t('walkthrough_stop') : t('walkthrough_record')}>
              <View style={recording ? styles.stopSquare : styles.recCircle} />
            </TouchableOpacity>
            <Text style={styles.recLabel}>{recording ? t('walkthrough_stop') : t('walkthrough_record')}</Text>
          </View>
        )}
      </View>

      {!recording && (
        <ScrollView style={styles.list} contentContainerStyle={{ padding: 14, paddingBottom: 28 }}>
          <Text style={styles.intro}>{t(line ? 'line_video_intro' : 'walkthrough_intro')}</Text>
          {justSaved && <Text style={styles.savedNote}>✓ {t('walkthrough_saved_note')}</Text>}
          <Text style={styles.listTitle}>{t(inspection ? 'insp_video_list_title' : 'walkthrough_list_title')}</Text>
          {rows.length === 0 ? (
            <Text style={styles.empty}>{t(inspection ? 'insp_video_none' : 'walkthrough_none')}</Text>
          ) : rows.map(r => (
            <View key={r.key} style={[styles.row, rowTrouble(r) && styles.rowFailing]}>
              <Text style={styles.rowIcon}>{r.state === 'uploaded' ? '✅' : rowTrouble(r) ? '⚠️' : '⏳'}</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {typeLabel(r.video_type)}{r.duration_seconds != null ? ` · ${fmtClock(r.duration_seconds)}` : ''}
                </Text>
                <Text style={[styles.rowSub, rowTrouble(r) && { color: '#B91C1C' }]} numberOfLines={3}>
                  {r.state === 'uploaded' ? t('walkthrough_status_uploaded')
                    : r.state === 'failing' ? `${t('walkthrough_status_rejected')}${r.lastError ? ` (${r.lastError})` : ''}`
                    : r.state === 'gone' ? t('walkthrough_status_gone')
                    : r.state === 'stuck' ? `${t('walkthrough_status_stuck')}${r.lastError ? ` (${r.lastError})` : ''}`
                    : r.paused ? t('walkthrough_status_paused')
                    : r.sent_bytes && r.size_bytes ? ti(t('walkthrough_status_sending'), { sent: (r.sent_bytes / 1_048_576).toFixed(1), total: (r.size_bytes / 1_048_576).toFixed(1) })
                    : `${t('walkthrough_status_waiting')}${r.size_bytes ? ` · ${fmtMb(r.size_bytes)}` : ''}`}
                </Text>
              </View>
            </View>
          ))}
          {hasWaiting && (
            <TouchableOpacity style={styles.retryBtn} onPress={retry} disabled={retrying}>
              {retrying ? <ActivityIndicator color={NAVY} /> : <Text style={styles.retryText}>↻ {t('walkthrough_retry')}</Text>}
            </TouchableOpacity>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8F9FA' },
  header: { backgroundColor: NAVY, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 },
  backBtn: { padding: 4 },
  backText: { color: GOLD, fontSize: 14, fontWeight: '600' },
  headerTitle: { color: '#fff', fontSize: 16, fontWeight: '700' },
  jobInfo: { backgroundColor: NAVY, paddingHorizontal: 16, paddingBottom: 12 },
  jobName: { color: '#fff', fontSize: 16, fontWeight: '700' },
  jobAddr: { color: 'rgba(255,255,255,0.5)', fontSize: 12, marginTop: 2 },
  lineLabel: { color: GOLD, fontSize: 13, fontWeight: '700', marginTop: 6 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 16 },
  permText: { fontSize: 15, color: '#374151', textAlign: 'center', lineHeight: 21 },
  typeRow: { flexDirection: 'row', gap: 8, padding: 10, backgroundColor: NAVY },
  lateNote: { color: '#FCD34D', fontSize: 13, fontWeight: '700', paddingHorizontal: 12, paddingBottom: 10, backgroundColor: NAVY },
  inspNote: { color: 'rgba(255,255,255,0.85)', fontSize: 12.5, fontWeight: '600', lineHeight: 17, paddingHorizontal: 12, paddingBottom: 10, backgroundColor: NAVY },
  typeBtn: { flex: 1, paddingVertical: 9, paddingHorizontal: 8, borderRadius: 20, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.25)', alignItems: 'center' },
  typeBtnOn: { backgroundColor: GOLD, borderColor: GOLD },
  typeBtnText: { fontSize: 12.5, fontWeight: '700', color: 'rgba(255,255,255,0.8)' },
  typeBtnTextOn: { color: NAVY },
  cameraWrap: { flex: 1, backgroundColor: '#000', overflow: 'hidden' },
  recBadge: { position: 'absolute', top: 12, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16 },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#EF4444' },
  recText: { color: '#fff', fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  controls: { position: 'absolute', bottom: 18, left: 0, right: 0, alignItems: 'center' },
  recBtn: { width: 76, height: 76, borderRadius: 38, borderWidth: 5, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.25)' },
  recCircle: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#EF4444' },
  stopSquare: { width: 30, height: 30, borderRadius: 6, backgroundColor: '#EF4444' },
  recLabel: { color: '#fff', fontSize: 13, fontWeight: '700', marginTop: 6, textShadowColor: 'rgba(0,0,0,0.6)', textShadowRadius: 4 },
  reviewOverlay: { position: 'absolute', left: 0, right: 0, bottom: 0, top: 0, backgroundColor: 'rgba(15,23,42,0.92)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  reviewTitle: { color: '#fff', fontSize: 20, fontWeight: '800' },
  reviewSub: { color: 'rgba(255,255,255,0.7)', fontSize: 13, marginTop: 4, marginBottom: 20 },
  reviewWarn: { color: '#FCD34D', fontSize: 13, fontWeight: '700', textAlign: 'center', marginTop: -8, marginBottom: 16, paddingHorizontal: 16 },
  reviewBtns: { flexDirection: 'row', gap: 10, alignSelf: 'stretch' },
  primaryBtn: { backgroundColor: GOLD, paddingVertical: 13, paddingHorizontal: 18, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { color: NAVY, fontSize: 15, fontWeight: '800' },
  secondaryBtn: { paddingVertical: 13, paddingHorizontal: 18, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.4)', alignItems: 'center' },
  secondaryBtnText: { color: '#fff', fontSize: 15, fontWeight: '700' },
  list: { maxHeight: 250, backgroundColor: '#F8F9FA' },
  intro: { fontSize: 12.5, color: '#4B5563', lineHeight: 18, marginBottom: 10 },
  savedNote: { fontSize: 12.5, color: '#065F46', backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', borderRadius: 9, padding: 10, marginBottom: 10, lineHeight: 18 },
  listTitle: { fontSize: 11, fontWeight: '800', color: '#9CA3AF', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  empty: { fontSize: 13, color: '#6B7280' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: '#E5E7EB', padding: 10, marginBottom: 6 },
  rowFailing: { borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' },
  rowIcon: { fontSize: 16 },
  rowTitle: { fontSize: 13, fontWeight: '700', color: '#111827' },
  rowSub: { fontSize: 11.5, color: '#6B7280', marginTop: 1 },
  retryBtn: { marginTop: 6, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: '#E5E7EB', backgroundColor: '#fff', alignItems: 'center' },
  retryText: { fontSize: 13, fontWeight: '700', color: NAVY },
})
