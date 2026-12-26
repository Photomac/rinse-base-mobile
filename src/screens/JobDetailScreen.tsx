import React, { useState, useEffect, useRef, useCallback } from 'react'
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, TextInput, Alert, Linking, ActivityIndicator, Modal, Image } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as ImagePicker from 'expo-image-picker'
import { noteAtRisk } from '../lib/issueNoteGuard'
import { ensureCameraCapture } from '../lib/permissions'
import { supabase } from '../lib/supabase'
// Job times render in the tenant's zone, not the phone's — src/lib/timezone.ts.
import { clockOf, dayKey, fmtStayTimeAt, fmtTimeAt, fmtTimeRangeAt, zoneTag } from '../lib/timezone'
import { fmtWallTime, type NextArrival } from '../lib/nextArrival'
import { JobPhotosScreen } from './JobPhotosScreen'
import { WalkthroughScreen } from './WalkthroughScreen'
import { JobInventoryScreen } from './JobInventoryScreen'
import { LaundryRunScreen } from './LaundryRunScreen'
import { JobInspectionScreen } from './JobInspectionScreen'
import { WalkthroughChecklist } from '../components/WalkthroughChecklist'
import { MessagesScreen } from './MessagesScreen'
import { StayRatingCard, StayAskModal, useStayRating } from '../components/StayRatingCard'
import { asksAtComplete, asksAfterVideo, lowPickUnsaved, arrivalStep } from '../lib/stayAsk'
import { stayAskedBefore, rememberStayAsked } from '../lib/stayRating'
import { PhotoViewer } from '../components/PhotoViewer'
import { ShotThumb } from '../components/ShotThumb'
import { ClockInOfficeCard } from '../components/ClockInOfficeCard'
import { StagingPhotoGroups, stagingViewerPhotos } from '../components/StagingPhotoGroups'
import type { StagingPhotoRow } from '../lib/stagingRooms'
import { IncidentReportCard } from '../components/IncidentReportCard'
import { uploadImageToJobPhotos } from '../lib/chatAttachments'
import { InspectionResultCard } from '../components/InspectionResultCard'
import { CarriedLinesCard } from '../components/CarriedLinesCard'
import { ArrivalPrepCard } from '../components/ArrivalPrepCard'
import { PickupBagsCard } from '../components/PickupBagsCard'
import { isLaundryPickup } from '../lib/pickupBags'
import { CrewNoteBanner, CrewNoteModal } from '../components/CrewNoteModal'
import { CheckFirstCard, CheckFirstModal, type CheckFirstView } from '../components/CheckFirst'
import { JobClock } from '../components/JobClock'
import { jobClockMs, readPausedSeconds } from '../lib/jobTimer'
import { useLang } from '../contexts/LangContext'
import { useMachineTranslation } from '../lib/machineTranslate'
import { ti, localeFor } from '../lib/i18n'
import { bagLine } from '../lib/laundryBags'
import { isLinenHome, showsLaundryCard } from '../lib/laundryCard'
import { PAUSE_REASONS, pauseReasonLabel } from '../lib/pauseReason'
import { CANT_FINISH_PAUSE_NOTE, UNFINISHED_REASONS, canMarkUnfinished, finishingAt, isPausedClean, pausedText } from '../lib/unfinishedReason'
import { groupRooms, leftToDo, roomState } from '../lib/leftToDo'
import { asksForPhoto, countedLines, countsTowardDone, isTraineeLine } from '../lib/traineeLines'
import { captureRequiredPhoto, captureCheckFirstPhoto } from '../lib/requiredPhotoCapture'

import { SLATE_DARK, GOLD, TEXT_MUTED } from '../lib/theme'
import { currencySymbol } from '../lib/money'
import { startLocationTracking, maybeStopLocationTracking } from '../lib/locationTracker'
import { linkAnswering } from '../lib/netFetch'
import { getPendingArrival, clearPendingArrival, quickGpsStamp, ownTimeOnOtherCleans } from '../lib/arrivalGeofence'
import { backdateFloor } from '../lib/arrivalRules'
import { punchStamp } from '../lib/punchStamp'
import { clockInFields, fmtClockInDistance, notCheckedRole, type ClockInDecision } from '../lib/clockInGate'
import { checkClockIn, clockInRule, clockInSite, recordRefusal } from '../lib/clockInLocation'
import { passNeedsLocation } from '../lib/needsLocation'
import { flushQueue, pendingStatus, PendingStatus, onPhotoQueueChange, photoQueueActive, photosOnPhone, photosOnTheWay, queuedShots, photosLandedHere } from '../lib/photoQueue'
import { shotsShown, withoutShot, withShotStates, type RoomShot, type ShotState } from '../lib/roomShots'
import { completeWhileUploading, type WhileUploading } from '../lib/photoBlockers'
import { readHoldAnswer, whoHasThePhotos, type HoldAnswer } from '../lib/photosOnTheWay'
import { cachedRead, readSoon, readCacheEntry, type CacheRead } from '../lib/dataCache'
import { afterPhotoMissingNow } from '../lib/afterPhotoOffline'
import { noteCachedJobs } from '../lib/cachePrune'
import { mapsUrl, withPropertyLocation, type MapsAddress } from '../lib/mapsLink'
// Every cached read here is built in lib/jobReads, shared with the offline day
// pack (lib/offlinePrefetch) so what it saves is exactly what this screen reads.
import { crewClockRead, checkFirstStartRead, videosOwedRead, stayAtArrivalTenantRead, cleanStartNeedsDayRead, dashShiftRead, inventoryItemsRead, afterPhotoTenantRead, itemPhotosRead, inspectionVideosTenantRead } from '../lib/jobReads'
import { inspectionVideosOn, inspectionFiledReadOnly, INSPECTION_DEFAULT_TYPE } from '../lib/inspectionVideos'
import { dayNeededFirst, dayRunningFrom } from '../lib/timeFix'
import { videosInBlockers, videosInRefusal, videosFromOwedRows, videosStillOwed, arrivalOnClean } from '../lib/videosOwed'
import { queuedJobVideos, announceVideos, flushVideoQueue, type WalkthroughType, type QueuedJobVideo } from '../lib/videoQueue'
import {
  lineClipStates, lineClipOnPhone, videoLinesInBlockers, videoLinesInRefusal, videoLinesMissing,
  LINE_CLIP_MIN_SECONDS, type LineClipState, type VideoLineBlocker,
} from '../lib/lineVideos'
import { questionType, normaliseAnswer, answerWrite, requiredItemBullets, ANSWER_MAX } from '../lib/lineAnswers'
import { checklistCard, type ChecklistView } from '../lib/checklistCard'
import { stopDetails } from '../lib/stopDetails'
import { isDepartureCheck as departureCheckOf } from '../lib/departureCheck'
import { checkFirstCard } from '../lib/checkFirstCard'
import { timeTracker } from '../lib/timeTracker'
import { stopInfo } from '../lib/stopInfo'
import { requiredPhotoCount, type PhotoCount } from '../lib/requiredPhotoCount'
import { ackRow, clockInNote, crewNoteText, recordAck, type CrewNoteJob } from '../lib/crewNote'
import { crewClockFor, type CrewClock, type CrewClockEntry } from '../lib/crewClock'
import { writeThrough, overlayPending, flushOutbox, uuid4 } from '../lib/outbox'
import {
  firstClockIn, startedAt, localBlockers, tickRow, seenRow, TICK_CONFLICT, SEEN_CONFLICT,
  type CheckFirstLine, type CheckFirstTick,
} from '../lib/checkFirst'
import { isMyJob, notAssignedHere, isOfficeRole, type Roster } from '../lib/jobScope'
import { placeLabel, hiddenAddressText, hiddenAddressLabel } from '../lib/crewScope'
import { isRepairVisit, returnVisitValues, notesWithoutPhotoLinks, isLookAndQuoteNotes } from '../lib/repairVisit'
import { RepairVisitPhotos } from '../components/RepairVisitPhotos'
import { RepairQuoteCard } from '../components/RepairQuoteCard'
import { CLIENT_NOTE_MAX, clientNoteValues, takesClientNote } from '../lib/clientNote'
import { OFFICE_NOTE_MAX, hasPortalLink, officeNoteRow, officeNoteText, sendsToOffice, sortSent, type SentOfficeNote } from '../lib/crewOfficeNotes'
import { canEditClean, cleanStarted } from '../lib/officeEdit'
import { finishedCleanReadOnly, walkthroughDefault } from '../lib/finishedClean'
import { showLeadTag } from '../lib/crewNames'
import { CrewAnswerCard } from '../components/CrewAnswerCard'
import { ArrivalPill, B2B_COLORS } from '../components/B2BPill'
import { arrivalDayCheckin } from '../lib/cleanKind'
import { OfficeEditSheet, type EditedPatch } from '../components/OfficeEditSheet'
import { calendarSource, calendarSourceLine, type CalendarSource } from '../lib/calendarMade'
const TEAL = GOLD
const NAVY = SLATE_DARK

// The line under a required shot that says where it stands (lib/roomShots), so
// nobody retakes a shot that is already kept.
const SHOT_MARK: Record<ShotState, { key: 'shot_state_saved' | 'shot_state_uploading' | 'shot_state_waiting' | 'shot_state_failed'; color: string }> = {
  saved: { key: 'shot_state_saved', color: '#059669' },
  uploading: { key: 'shot_state_uploading', color: '#B45309' },
  waiting: { key: 'shot_state_waiting', color: '#B45309' },
  failed: { key: 'shot_state_failed', color: '#DC2626' },
}

// Status writes only ever move a job FORWARD. A start or "On my way" can sit in
// the offline outbox, and writeThrough queues every write behind an older stuck
// one, so it can land minutes after the job was finished. Unfiltered, that
// replay can pull a finished job back to in progress. CKS #1083, 2026-09-30:
// the filed inspection closed it at 21:08:18, a crew-app status write (most
// likely a queued start) reopened it 0.2 s later, and the inspector then got a
// "you left the property" push every few minutes for two hours. Filtered, a
// late replay matches no row and changes nothing.
const STARTABLE = ['pending_approval', 'scheduled', 'en_route', 'in_progress']
// The room text of a line the office added to this one clean (rinse-base-app
// src/lib/extraTasks.ts EXTRA_TASKS_ROOM). Keep the two in step.
const EXTRA_TASKS_ROOM = 'Extra tasks'
const EN_ROUTE_FROM = ['pending_approval', 'scheduled', 'en_route']

// Laundry on a regular clean: where did the bags go? Four destinations, each
// with its own per-bag rate on the tenant (take home / washed on-site /
// dropped at office / dropped at laundromat) — covers Elle's split and any
// other shop's. Writes the same laundry_runs row a laundromat task uses
// (keyed by this job), so payroll's bonus math and the laundry reports pick
// it up with zero extra plumbing. Rendered when the tenant pays a bonus for at
// least one destination (user._laundryBonus > 0), or at a home whose linen the
// company does, so bags dropped at the office reach the Linen board's dirty
// shelf with no bonus set, unless the company turned that off
// (user._crewLogLaundry; lib/laundryCard).
const LAUNDRY_MODES = [
  { key: 'bags_taken_home' as const,    labelKey: 'laundry_bags_home' as const },
  { key: 'bags_onsite' as const,        labelKey: 'laundry_bags_onsite' as const },
  { key: 'bags_to_office' as const,     labelKey: 'laundry_bags_office' as const },
  { key: 'bags_to_laundromat' as const, labelKey: 'laundry_bags_laundromat' as const },
]
function TakeHomeLaundryCard({ job, user, bagColor, readOnly = false, paysBonus = true }: { job: any; user: any; bagColor?: string | null; readOnly?: boolean; paysBonus?: boolean }) {
  const { t } = useLang()
  const [bags, setBags] = useState<Record<string, number>>({ bags_taken_home: 0, bags_onsite: 0, bags_to_office: 0, bags_to_laundromat: 0 })
  const [rowUserId, setRowUserId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    supabase.from('laundry_runs').select('user_id, bags_taken_home, bags_onsite, bags_to_office, bags_to_laundromat').eq('job_id', job.id).maybeSingle().then(({ data }) => {
      if (data) {
        setBags({
          bags_taken_home: data.bags_taken_home ?? 0, bags_onsite: data.bags_onsite ?? 0,
          bags_to_office: data.bags_to_office ?? 0, bags_to_laundromat: data.bags_to_laundromat ?? 0,
        })
        setRowUserId(data.user_id ?? null)
      }
    })
  }, [])

  async function save() {
    setSaving(true)
    // The runner is set by whoever records the run first. A later save leaves
    // them as they are: user_id is left out, so the upsert's update doesn't
    // touch it. Re-sending the stored runner had every save re-check them, and
    // the tenant pin on laundry_runs.user_id (2026-10-05) refuses a runner who
    // has since moved to another company.
    const { error } = await supabase.from('laundry_runs').upsert({
      tenant_id: user.tenant_id,
      job_id: job.id,
      ...(rowUserId ? {} : { user_id: user.id }),
      ...bags,
    }, { onConflict: 'job_id' })
    setSaving(false)
    if (error) { Alert.alert(t('error'), error.message); return }
    setSaved(true)
    setTimeout(() => setSaved(false), 2200)
  }

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>🧺 {t('laundry_card_title')}</Text>
      <Text style={{ fontSize: 12, color: '#6B7280', marginTop: 2, marginBottom: 10 }}>{t(paysBonus ? 'laundry_card_hint' : 'laundry_card_hint_nobonus')}</Text>
      {bagColor && <Text style={{ fontSize: 12, fontWeight: '700', color: '#92400E', backgroundColor: '#FEF3C7', alignSelf: 'flex-start', paddingVertical: 3, paddingHorizontal: 8, borderRadius: 6, marginBottom: 10 }}>🧺 {bagColor}</Text>}
      {LAUNDRY_MODES.map(({ key, labelKey }) => (
        <View key={key} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <Text style={{ fontSize: 14, fontWeight: '600', color: '#374151', flex: 1, paddingRight: 8 }}>{t(labelKey)}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            {!readOnly && <TouchableOpacity onPress={() => setBags(b => ({ ...b, [key]: Math.max(0, b[key] - 1) }))}
              style={{ width: 38, height: 38, borderRadius: 10, backgroundColor: NAVY, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: '#fff', fontSize: 20, fontWeight: '800', lineHeight: 22 }}>−</Text>
            </TouchableOpacity>}
            <Text style={{ fontSize: 20, fontWeight: '900', color: bags[key] > 0 ? '#111827' : '#9CA3AF', minWidth: 30, textAlign: 'center' }}>{bags[key]}</Text>
            {!readOnly && <TouchableOpacity onPress={() => setBags(b => ({ ...b, [key]: b[key] + 1 }))}
              style={{ width: 38, height: 38, borderRadius: 10, backgroundColor: NAVY, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: '#fff', fontSize: 20, fontWeight: '800', lineHeight: 22 }}>+</Text>
            </TouchableOpacity>}
          </View>
        </View>
      ))}
      {!readOnly && <TouchableOpacity
        onPress={save} disabled={saving}
        style={{ marginTop: 4, borderRadius: 12, padding: 12, alignItems: 'center', backgroundColor: saved ? '#10B981' : TEAL }}>
        {saving
          ? <ActivityIndicator color="#fff" size="small" />
          : <Text style={{ color: '#fff', fontSize: 14, fontWeight: '800' }}>{saved ? `✓ ${t('saved')}` : t('takehome_save')}</Text>}
      </TouchableOpacity>}
    </View>
  )
}

const DEFAULT_CHECKLIST: { id: string; labelKey: 'chk_kitchen' | 'chk_bathrooms' | 'chk_floors_vacuum' | 'chk_floors_mop' | 'chk_dust' | 'chk_trash' | 'chk_beds' | 'chk_walkthrough'; room: string; title: string }[] = [
  { id: '1', labelKey: 'chk_kitchen',       room: 'Kitchen',  title: 'General clean' },
  { id: '2', labelKey: 'chk_bathrooms',     room: 'Bathroom', title: 'General clean' },
  { id: '3', labelKey: 'chk_floors_vacuum', room: 'Floors',   title: 'Vacuum/sweep' },
  { id: '4', labelKey: 'chk_floors_mop',    room: 'Floors',   title: 'Mop' },
  { id: '5', labelKey: 'chk_dust',          room: 'General',  title: 'Dust' },
  { id: '6', labelKey: 'chk_trash',         room: 'General',  title: 'Trash' },
  { id: '7', labelKey: 'chk_beds',          room: 'Bedroom',  title: 'Linens' },
  { id: '8', labelKey: 'chk_walkthrough',   room: 'General',  title: 'Walkthrough' },
]

/** `p`'s answer if it comes within `ms`, else undefined (a failure too). */
function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(undefined), ms)
    p.then(v => { clearTimeout(timer); resolve(v) }, () => { clearTimeout(timer); resolve(undefined) })
  })
}

function fmtDuration(minutes: number) {
  const h = Math.floor(minutes / 60)
  const m = Math.round(minutes % 60)
  return h > 0 ? `${h}h ${m}m` : `${m}m`
}

export function JobDetailScreen({ job, user, onBack, onStatusChange, onJobEdited }: { job: any; user: any; onBack: () => void; onStatusChange: (job: any, status: string) => void; onJobEdited?: (patch: EditedPatch) => void }) {
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [notes, setNotes] = useState('')
  // The notes this person sent the office from this clean (lib/crewOfficeNotes):
  // read back with whether the office has seen each one.
  const [sentNotes, setSentNotes] = useState<SentOfficeNote[]>([])
  const [sendingNote, setSendingNote] = useState(false)
  // A repair visit's "I need to come back": sent with Complete as
  // jobs.needs_return_visit (lib/repairVisit.ts).
  const [needsReturn, setNeedsReturn] = useState(false)
  // The note for the client: sent with Complete as jobs.guest_ready_note
  // (lib/clientNote.ts).
  const [clientNote, setClientNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [showPhotos, setShowPhotos] = useState(false)
  // The type the photo screen opens on: 'before' from the stay rating's Take
  // photos (lib/stayPhotos); otherwise its own default.
  const [photosType, setPhotosType] = useState<string | undefined>(undefined)
  // true = plain open; { roomId } = opened from a room's Restock task, the
  // supplies screen fronts that room's section.
  const [showInventory, setShowInventory] = useState<boolean | { roomId: string }>(false)
  const [showWalkthrough, setShowWalkthrough] = useState(false)
  // Opened for one video (Start's question, Complete's alert): the recorder starts on it.
  const [walkthroughFor, setWalkthroughFor] = useState<WalkthroughType | null>(null)
  // A checklist line that asks for a video clip (lib/lineVideos): the line the
  // recorder is open for, the server's clips by line, and this phone's.
  const [lineFor, setLineFor] = useState<any | null>(null)
  const [lineClipsServer, setLineClipsServer] = useState<Record<string, LineClipState>>({})
  const [queuedLineClips, setQueuedLineClips] = useState<QueuedJobVideo[]>([])
  // A question's answer while it's being typed (text, number), by line: saved
  // on blur or Done (lib/lineAnswers), and before Complete or leaving the
  // screen. The ref is the same map, current between renders.
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({})
  const answerDraftsRef = useRef<Record<string, string>>({})
  // Per-company switch (tenants.video_walkthroughs_enabled), off by default.
  const [videoEnabled, setVideoEnabled] = useState(false)
  // The company sends an inspection's videos to the property owner
  // (tenants.inspection_videos_to_owner, CKS 2026-12-09; lib/inspectionVideos):
  // read on an inspection only. Off until its read says on.
  const [inspectionVideosSwitch, setInspectionVideosSwitch] = useState(false)
  // The videos the company still needs for this clean (lib/videosOwed): the
  // server's last answer, kept for no signal.
  const [videosOwed, setVideosOwed] = useState<WalkthroughType[]>([])
  const arrivalAsked = useRef(false)
  // The company rates at arrival (tenants.stay_rating_at_arrival, CKS
  // 2026-11-17, lib/stayAsk): Start opens the recorder on Arrival and the
  // rating follows the Arrival video. Off until its read says on.
  const [rateAtArrival, setRateAtArrival] = useState(false)
  // Start opened the recorder on Arrival and no arrival video has been saved
  // from it yet: leaving it still asks for the rating.
  const arrivalGuided = useRef(false)
  const [showMessages, setShowMessages] = useState(false)
  const [showLaundry, setShowLaundry] = useState(false)
  const [showInspection, setShowInspection] = useState(false)
  // The office's "Edit time & crew" sheet (components/OfficeEditSheet).
  const [showEdit, setShowEdit] = useState(false)
  const [checklist, setChecklist] = useState(DEFAULT_CHECKLIST as any[])
  const [loadingChecklist, setLoadingChecklist] = useState(false)
  const [itemPhotos, setItemPhotos] = useState<Record<string, number>>({})
  const [activePhotoItem, setActivePhotoItem] = useState<any>(null)
  // A clean booked as the inspection service carries the walkthrough instead
  // of a cleaning list: shown by WalkthroughChecklist, not the room accordion.
  const [walkthroughJob, setWalkthroughJob] = useState(false)
  // Turnover rooms (phase 2): the checklist renders as a room accordion.
  // roomsMeta comes from property_rooms; items carry room_id/item_kind/level/
  // result from the seeded job rows. signoffs = job_room_signoffs for this job.
  const [roomsMeta, setRoomsMeta] = useState<any[]>([])
  const [signoffs, setSignoffs] = useState<Record<string, string>>({})
  // Full evidence rows (property_photo_requirements + latest shot per req) —
  // rendered inside their rooms; required-only counts derive from this.
  const [evidence, setEvidence] = useState<any[]>([])
  // The same rows for async callbacks, which must compare against the list on
  // screen now, not the one their render closed over.
  const evidenceRef = useRef<any[]>([])
  useEffect(() => { evidenceRef.current = evidence }, [evidence])
  const shotListChangeNoticed = useRef(false)
  const [openRooms, setOpenRooms] = useState<Record<string, boolean>>({})
  // Room hand-off: "Report an issue in <room>" opens the incident card (above
  // the checklist since 2026-11) with that room preset and scrolls up to it.
  const [incidentRoom, setIncidentRoom] = useState<{ id: string; name: string } | null>(null)
  const [incidentKey, setIncidentKey] = useState(0)
  const scrollRef = useRef<ScrollView>(null)
  const incidentY = useRef(0)
  function reportIssueIn(id: string, name: string) {
    setIncidentRoom({ id, name }); setIncidentKey(k => k + 1)
    setTimeout(() => scrollRef.current?.scrollTo({ y: Math.max(0, incidentY.current - 12), animated: true }), 80)
  }
  const [defaultMode, setDefaultMode] = useState<'detailed' | 'room_complete'>('detailed')
  // One per screen: the newest load wins, and a crew member's own tick is
  // never overwritten by an answer that left before it (see loadChecklist).
  const [checklistLoads] = useState(() => checklistCard({ show: showChecklist, setLoading: setLoadingChecklist }))
  const [issueForId, setIssueForId] = useState<string | null>(null)
  const [issueText, setIssueText] = useState('')
  const [viewPropertyPhoto, setViewPropertyPhoto] = useState(false)
  // The property's cover photo, held here so a new shot shows the moment it
  // saves. A cover that won't load (e.g. a blank file from the old Blob upload)
  // falls back to the take-photo button, so crew can replace it.
  const [propertyPhotoUrl, setPropertyPhotoUrl] = useState<string | null>((job.client_addresses as any)?.photo_url ?? null)
  const [propertyPhotoBroken, setPropertyPhotoBroken] = useState(false)
  const [propertyPhotoBusy, setPropertyPhotoBusy] = useState(false)

  // Required property shots, surfaced BEFORE the work instead of at completion.
  // These live in property_photo_requirements and were previously visible only
  // inside the Photos screen — so a crew member could clean for three hours and
  // first hear about 19 required photos when they pressed Complete, by which
  // point they had left. Counted here so the button can carry the obligation
  // the whole time. Zero unless the tenant actually enforces (the rows are
  // auto-seeded into every STR property, so an unenforced count is noise).
  const [reqTotal, setReqTotal] = useState(0)
  const [reqDone, setReqDone] = useState(0)
  const [reqAnnounced, setReqAnnounced] = useState(false)
  // Exactly which requirements this job owes, straight from the DB
  // (job_required_photo_ids): frozen at the crew's clock-in AND excluding rooms
  // the owner archived. Recomputing either rule on the phone is what let the
  // archived-room bug hide — the gate said one thing, this screen said another,
  // and crews were asked for photos of rooms this screen will not even render.
  // null = unknown (RPC error, or an older DB) and everything counts, fail-open.
  const [owedReqs, setOwedReqs] = useState<Set<string> | null>(null)
  // The counter's loads (lib/requiredPhotoCount): cached reads in one round,
  // the saved copy within a few seconds on a weak signal.
  const [photoCount] = useState(() => requiredPhotoCount({ show: showPhotoCount }))

  // Time tracking
  const [timeEntries, setTimeEntries] = useState<any[]>([])
  const [activeEntry, setActiveEntry] = useState<any>(null)
  const [isPaused, setIsPaused] = useState(false)
  const [elapsedMinutes, setElapsedMinutes] = useState(0)
  // Day shift: when this job started (jobs.started_at), for its running clock.
  const [jobStartAt, setJobStartAt] = useState<string | null>(job.started_at ?? null)
  const [showPauseModal, setShowPauseModal] = useState(false)
  const [pauseReason, setPauseReason] = useState('')
  // "Can't finish today" (CKS 11/16, lib/unfinishedReason): when this clean was
  // paused (jobs.unfinished_at, read on its own below: null with no signal or
  // before the server has the column), and the ask's answers.
  const [unfinishedAt, setUnfinishedAt] = useState<string | null>(job.unfinished_at ?? null)
  // Why it was paused and the note left for whoever picks it back up
  // (unfinished_clean_handover, CKS 11/18): null until read, or with no signal,
  // or before the server has the function.
  const [handover, setHandover] = useState<{ source?: string; reason?: string | null; note?: string | null; marked_by?: string | null } | null>(null)
  const [showCantFinish, setShowCantFinish] = useState(false)
  const [cantReason, setCantReason] = useState('')
  const [cantNote, setCantNote] = useState('')
  const [propMeta, setPropMeta] = useState<{ bedrooms: number | null; bathrooms: number | null; sqft: number | null; beds?: number | null; sleeps?: number | null; crew_notes?: string | null; lockbox_code?: string | null; wifi_name?: string | null; wifi_password?: string | null; arrival_instructions?: string | null } & MapsAddress | null>(null)
  const [accessCode, setAccessCode] = useState<string | null>(null)
  const timerRef = useRef<any>(null)
  // What the clock-in location check decided, for the punch that follows it.
  const clockInGate = useRef<ClockInDecision | null>(null)
  // The tracker's loads and this screen's punches (lib/timeTracker): the
  // saved copy within a few seconds on a weak signal, and never a copy that
  // predates a punch made here.
  const [tracker] = useState(() => timeTracker({ show: showTimeEntries }))

  // Listed, shootable, but not outstanding for THIS clean — added after the
  // crew clocked in, or on a room the owner archived.
  const notOwed = (reqId: string, required: boolean) =>
    !!owedReqs && required && !owedReqs.has(reqId)

  const { t, lang } = useLang()
  const locale = localeFor(lang)

  // This person's notes for the office on this clean, with the office's seen
  // mark (the table returns only their own to the crew; the author filter keeps
  // an office person's view to theirs too). Queued ones still on the phone are
  // overlaid. A database without the table, or any failure, shows none.
  const loadSentNotes = useCallback(async () => {
    if (!job?.id || !sendsToOffice(job) || !user?.id) return
    const { data, error } = await supabase.from('crew_office_notes')
      .select('id, note, created_at, seen_at')
      .eq('job_id', job.id).eq('author_id', user.id)
      .order('created_at', { ascending: false }).limit(50)
    const rows = await overlayPending('crew_office_notes', error ? [] : (data ?? []),
      (v) => v.job_id === job.id && v.author_id === user.id)
    setSentNotes(sortSent(rows.map((r: any) => ({ id: r.id, note: r.note, created_at: r.created_at ?? null, seen_at: r.seen_at ?? null }))))
  }, [job?.id, job?.job_type, user?.id])
  useEffect(() => { void loadSentNotes() }, [loadSentNotes])
  const addr = job.client_addresses as any
  // Access info comes from loadPropMeta's own read of the property, not the
  // job the list screen handed us: no list query selects arrival_instructions
  // (and Schedule doesn't select lockbox_code), so reading them off `addr`
  // left them blank depending on which screen the crew came from.
  const lockboxCode: string | null = (propMeta?.lockbox_code ?? addr?.lockbox_code)?.trim() || null
  // The home's WiFi, next to the door code (CKS, 2026-10-19): only loadPropMeta's
  // read has it, and the day pack saves that read for dead zones. Shown exactly
  // as stored, never run through tx(): a translated password is a wrong one.
  const wifiName: string | null = propMeta?.wifi_name?.trim() ? propMeta.wifi_name : null
  const wifiPassword: string | null = propMeta?.wifi_password?.trim() ? propMeta.wifi_password : null
  const arrivalInstructions: string | null = (propMeta?.arrival_instructions ?? addr?.arrival_instructions)?.trim() || null
  const client = job.clients as any
  // Laundry + "how did the guests leave it" are STR/PM turnover features — a
  // residential client's clean hides both. client_type isn't in every list
  // payload, so loadPropMeta backfills it from the job's client.
  const [clientType, setClientType] = useState<string | null>(client?.client_type ?? null)
  const isResidential = clientType === 'residential'
  // One-tap "all laundry done on-site" flag — the lightweight cousin of the
  // bag-count card; payroll counts it per crew per period for on-site bonuses.
  const [laundryDoneOnsite, setLaundryDoneOnsite] = useState<boolean>(!!job.laundry_done_onsite)
  // Owner-uploaded staging/reference photos (how the property should look when
  // done) — crew view them here; tap to open the fullscreen viewer.
  const [stagingPhotos, setStagingPhotos] = useState<StagingPhotoRow[]>([])
  const [stagingViewerIndex, setStagingViewerIndex] = useState<number | null>(null)
  // Pet flag — crew mark a clean as having pets → the property's pet_fee lands on
  // this clean's invoice (createJobInvoice / auto-invoice read jobs.pet_fee_applied).
  const [petFeeApplied, setPetFeeApplied] = useState<boolean>(!!job.pet_fee_applied)
  const [petFriendly, setPetFriendly] = useState<boolean>(false)
  const [petFee, setPetFee] = useState<number>(0)
  // Operto-parity turnover strip: checkout / next check-in / window live on the
  // job row (sync-ical keeps them fresh on drift); bag color lives on the property.
  const [turnover, setTurnover] = useState<{ checkout: string | null; checkin: string | null; window: number | null; urgency: string | null } | null>(null)
  // The clean's own check-in and window, read fresh, for the arrival-day pill:
  // a clean made by hand has no checkout, so `turnover` above stays empty.
  const [stayFacts, setStayFacts] = useState<{ checkin: string | null; window: number | null } | null>(null)
  const arrivalJob = { ...job, window_minutes: stayFacts ? stayFacts.window : job.window_minutes, checkin_time: stayFacts ? stayFacts.checkin : job.checkin_time }
  const arrivalShown = !!arrivalDayCheckin(arrivalJob, iso => dayKey(iso, clockOf(job.client_addresses)))
  const [guestCount, setGuestCount] = useState<number | null>(null)
  // Where the booking behind this clean came from (lib/calendarMade); null = the office made it.
  const [calSource, setCalSource] = useState<CalendarSource | null>(null)
  const [nextArrival, setNextArrival] = useState<NextArrival | null>(null)
  // Pets the PMS says are on the stay (property_reservations.pet_count). null =
  // the source didn't say — iCal never does.
  const [bookedPets, setBookedPets] = useState<number | null>(null)
  // Everyone working this job (lead first) — crew see who they're working with.
  const [crewOnJob, setCrewOnJob] = useState<{ id: string; name: string; isLead: boolean }[]>([])
  // Who the server lists on this clean (job_assignments.user_id), and whether
  // that answer is live or this phone's saved copy. null until the read answers.
  const [roster, setRoster] = useState<Roster | null>(null)
  // The server refused this person's clock-in here as not on the clean (42501).
  const [refusedHere, setRefusedHere] = useState(false)
  // Everyone's punches on this job, for the on-the-clock status beside each
  // name. null until read — no status is better than a wrong "not clocked in".
  const [crewClockRows, setCrewClockRows] = useState<CrewClockEntry[] | null>(null)
  // Owner/manager opening a clean they are NOT on the crew of: the Clock In
  // button asks whose hours it is recording instead of silently clocking the
  // owner in. Pay follows the time entry's user_id, so an owner tapping Clock
  // In "for" a cleaner used to put the cleaner's pay on the owner's payroll
  // line (Cleanfix Squad, 2026-08/09 — explained three times, never stuck,
  // because the button on screen kept saying otherwise).
  const [recordForOpen, setRecordForOpen] = useState(false)
  const [bagColor, setBagColor] = useState<string | null>(null)
  const [bagCount, setBagCount] = useState<number | null>(null)
  // The company does this home's linen (lib/laundryCard): the Laundry card
  // shows here even when it pays no laundry bonus.
  const [linenHome, setLinenHome] = useState(false)
  // The job's extras, its crew and the property's notes (lib/stopDetails):
  // read at once, each saved copy within a few seconds on a weak signal, the
  // live answer replacing it when it comes.
  // Leads only (address_lead_notes): owner closet codes and the like. The
  // server hands them to lead cleaners and the office only; anyone else gets
  // null and sees no row. Shown exactly as stored, never through tx(), like
  // the WiFi: a translated code is a wrong one.
  const [leadNotes, setLeadNotes] = useState<string | null>(null)
  const [details] = useState(() => stopDetails({ job: showJobMeta, crew: showCrew, roster: setRoster, property: showPropMeta, leadNotes: setLeadNotes }))
  // Crew see the property, not the homeowner — client names are for admins.
  const isAdminRole = ['owner', 'admin', 'manager', 'dispatcher'].includes(user.role)
  // A crew clean the server sends with no property (crew read scope on,
  // outside yesterday → +30 days) says why (lib/crewScope).
  const propLabel = placeLabel(job, isAdminRole, hiddenAddressText(t))
  // Desk staff on somebody else's clean. An admin who IS on the roster is just
  // crew here and keeps the normal self-clock-in path.
  const recordsForOthers = isAdminRole && crewOnJob.length > 0 && !crewOnJob.some(c => c.id === user.id)
  // A finished clean is the crew's to read, the office's to change (CKS,
  // 2026-10-28: the inspection push opens it, and a stray tap changed it).
  const readOnly = finishedCleanReadOnly(user.role, job)
  // "Maria · " prefix for a time entry that isn't the viewer's own.
  function entryOwnerLabel(entry: any): string {
    if (!entry || entry.user_id === user.id) return ''
    const name = entry.users?.full_name || crewOnJob.find(c => c.id === entry.user_id)?.name
    return name ? `${name} · ` : ''
  }
  // Dispatcher-suggested driving order → "Stop k of M" for this crew's day.
  const [routeStop, setRouteStop] = useState<{ k: number; m: number } | null>(null)
  // The office's note for this clean (jobs.crew_note) and the wordings this
  // person has confirmed, from the server and from this device. See lib/crewNote.ts.
  const [crewNote, setCrewNote] = useState<CrewNoteJob | null>(null)
  const [ackedNotes, setAckedNotes] = useState<string[]>([])
  // The open "Before you start" window. `then` is the start it interrupted, run
  // after "Got it"; null = asked on a clean already under way (no "Not yet").
  const [notePrompt, setNotePrompt] = useState<{ then: (() => void) | null } | null>(null)
  // When "Got it" last closed that window (the Check first window waits for it to go).
  const noteClosedAt = useRef(0)
  // The office's note and "Got it"s, who arrives next, Stop k of M and the
  // video switch (lib/stopInfo): read at once, each saved copy within a few
  // seconds on a weak signal, the live answer replacing it when it comes.
  const [info] = useState(() => stopInfo({
    note: setCrewNote, acks: setAckedNotes, nextArrival: setNextArrival, routeStop: setRouteStop, video: setVideoEnabled,
  }))
  // "Check first" (lib/checkFirst.ts): the property's own list, ticked on every
  // clean there. null = nothing to show: no lines, not a clean, or no answer.
  const [checkFirst, setCheckFirst] = useState<CheckFirstView | null>(null)
  // The Check first window at Start; `then` is the start it holds.
  const [cfPrompt, setCfPrompt] = useState<{ then: () => void | Promise<void> } | null>(null)
  const [cfBusy, setCfBusy] = useState<string | null>(null)
  // The property has lines: photo events reload the card (none: no extra reads).
  const cfHasLines = useRef(false)
  // The card's loads (lib/checkFirstCard): the newest wins, and one that began
  // before the crew's last tick or line photo doesn't overwrite it.
  const [cfCard] = useState(() => checkFirstCard({ show: v => { cfHasLines.current = !!v; setCheckFirst(v) } }))
  const cfY = useRef(0)
  // Laundry-run task: internal shell property, no checklist/photos/supplies —
  // the cash + bags reconciliation form replaces them.
  const isLaundry = job.job_type === 'laundry_run'
  // A quality inspection (Ch.7 §7.8) — a separate visit that verifies somebody
  // else's clean. It is an `isTask` job (no checklist, no supplies, no incident
  // report) but it KEEPS photos: §7.10 makes photographic evidence part of the
  // layer, and it is the only job type with an inspection form. Same tab set the
  // web JobPanel gives it.
  const isInspection = job.job_type === 'inspection'
  // Any internal task (laundry run, generic task): no property/checklist/photos.
  const isTask = !!job.job_type && job.job_type !== 'clean'
  // An inspection whose company sends its videos to the property owner: the
  // inspector gets the 🎥 recorder (Walk-through / Problem found), with
  // walkthrough videos on. Everything a clean's Arrival video starts (the
  // stay rating, Start's arrival question, what a clean owes) stays on
  // `!isTask` (CKS 2026-12-09, lib/inspectionVideos). Not once it is filed or
  // held, for anyone but the office: the owner would see a later clip unreviewed.
  const inspectionVideos = isInspection && inspectionVideosSwitch && !inspectionFiledReadOnly(user.role, job)
  // A job rule's departure check (lib/departureCheck): a Task at the guest's
  // checkout, ahead of the cleaners. Like a clean and an inspection it gets
  // Lost & found / damage and Supplies; it is still a Task otherwise (no
  // checklist, no stay rating, never the guest-ready inspection). rule_key
  // isn't in the list screens' payload: it comes with the job's extras.
  const [ruleKey, setRuleKey] = useState<string | null>((job as any).rule_key ?? null)
  const isDepartureCheck = departureCheckOf(job.job_type, ruleKey)
  const loadVideosOwed = useCallback(() => {
    cachedRead(videosOwedRead(job.id)).then(r => setVideosOwed(videosFromOwedRows(r.data))).catch(() => {})
  }, [job.id])
  useEffect(() => {
    if (videoEnabled && !isTask) loadVideosOwed()
  }, [videoEnabled, isTask, loadVideosOwed])
  // A task pointed at a REAL property (e.g. a property inspection) — the owner
  // attached a client_addresses row instead of the internal shell (whose street
  // is the sentinel 'Internal task'). Show its address/lockbox/map/photo so the
  // crew know where to go; still no checklist/photos/laundry UI.
  const hasTaskLocation = isTask && !!addr?.street && addr.street !== 'Internal task'
  // The owner's note to crew. On a 📌 task the first line of internal_notes is
  // the task's title (already shown in the header), so only the rest is the
  // note; laundry runs and cleans use the whole field. Shown for ALL job
  // types — the owner uses it to tell crew things like which bags to take.
  const jobNote = (job.job_type === 'task'
    ? notesWithoutPhotoLinks(job.internal_notes).split('\n').slice(1).join('\n')
    : String(job.internal_notes || '')).trim()
  // The office's note, and whether this person still owes a "Got it" for it.
  const crewNoteShown = crewNoteText(crewNote)
  const crewNoteAtClockIn = clockInNote(crewNote)
  const crewNoteNeedsAck = !!crewNoteAtClockIn && !ackedNotes.includes(crewNoteAtClockIn)
  // Owner-written text in the crew's language. Seeded strings (default tasks,
  // room names) resolve locally through vocab.ts; custom tasks, custom room
  // names and notes go through the translate-crew-text function and its cache.
  const tx = useMachineTranslation(lang, [
    crewNoteShown,
    propMeta?.crew_notes, arrivalInstructions, jobNote, bagColor,
    ...checklist.map((i: any) => i.title), ...checklist.map((i: any) => i.room),
    ...roomsMeta.map((r: any) => r.name),
    ...evidence.map((e: any) => e.area_name),
    handover?.note,
    ...(checkFirst?.lines ?? []).map(l => l.body),
  ])
  const dailyMode = user._timeMode === 'daily'
  const isClockedIn = !!activeEntry && !isPaused
  // In daily mode there are no per-job time entries, so "started" tracks job status instead.
  const isStarted = timeEntries.length > 0 || !!activeEntry || (dailyMode && (job.status === 'in_progress' || job.status === 'completed'))
  // A clean that is in_progress with no open punch — the crew clocked out but
  // the completion gate held the job open (a missing required area photo, say).
  // Without this the job has NO control at all: Clock In is hidden by
  // isStarted, Complete by isClockedIn, Resume by isPaused. It falls off the
  // day at midnight and can never be closed from the phone again. Paused is
  // deliberately excluded — pause closes the entry too, and that state already
  // has its Resume action.
  const isStrandedInProgress = job.status === 'in_progress' && !activeEntry && !isPaused
  // Paused, and the crew is in fact done: Complete shows beside Resume. The
  // pause already closed the entry, so the Complete writes no time (the gap
  // since the pause is not paid). At iClean (12/04) crews picked "Other" to
  // leave cleans they had finished, and 109 stayed open: none could be
  // completed from the phone without clocking back in. Not on a clean paused
  // with "Can't finish today": that one goes on another day, by Resume.
  const pausedCanComplete = isPaused && !unfinishedAt
  // Check first: who may tick (the server takes a tick only from someone on the
  // clean, or the office), and when the clean started, as the gate reads it (a
  // line written after that doesn't block it).
  const onThisClean = crewOnJob.some(c => c.id === user.id) || isMyJob(job, user.id)
  const cfCanTick = !isTask && job.status !== 'completed' && (onThisClean || isAdminRole)
  // Crew lists show only their own cleans, but a stale Home or a cached day
  // can still open one they were taken off. The server refuses their punch
  // there (#1487), so Clock in and Resume give way to "ask the office to add
  // you" (lib/jobScope.ts notAssignedHere).
  const notOnThisClean = notAssignedHere(job, user.id, { office: isAdminRole, roster, refused: refusedHere })
  // Complete too: the server changes only a clean the crew member is on
  // (jobs_update, rinsebase-app #1493), so a Complete there would clock them
  // out and then leave the clean open behind a "done" screen. Pause stays, to
  // stop their clock. An inspection closes by filing its result
  // (job_inspections), which that rule doesn't touch, so it keeps its button.
  const completeNotOnClean = notOnThisClean && !isInspection
  const cfStarted = startedAt(firstClockIn([...timeEntries, ...(crewClockRows ?? [])]), checkFirst?.jobStartedAt)
  // "How did the guests leave it?" (StayRatingCard): STR/PM cleans, once
  // started. The card and the ask (at Complete, and right after a Finished
  // walkthrough video is saved) pick and save the same rating (lib/stayAsk.ts
  // has the rules). Never on a laundry pickup (CKS, Catherine 2026-12-14: "A
  // laundry pick up is just picking up laundry; there is nothing to rate"):
  // a job whose service or property is named for one, as the bag list reads
  // it (lib/pickupBags). A laundry run is a task already.
  const laundryPickup = isLaundryPickup(job.job_type, job.service_types?.name, job.client_addresses?.nickname)
  const stayShows = isStarted && !isTask && !isResidential && !laundryPickup
  const stay = useStayRating(job, user, stayShows)
  // The ask is open: at Complete ('complete', completeJob waits on
  // stayAnswer), after a Finished video ('video', nothing waits), or at
  // arrival ('arrival', a company that rates at arrival; nothing waits).
  const [stayAskOpen, setStayAskOpen] = useState(false)
  const [stayAskMode, setStayAskMode] = useState<'complete' | 'video' | 'arrival'>('complete')
  // 'arrival': the Arrival video was saved (false: Start's recorder was left without one).
  const [stayAskVideoSaved, setStayAskVideoSaved] = useState(true)
  // Rates at arrival here: the company's switch, with videos on, on a clean
  // that has the rating card (STR/PM, not a task, not a laundry pickup). On a
  // pickup Start doesn't open the Arrival recorder either: it opens it for the
  // rating. The company's own "arrival video required" question still asks.
  const ratesAtArrival = rateAtArrival && videoEnabled && !isTask && !isResidential && !laundryPickup
  const stayAnswer = useRef<((go: boolean) => void) | null>(null)
  // What the crew answered, handed over once the sheet has gone (stayAskGone).
  const stayGo = useRef<boolean | null>(null)
  // Skipped on this screen (also remembered on the phone, rememberStayAsked).
  const stayAskedHere = useRef(false)

  useEffect(() => {
    // Drain queued offline writes first chance we get (same trigger set as the
    // photo queue: screen mount, app foreground, next write).
    flushOutbox().catch(() => {})
    // Opened on this phone: its offline copy is kept a week (lib/cachePrune).
    noteCachedJobs([job]).catch(() => {})
    loadChecklist()
    loadTimeEntries({ soon: true })
    loadPropMeta()
    // The office's note, the next arrival, Stop k of M and the video switch.
    // Each fails soft: offline with nothing saved, it just isn't shown (the
    // Walkthrough button stays hidden).
    info.load(job, user).catch(() => {})
    loadCheckFirst({ soon: true }).catch(() => {})
    loadPhotoRequirements({ soon: true })
    // Whether the company rates at arrival: a database without the column, or
    // no answer and nothing saved, is off.
    cachedRead(stayAtArrivalTenantRead(user.tenant_id))
      .then(r => setRateAtArrival(!r.error && (r.data as any)?.stay_rating_at_arrival === true))
      .catch(() => {})
    // Whether an inspector records videos here for the property owner (CKS
    // 2026-12-09): an inspection only. A database without the column, or no
    // answer and nothing saved, is off.
    if (isInspection) {
      cachedRead(inspectionVideosTenantRead(user.tenant_id))
        .then(r => setInspectionVideosSwitch(inspectionVideosOn(r)))
        .catch(() => {})
    }
    // Whether the company does this home's linen (lib/laundryCard), from the
    // Supplies list's saved read (the day pack keeps it). No answer is no.
    const linenAddr = job.client_addresses?.id || job.address_id
    if (!isTask && linenAddr) {
      cachedRead(inventoryItemsRead(linenAddr))
        .then(r => setLinenHome(!r.error && isLinenHome(r.data)))
        .catch(() => {})
    }
    // Whether the company wants an after photo, saved for a Complete with no
    // answer from the gate (lib/afterPhotoOffline). Goes with the settings
    // reads above in the company's one settings request (lib/tenantColumnsCore).
    if (!isTask) cachedRead(afterPhotoTenantRead(user.tenant_id)).catch(() => {})
  }, [])

  // Live mirror of teammates' phones + the owner dashboard: stream checklist
  // ticks and photo uploads for this job so paired cleaners see each other's
  // progress without reopening the screen. Reloads are quiet (no spinner
  // flash) and debounced to coalesce event bursts. Events fire post-commit,
  // so a refetch always reads the teammate's saved state — our own optimistic
  // ticks are simply confirmed, never reverted.
  useEffect(() => {
    if (isTask) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const reload = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => loadChecklist(true), 300)
    }
    // A teammate clocking in, pausing or out updates the crew line.
    let clockTimer: ReturnType<typeof setTimeout> | null = null
    const reloadClock = () => {
      if (clockTimer) clearTimeout(clockTimer)
      clockTimer = setTimeout(() => { loadCrewClock().catch(() => {}) }, 300)
    }
    // A teammate's Check first photo shows on the card. (Their ticks show on
    // the next load: the tick tables aren't streamed.)
    let cfTimer: ReturnType<typeof setTimeout> | null = null
    const reloadPhotos = () => {
      reload()
      if (cfTimer) clearTimeout(cfTimer)
      if (cfHasLines.current) cfTimer = setTimeout(() => { loadCheckFirst().catch(() => {}) }, 300)
    }
    const channel = supabase
      .channel(`job-detail-${job.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'job_checklist_items', filter: `job_id=eq.${job.id}` }, reload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'job_photos', filter: `job_id=eq.${job.id}` }, reloadPhotos)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'job_time_entries', filter: `job_id=eq.${job.id}` }, reloadClock)
      .subscribe()
    return () => {
      if (timer) clearTimeout(timer)
      if (clockTimer) clearTimeout(clockTimer)
      if (cfTimer) clearTimeout(cfTimer)
      supabase.removeChannel(channel)
    }
  }, [job.id])

  // Check first: the property's lines and (only where it has some) this
  // clean's ticks, line photos and start, read by lib/checkFirstCard. Every
  // read fails soft: no answer shows no card and blocks nothing. `soon` (the
  // screen opening) shows the saved copy within a few seconds on a weak
  // signal; every other load waits for the live answer, so a tick that just
  // went through stays on the card and in Complete's check.
  function loadCheckFirst(opts: { soon?: boolean } = {}): Promise<CheckFirstView | null> {
    const addrId = job.client_addresses?.id || job.address_id
    if (isTask || !addrId) return Promise.resolve(null)
    return cfCard.load(job, user, opts)
  }

  // Who ticked a line: the name the server sent, else this person (a tick
  // still on the phone), else a teammate on the roster.
  function cfTickerName(k: CheckFirstTick): string {
    if (k.users?.full_name) return k.users.full_name
    if (k.user_id === user.id) return user.full_name || '—'
    return crewOnJob.find(c => c.id === k.user_id)?.name || '—'
  }

  // A tick: kept on screen at once, and sent through the outbox, so offline it
  // queues AHEAD of a later Complete (strict FIFO) and the gate sees it first.
  // Idempotent (ON CONFLICT DO NOTHING): a teammate's earlier tick stands.
  // Only a real server refusal takes it back.
  async function writeCheckFirstTick(line: CheckFirstLine): Promise<boolean> {
    const row = tickRow({ tenantId: user.tenant_id, jobId: job.id, userId: user.id, line })
    cfCard.edited()
    setCheckFirst(v => (v && !v.ticks.some(k => k.line_id === line.id)
      ? { ...v, ticks: [...v.ticks, { ...row, users: { full_name: user.full_name ?? null } }] } : v))
    const { error } = await writeThrough({
      table: 'job_check_first_ticks', op: 'upsert', onConflict: TICK_CONFLICT, ignoreDuplicates: true, values: row,
    })
    if (error) {
      setCheckFirst(v => (v ? { ...v, ticks: v.ticks.filter(k => !(k.line_id === line.id && k.user_id === user.id && k.ticked_at === row.ticked_at)) } : v))
      Alert.alert(t('error'), t('could_not_save'))
      return false
    }
    loadCheckFirst().catch(() => {})
    return true
  }

  async function tickCheckFirst(line: CheckFirstLine) {
    if (cfBusy || !cfCanTick) return
    setCfBusy(line.id)
    await writeCheckFirstTick(line)
    setCfBusy(null)
  }

  // A photo line: the photo first (queued, uploads in the background), then
  // the tick. The gate wants both: the tick now, the photo's row once it lands.
  async function shootCheckFirst(line: CheckFirstLine) {
    if (cfBusy || !cfCanTick) return
    setCfBusy(line.id)
    const res = await captureCheckFirstPhoto({ id: line.id, body: line.body },
      { tenantId: user.tenant_id, jobId: job.id, userId: user.id }, t)
    if (res.status === 'captured') {
      const uri = res.localUri
      cfCard.edited()
      setCheckFirst(v => (v ? {
        ...v,
        saving: v.saving.includes(line.id) ? v.saving : [...v.saving, line.id],
        photos: uri && !v.photos[line.id] ? { ...v.photos, [line.id]: uri } : v.photos,
      } : v))
      await writeCheckFirstTick(line)
    }
    setCfBusy(null)
  }

  // Beds/baths/sqft aren't in the list-screen job payload, so fetch them here —
  // works no matter which screen opened this job. Time-boxed crew access code
  // (smart lock) lives on the job, not the list payload — same for the laundry
  // flag and the client's type. lib/stopDetails reads all three at once.
  function loadPropMeta() {
    details.load(job).catch(() => {})
  }

  // `flags`: the crew hasn't changed laundry-on-site or the pet fee since the
  // load began (an answer from before their change must not undo it).
  function showJobMeta(jr: any, flags: boolean) {
    if ((jr as any)?.seam_access_code) setAccessCode((jr as any).seam_access_code)
    if (jr && 'rule_key' in (jr as any)) setRuleKey((jr as any).rule_key ?? null)
    if (jr) {
      if (flags) {
        setLaundryDoneOnsite(!!(jr as any).laundry_done_onsite)
        setPetFeeApplied(!!(jr as any).pet_fee_applied)
      }
      const ct = (jr as any).clients?.client_type
      if (ct) setClientType(ct)
      if ('checkin_time' in (jr as any)) setStayFacts({ checkin: (jr as any).checkin_time ?? null, window: (jr as any).window_minutes ?? null })
      if ((jr as any).checkout_time) setTurnover({
        checkout: (jr as any).checkout_time,
        checkin: (jr as any).checkin_time,
        window: (jr as any).window_minutes,
        urgency: (jr as any).urgency,
      })
      setCalSource(calendarSource((jr as any).property_reservations, !!(jr as any).reservation_id))
      const gc = (jr as any).property_reservations?.guest_count
      if (gc) setGuestCount(gc)
      const pc = (jr as any).property_reservations?.pet_count
      if (pc != null) setBookedPets(pc)
    }
  }

  // Full crew roster for this job, lead first. (Who the server counts as on
  // it, for Clock in, is the separate roster: lib/stopDetails hands that over
  // only once it is final.)
  function showCrew(crewRows: any[]) {
    setCrewOnJob(crewRows.map((a: any) => ({ id: a.users?.id, name: a.users?.full_name, isLead: !!a.is_lead })).filter((c: any) => c.id && c.name))
  }

  function showPropMeta(data: any) {
    if (data) {
      setPropMeta(data as any)
      setBagColor((data as any).laundry_bag_color ?? null)
      setBagCount((data as any).laundry_bag_count ?? null)
      // Entries with no image yet are the owner's shot-list placeholders — a
      // labelled empty slot is a task for whoever visits next, not something
      // crew can work from. Filtered at the source so the chip count, the
      // strip and the viewer can never disagree.
      setStagingPhotos((Array.isArray((data as any).staging_photos) ? (data as any).staging_photos : [])
        .filter((p: any) => p?.url))
      setPetFriendly(!!(data as any).pet_friendly)
      setPetFee(Number((data as any).pet_fee) || 0)
    }
  }

  async function toggleLaundryDoneOnsite() {
    const next = !laundryDoneOnsite
    details.flagEdited()
    setLaundryDoneOnsite(next)
    const { error } = await writeThrough({ table: 'jobs', op: 'update', match: { id: job.id }, values: { laundry_done_onsite: next } })
    if (error) { setLaundryDoneOnsite(!next); Alert.alert(t('error'), error.message) }
  }

  async function togglePetFee() {
    const next = !petFeeApplied
    details.flagEdited()
    setPetFeeApplied(next)
    const { error } = await writeThrough({ table: 'jobs', op: 'update', match: { id: job.id }, values: { pet_fee_applied: next } })
    if (error) { setPetFeeApplied(!next); Alert.alert(t('error'), error.message) }
  }

  /**
   * Ask, at completion, whether the stay that just ended had pets.
   *
   * pet_friendly on a property means pets are ALLOWED there — not that this
   * guest brought one, and nothing in the booking tells us (property_reservations
   * carries guest_count but no pet data from any PMS today). So the crew who just
   * cleaned the place is the only source of that fact, and until now the only way
   * to record it was a checkbox they had to notice mid-clean. On a fee this size
   * that is revenue leaking through an unprompted control.
   *
   * Deliberately NOT a gate: both answers complete the clean. A crew member who
   * cannot finish a job because of a billing question will learn to work around
   * the prompt, and a forced answer is worth less than an honest one.
   */
  function askPetFee(): Promise<'yes' | 'no'> {
    return new Promise(resolve => {
      Alert.alert(
        `🐾 ${t('pet_prompt_title')}`,
        // When the booking itself lists pets, say so: the crew is confirming a
        // fact, not guessing. Still asked either way — guests bring pets they
        // never declared, and declared ones sometimes don't come.
        bookedPets ? ti(t('pet_prompt_msg_booked'), { n: String(bookedPets) }) : t('pet_prompt_msg'),
        [
          { text: t('pet_prompt_no'), onPress: () => resolve('no') },
          {
            text: petFee > 0 ? ti(t('pet_prompt_yes_fee'), { fee: `${currencySymbol()}${petFee}` }) : t('pet_prompt_yes'),
            onPress: () => resolve('yes'),
          },
        ],
        // Not dismissable: on Android a tap outside would resolve nothing and
        // leave completion hanging forever on an unresolved promise.
        { cancelable: false },
      )
    })
  }

  // Paused? Read on its own, so no other read of this clean names the column:
  // an error (no signal, a server without it yet) leaves what we had.
  useEffect(() => {
    if (job.status !== 'in_progress') { setUnfinishedAt(null); return }
    let live = true
    Promise.resolve(supabase.from('jobs').select('unfinished_at').eq('id', job.id).maybeSingle())
      .then(({ data, error }: any) => { if (live && !error) setUnfinishedAt(data?.unfinished_at ?? null) })
      .catch(() => {})
    return () => { live = false }
  }, [job.id, job.status])

  // How long this clean sat paused before it was picked back up (lib/jobTimer
  // readPausedSeconds): the day-shift clock leaves it out, so after Continue
  // the next day it reads its real time, not 25 hours (CKS TRANQUIL 11/30).
  // Read again when it is paused or continued.
  const [pausedSecs, setPausedSecs] = useState(0)
  useEffect(() => {
    if (!dailyMode || job.status !== 'in_progress') { setPausedSecs(0); return }
    let live = true
    readPausedSeconds(supabase, [job.id]).then(m => { if (live) setPausedSecs(m.get(job.id) ?? 0) })
    return () => { live = false }
  }, [dailyMode, job.id, job.status, unfinishedAt])

  // Paused: who paused it, why, and their note, for the Left to do box. The
  // marks table is the office's; this function hands the crew on the clean
  // the latest mark only. An error leaves the box without it.
  useEffect(() => {
    if (job.status !== 'in_progress' || !unfinishedAt) { setHandover(null); return }
    let live = true
    Promise.resolve(supabase.rpc('unfinished_clean_handover', { p_job_id: job.id }))
      .then(({ data, error }: any) => { if (live && !error) setHandover((data as any)?.mark ?? null) })
      .catch(() => {})
    return () => { live = false }
  }, [job.id, job.status, unfinishedAt])

  // Day shift: a row from Home carries started_at. Otherwise read it (the saved
  // copy with no signal), with a Start still queued on this phone laid over it.
  useEffect(() => {
    if (user._timeMode !== 'daily' || job.status !== 'in_progress' || jobStartAt) return
    let live = true
    cachedRead(checkFirstStartRead(job.id))
      .then(r => overlayPending('jobs', [{ id: job.id, started_at: (r.data as any)?.started_at ?? null }]))
      .then(rows => { if (live && rows[0]?.started_at) setJobStartAt(prev => prev ?? rows[0].started_at) })
      .catch(() => {})
    return () => { live = false }
  }, [job.id, job.status, jobStartAt, user._timeMode])

  // Live timer
  useEffect(() => {
    if (isClockedIn && activeEntry) {
      timerRef.current = setInterval(() => {
        const start = new Date(activeEntry.clocked_in_at).getTime()
        const now = Date.now()
        const mins = (now - start) / 60000
        const prevMins = timeEntries
          .filter(e => e.clocked_out_at)
          .reduce((s, e) => s + (e.duration_minutes || 0), 0)
        setElapsedMinutes(prevMins + mins)
      }, 10000)
    } else {
      clearInterval(timerRef.current)
      const total = timeEntries.filter(e => e.clocked_out_at).reduce((s, e) => s + (e.duration_minutes || 0), 0)
      setElapsedMinutes(total)
    }
    return () => clearInterval(timerRef.current)
  }, [isClockedIn, activeEntry, timeEntries])

  // Every crew member's punches on this clean, for the crew line. Separate from
  // loadTimeEntries, which drives the viewer's own timer and must stay own-only.
  // Daily-mode punches carry no job_id, so there is nothing per-job to show.
  async function loadCrewClock() {
    if (dailyMode || isTask) return
    const { data } = await cachedRead(crewClockRead(job.id))
    if (data) setCrewClockRows(data as CrewClockEntry[])
  }

  // A crew member's status. The viewer's own comes from their timer's entries,
  // which include punches still queued on this phone, so it is right offline.
  function crewClockOf(userId: string): CrewClock | null {
    if (dailyMode) return null
    const finished = job.status === 'completed'
    if (userId === user.id) return crewClockFor(timeEntries.filter(e => e.user_id === user.id), userId, finished)
    return crewClockRows ? crewClockFor(crewClockRows, userId, finished) : null
  }

  function crewClockLabel(c: CrewClock): string {
    if (c.state === 'on') return `🟢 ${ti(t('crew_clock_on'), { time: fmtTimeAt(c.at, job?.client_addresses, locale) })}`
    if (c.state === 'paused') return `⏸ ${t('paused')}`
    if (c.state === 'out') return c.at ? ti(t('crew_clock_out'), { time: fmtTimeAt(c.at, job?.client_addresses, locale) }) : t('crew_clock_out_plain')
    return t('crew_clock_none')
  }

  // `soon`: the screen opening (the saved copy may show first). Every other
  // load (after a punch) waits for the live answer.
  function loadTimeEntries(opts: { soon?: boolean } = {}) {
    // Teammates' status beside their names refreshes with every own punch too.
    loadCrewClock().catch(() => {})
    // Own entries only — except for desk staff on a clean they aren't crew on,
    // who see (and run) the whole job's clock: the entry they recorded for a
    // cleaner has to survive a reload, or Complete could never close it.
    // Queued offline punches overlay the cached/live rows (lib/timeTracker),
    // so a relaunch in a dead zone still shows the running timer.
    tracker.load(job, user, recordsForOthers, opts).catch(() => {})
  }

  // The tracker's entries, oldest first: the timer, and Clock in / Pause /
  // Resume / Complete.
  function showTimeEntries(data: any[]) {
    setTimeEntries(data)
    // Prefer the viewer's own open punch; a proxy entry is the fallback.
    const active = data.find(e => !e.clocked_out_at && e.user_id === user.id) || data.find(e => !e.clocked_out_at)
    if (active) {
      setActiveEntry(active)
      setIsPaused(false)
    } else {
      // No open entry. If the most recent entry was closed by a PAUSE (has a
      // pause_reason) and the job isn't finished, restore the paused state so
      // the Resume button shows — otherwise a relaunch left it with no action.
      setActiveEntry(null)
      const last = data.length ? data[data.length - 1] : null
      setIsPaused(!!last?.pause_reason && job.status !== 'completed')
    }
    const total = data.filter(e => e.clocked_out_at).reduce((s, e) => s + (e.duration_minutes || 0), 0)
    setElapsedMinutes(total)
  }

  // The person's running entry on this clean, straight from the server — read
  // when a clock-in or resume is refused because one already exists. null if
  // there is none (or the read fails), and the caller reports the failure.
  async function fetchOpenEntry(userId: string): Promise<any | null> {
    const { data, error } = await supabase.from('job_time_entries')
      .select('*').eq('job_id', job.id).eq('user_id', userId)
      .is('clocked_out_at', null).order('clocked_in_at').limit(1)
    return !error && data?.length ? data[0] : null
  }

  // The roster loads after mount. Once it says this is somebody else's clean,
  // widen the clock to the whole job so a proxy punch is visible and closable;
  // narrow it back if a later answer says otherwise (the saved crew list shows
  // first on a weak signal, the live one after it).
  const clockWidened = useRef(false)
  useEffect(() => {
    if (recordsForOthers === clockWidened.current) return
    clockWidened.current = recordsForOthers
    loadTimeEntries()
  }, [recordsForOthers])

  /**
   * How many named property shots this job still owes (lib/requiredPhotoCount).
   * Cleans at a property only; laundry runs and tasks owe none. `soon`: the
   * screen opening (the saved copy may show first); every other load waits
   * for the live answer.
   */
  function loadPhotoRequirements(opts: { soon?: boolean } = {}) {
    const addrId = job.client_addresses?.id || job.address_id
    if (!addrId || isTask || isLaundry) { setReqTotal(0); return }
    photoCount.load(job, user, opts).catch(() => {})
  }

  function showPhotoCount(c: PhotoCount) {
    setReqTotal(c.total)
    setReqDone(c.done)
    setOwedReqs(c.owed)
  }

  // The checklist card's loads (lib/checklistCard): every read at once, the
  // saved copy within a few seconds on a weak signal, a live answer that comes
  // later refreshing it, and the spinner always cleared.
  function showChecklist(v: ChecklistView) {
    setChecklist(v.items)
    setChecked(v.checked)
    setWalkthroughJob(v.walkthrough)
    if (v.rooms) {
      setRoomsMeta(v.rooms.meta)
      setSignoffs(v.rooms.signoffs)
      setDefaultMode(v.rooms.mode as any)
      setEvidence(v.rooms.evidence)
    }
    if (v.itemPhotos) setItemPhotos(v.itemPhotos)
    setLineClipsServer(v.lineClips)
    refreshQueuedLineClips()
  }

  /** This phone's line clips still in the video queue (lib/videoQueue). */
  function refreshQueuedLineClips() {
    queuedJobVideos(job.id)
      .then(q => setQueuedLineClips(q.filter(v => v.video_type === 'line')))
      .catch(() => {})
  }

  // quiet = refresh in place (realtime teammate updates) — no spinner flash.
  async function loadChecklist(quiet = false) {
    let addrId: string | null = job.client_addresses?.id || job.address_id || null
    if (!addrId && job.client_addresses?.street) {
      // Fallback: lookup by street
      if (!quiet) setLoadingChecklist(true)
      addrId = await supabase
        .from('client_addresses').select('id')
        .eq('street', job.client_addresses?.street).eq('tenant_id', user.tenant_id).maybeSingle()
        .then(({ data }) => data?.id || null, () => null)
    }
    return checklistLoads.load(job, user, addrId, DEFAULT_CHECKLIST, quiet)
  }

  // VERIFY answer (phase 2). result: 'ok' | 'issue' | 'na' | null. The DB
  // trigger syncs `completed` from result, so we don't write it here.
  async function saveVerify(item: any, result: 'ok' | 'issue' | 'na' | null, note?: string) {
    if (!item.jobItemId) return
    checklistLoads.edited()
    const { error } = await writeThrough({
      table: 'job_checklist_items', op: 'update', match: { id: item.jobItemId },
      values: {
        result,
        issue_note: result === 'issue' ? (note || '').trim() || null : null,
        completed_at: result ? new Date().toISOString() : null,
        completed_by: result ? user.id : null,
      },
    })
    if (error) { Alert.alert(t('error'), t('could_not_save')); return }
    setChecklist(prev => prev.map(i => i.id === item.id ? { ...i, result, issue_note: result === 'issue' ? note || null : null } : i))
    setChecked(prev => ({ ...prev, [item.id]: result === 'ok' || result === 'na' }))
    setIssueForId(null); setIssueText('')
  }

  // "Complete room" — one honest sign-off row, never bulk ticks. Photos for the
  // room must exist first; the button says how many are left.
  async function signOffRoom(roomId: string) {
    checklistLoads.edited()
    const { error } = await writeThrough({
      table: 'job_room_signoffs', op: 'upsert', onConflict: 'job_id,room_id',
      values: { tenant_id: user.tenant_id, job_id: job.id, room_id: roomId, completed_at: new Date().toISOString(), completed_by: user.id },
    })
    if (error) { Alert.alert(t('error'), t('could_not_save')); return }
    setSignoffs(prev => ({ ...prev, [roomId]: new Date().toISOString() }))
  }

  // A required shot counts toward "done" once its job_photos row exists, which
  // now happens in the background after capture — refresh the count when one
  // of this job's photos lands.
  // Each shot's mark in its room follows the phone's queue (lib/roomShots):
  // uploading, waiting for signal, saved once it lands, or didn't upload.
  // Read from the queue on the phone, not the server, so it moves offline too.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let landed = false
    const off = onPhotoQueueChange(e => {
      if (e.uploadedJobId === job.id) {
        landed = true
        loadPhotoRequirements(); refreshIfShotListChanged()
        if (cfHasLines.current) loadCheckFirst().catch(() => {})
      }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        const l = landed
        landed = false
        queuedShots(job.id, { refused: true })
          .then(q => setEvidence(prev => withShotStates(prev, q, l)))
          .catch(() => {})
      }, 250)
    })
    return () => { off(); if (timer) clearTimeout(timer) }
  }, [job.id])

  // A line clip still on this phone: keep sending it, and once it lands the
  // line reads uploaded (the server's read says so).
  const lineClipQueued = queuedLineClips.length > 0
  useEffect(() => {
    if (!lineClipQueued) return
    const iv = setInterval(() => {
      flushVideoQueue().catch(() => {}).finally(() => {
        queuedJobVideos(job.id).then(q => {
          const left = q.filter(v => v.video_type === 'line')
          setQueuedLineClips(left)
          if (left.length === 0) loadChecklist(true)
        }).catch(() => {})
      })
    }, 20_000)
    return () => clearInterval(iv)
  }, [lineClipQueued, job.id])
  // Each video line's clip: landed, or on its way (this phone's, or one a phone told the server of).
  const lineClips = lineClipStates(lineClipsServer, queuedLineClips)

  // Leaving the screen with an answer still being typed: saved, as a blur would.
  const checklistRef = useRef<any[]>(checklist)
  checklistRef.current = checklist
  useEffect(() => () => {
    const drafts = answerDraftsRef.current
    for (const item of checklistRef.current) {
      const type = questionType(item)
      if (!type || drafts[item.id] === undefined || !item.jobItemId) continue
      const n = normaliseAnswer(type, drafts[item.id])
      if (!n.ok || n.value === (item.answer ?? null)) continue
      writeThrough({
        table: 'job_checklist_items', op: 'update', match: { id: item.jobItemId },
        values: answerWrite(n.value, user.id, new Date().toISOString()),
      }).catch(() => {})
    }
  }, [])

  // The office can rebuild this property's checklist or remove a room while the
  // crew is mid-clean. This screen keeps the shot list it loaded, so the next
  // shot names a shot that no longer exists. Before 2026-10-09 the server
  // refused that photo outright: Sheddys #207, six photos stranded on the phone.
  // Since then it is saved with no link, so it doesn't count. Compare the shots
  // on screen with the property's current ones; when they differ, reload the
  // rooms and shots, and say so once. No signal: leave the screen as it is.
  async function refreshIfShotListChanged() {
    const addrId = job.client_addresses?.id || job.address_id
    if (!addrId || isTask || isLaundry) return
    const { data, error } = await supabase.from('property_photo_requirements')
      .select('id').eq('address_id', addrId)
    if (error || !data) return
    const live = new Set((data as any[]).map(r => r.id))
    const shown = evidenceRef.current
    if (shown.length === live.size && shown.every((x: any) => live.has(x.id))) return
    await loadChecklist(true)
    loadPhotoRequirements()
    // Nothing was on screen (first load failed): a quiet reload is enough.
    if (shown.length > 0 && !shotListChangeNoticed.current) {
      shotListChangeNoticed.current = true
      Alert.alert(`📸 ${t('photo_list_changed_title')}`, t('photo_list_changed_msg'), [{ text: t('ok') }])
    }
  }

  // Evidence capture inside the room — shared path with the (former) Photos-
  // screen shot list. Optimistic thumbnail from the local uri, so offline the
  // room reads done immediately; the queue uploads when signal returns.
  const [shootingId, setShootingId] = useState<string | null>(null)
  // A room shot's photos open full screen, swipeable (a shot can hold several).
  const [shotViewer, setShotViewer] = useState<{ title: string; photos: RoomShot[]; index: number } | null>(null)
  async function shootEvidence(e: any) {
    setShootingId(e.id)
    const res = await captureRequiredPhoto(
      { id: e.id, area_name: e.area_name },
      { tenantId: user.tenant_id, jobId: job.id, userId: user.id },
      t,
    )
    setShootingId(null)
    if (res.status === 'captured' && res.localUri) {
      // Reloads keep it until it uploads: the card lays the phone's shots
      // over the server's (lib/roomShots).
      // Another photo for the shot, not a replacement: the ones it already
      // shows stay listed under the new one (lib/roomShots shotsShown).
      setEvidence(prev => prev.map((x: any) => x.id === e.id ? { ...x, shots: shotsShown(x), photo_url: res.localUri, photo_fallback: null, photo_state: 'uploading' } : x))
      loadPhotoRequirements()
      // Before the upload lands: the first shot after a change brings the
      // current list up, so the rest are taken against it.
      void refreshIfShotListChanged()
    }
  }

  // Delete one of a room shot's photos (long press). Only a saved one: a photo
  // still on the phone has no row to delete yet. The last one gone, the room
  // asks for the shot again.
  function deleteShot(e: any, shot: RoomShot) {
    if (!shot.id || readOnly) return
    Alert.alert(t('delete_photo'), t('delete_confirm'), [
      { text: t('cancel'), style: 'cancel' },
      {
        text: t('delete_btn'), style: 'destructive', onPress: async () => {
          const { error } = await supabase.from('job_photos').delete().eq('id', shot.id)
          if (error) { Alert.alert(t('error'), t('could_not_save')); return }
          checklistLoads.edited()
          setEvidence(prev => prev.map((x: any) => x.id === e.id ? withoutShot(x, shot) : x))
          setShotViewer(null)
          loadChecklist(true)
          loadPhotoRequirements()
        },
      },
    ])
  }

  async function saveCheckItem(item: any, isChecked: boolean) {
    // Ticks save optimistically. Offline they queue in the outbox (the box
    // stays ticked); only a real server rejection reverts the box and tells
    // the crew, or they walk away believing the checklist is done when it isn't.
    checklistLoads.edited()
    let error
    if (item.jobItemId) {
      // Seeded row — flip the same flag the owner dashboard reads. Never
      // delete: these rows ARE the owner's checklist.
      ;({ error } = await writeThrough({
        table: 'job_checklist_items', op: 'update', match: { id: item.jobItemId },
        values: {
          completed: isChecked,
          completed_at: isChecked ? new Date().toISOString() : null,
          completed_by: isChecked ? user.id : null,
        },
      }))
    } else if (isChecked) {
      ;({ error } = await writeThrough({
        table: 'job_checklist_items', op: 'upsert', onConflict: 'job_id,task,room',
        values: {
          tenant_id: user.tenant_id, job_id: job.id,
          room: item.room, task: item.title, sort_order: 0,
          completed: true, completed_at: new Date().toISOString(), completed_by: user.id,
        },
      }))
    } else {
      ;({ error } = await writeThrough({
        table: 'job_checklist_items', op: 'update',
        match: { job_id: job.id, task: item.title, room: item.room },
        values: { completed: false, completed_at: null, completed_by: null },
      }))
    }
    if (error) {
      setChecked(prev => ({ ...prev, [item.id]: !isChecked }))
      Alert.alert(t('error'), t('could_not_save'))
    }
  }

  // Owner/manager on a clean they aren't crew on: ask whose hours these are
  // before anything is written. Everyone else clocks themselves in directly.
  async function handleClockIn() {
    if (recordsForOthers) { setRecordForOpen(true); return }
    if (!(await passLocationOn(handleClockIn))) return
    if (!(await passClockInLocation(handleClockIn))) return
    // The office asked for this note to be read at clock-in: the punch waits
    // for "Got it" (once per wording; an edited note asks again). Then the
    // property's Check first window, when it has a list; then the punch.
    if (crewNoteNeedsAck) { setNotePrompt({ then: () => askCheckFirst(() => clockInAs(null)) }); return }
    askCheckFirst(() => clockInAs(null))
  }

  // "Location required to clock in", when the company has it on
  // (lib/needsLocation): false = stopped, the full-screen block is up, nothing
  // written. First of all, so nobody walks to the door or reads the note and is
  // then turned away for a setting. Desk staff recording someone else's hours
  // never get here (clockInAs from the Record for window), and owners and
  // managers aren't checked. Location on but no GPS fix goes through.
  async function passLocationOn(retry: () => void | Promise<void>): Promise<boolean> {
    setSaving(true)
    try {
      return await passNeedsLocation(user, retry)
    } finally {
      setSaving(false)
    }
  }

  // Clock-in only at the property, when the company has it on (lib/clockInGate):
  // false = refused and told why, nothing written. Ahead of the note and the
  // Check first windows, so nobody reads them and is then turned away. What it
  // decided goes on the punch. retry is the tap that brought them here: the
  // office may have let them in, or they may have walked up to the door.
  async function passClockInLocation(retry: () => void | Promise<void>): Promise<boolean> {
    clockInGate.current = null
    if (notCheckedRole(user.role)) return true
    setSaving(true)
    try {
      const rule = await clockInRule(user.tenant_id)
      if (!rule.required) return true
      const decision = await checkClockIn({ sites: [await clockInSite(job)], jobId: job.id, userId: user.id })
      if (!decision.allow) {
        await recordRefusal(decision, { tenantId: user.tenant_id, jobId: job.id, userId: user.id })
        Alert.alert(t('clock_in_refused_title'), ti(t('clock_in_refused_body'), { distance: fmtClockInDistance(decision.distanceM) }), [
          { text: t('cancel'), style: 'cancel' },
          ...(user._contact?.dispatchPhone ? [{ text: t('clock_in_call_office'), onPress: () => { Linking.openURL(`tel:${user._contact.dispatchPhone}`) } }] : []),
          { text: t('clock_in_try_again'), onPress: () => { void retry() } },
        ])
        return false
      }
      clockInGate.current = decision
      if (decision.check === 'no_permission') Alert.alert('📍', t('clock_in_location_off'))
      return true
    } finally {
      setSaving(false)
    }
  }

  // Daily mode's "start" is its clock-in: same windows. First, at a company
  // that turned on "Start my day before a clean" (lib/timeFix dayNeededFirst),
  // someone with no day running is asked to start it, and the clean isn't
  // started: a clean started with no day running is time nobody is paid for
  // (True Shine 11/23). Ahead of the note and Check first, so nobody reads
  // them and is then turned away.
  async function handleStartDaily() {
    if (await dayNotStarted()) return
    if (crewNoteNeedsAck && !recordsForOthers) { setNotePrompt({ then: () => askCheckFirst(startJobDaily) }); return }
    askCheckFirst(startJobDaily)
  }

  // True = asked to start the day first (and nothing was started). The switch
  // and the open day are read at the tap, each waiting at most 2.5 s for the
  // server before the copy saved on this phone; a Start my day still queued on
  // this phone counts as running. Anything the phone can't tell lets the start
  // go ahead, as before the switch.
  async function dayNotStarted(): Promise<boolean> {
    if (!dailyMode || recordsForOthers || notCheckedRole(user.role)) return false
    setSaving(true)
    try {
      const rule = await readSoon<any>(cleanStartNeedsDayRead(user.tenant_id), 2_500)
      const switchOn = !rule.error && rule.data?.clean_start_needs_day === true
      if (!switchOn) return false
      const shift = await readSoon<any>(dashShiftRead(user), 2_500)
      let dayRunning: boolean | null = null
      if (!shift.error) {
        const rows = await overlayPending('job_time_entries', shift.data ? [{ ...shift.data, entry_type: 'shift' }] : [],
          v => v.user_id === user.id && v.entry_type === 'shift' && !v.job_id)
        dayRunning = dayRunningFrom(rows)
      }
      if (!dayNeededFirst({ dailyMode, switchOn, officeExempt: false, recordsForOthers, dayRunning })) return false
      Alert.alert(t('day_first_title'), t('day_first_body'), [
        { text: t('ok'), style: 'cancel' },
        { text: t('day_first_back'), onPress: onBack },
      ])
      return true
    } catch {
      return false
    } finally {
      setSaving(false)
    }
  }

  // The Check first window, after the note's and before the start it holds.
  // Only for someone who can tick (on the clean, or the office) and not for
  // desk staff recording a cleaner's hours: the list is on top of the screen
  // for them either way. Ticking isn't needed to start, only to complete.
  function askCheckFirst(start: () => void | Promise<void>) {
    if (!checkFirst || !cfCanTick || recordsForOthers) { void start(); return }
    // iOS doesn't show a window while another is still closing: straight
    // after the note's "Got it", let that one go first.
    const wait = Date.now() - noteClosedAt.current < 1000 ? 450 : 0
    if (wait) setTimeout(() => setCfPrompt({ then: start }), wait)
    else setCfPrompt({ then: start })
  }

  // "Start the clean": the start first (its punch is somebody's pay and goes
  // ahead of anything else in the outbox), then who saw the list, for the
  // office. "Seen" never holds up or stops the start.
  async function startFromCheckFirst() {
    const then = cfPrompt?.then ?? null
    setCfPrompt(null)
    try { await then?.() } finally {
      const { error } = await writeThrough({
        table: 'job_check_first_seen', op: 'upsert', onConflict: SEEN_CONFLICT, ignoreDuplicates: true,
        values: seenRow({ tenantId: user.tenant_id, jobId: job.id, userId: user.id }),
      })
      if (error) console.warn('check first seen not recorded:', error.message)
    }
  }

  // Started without the window (the arrival auto clock-in, the web, or a start
  // before the office added the note): ask now, with no way to skip.
  useEffect(() => {
    if (crewNoteNeedsAck && isStarted && !recordsForOthers && job.status !== 'completed') {
      setNotePrompt(p => p ?? { then: null })
    }
  }, [crewNoteNeedsAck, isStarted, recordsForOthers])

  // "Got it": remembered on this device at once, sent (or parked offline) for
  // the office, then the start it interrupted carries on. Recording it never
  // blocks the start: they have read the note either way.
  function acknowledgeCrewNote() {
    const note = crewNoteAtClockIn
    const then = notePrompt?.then ?? null
    setNotePrompt(null)
    noteClosedAt.current = Date.now()
    if (note) {
      info.acknowledged(note)
      recordAck(ackRow({ tenantId: user.tenant_id, jobId: job.id, userId: user.id, note })).catch(() => {})
    }
    then?.()
  }

  // forUserId: null = the viewer. Anything else is a PROXY punch recorded by
  // desk staff on a cleaner's behalf — it carries no GPS stamp and no arrival
  // backdate, because the phone in hand is the owner's, not the cleaner's, and
  // a fence entry it recorded is the owner arriving.
  async function clockInAs(forUserId: string | null) {
    const proxy = !!forUserId && forUserId !== user.id
    setRecordForOpen(false)
    setSaving(true)
    const gate = proxy ? null : clockInGate.current
    clockInGate.current = null
    // Desk staff recording for someone: not checked (the phone is theirs, not
    // the cleaner's), but with the company's switch on the entry says who did it.
    const officeMark = proxy && (await clockInRule(user.tenant_id)).required
      ? { clock_in_check: 'office', edited_by: user.id, edited_at: new Date().toISOString() } : {}
    // GPS-verified time tracking: if the arrival geofence recorded a fence
    // entry for this job, backdate the punch to that instant (QB Time
    // pattern — human confirms, no minutes lost), floored at 30min before the
    // scheduled start so early sitting-in-the-car isn't billable.
    const arrival = proxy ? null : await getPendingArrival(job.id)
    let clockedInAt = new Date()
    if (arrival) {
      const floor = new Date(new Date(job.scheduled_start).getTime() - 30 * 60000)
      const arrivedAt = new Date(arrival.at)
      clockedInAt = arrivedAt > floor ? arrivedAt : floor
      if (clockedInAt > new Date()) clockedInAt = new Date() // never in the future
    }
    // Nor inside their own time on another clean (lib/arrivalRules): units of
    // one building share a pin, so one arrival is every unit's, and the next
    // unit's backdate reached back over the one just finished (Busy Bees,
    // 2026-12-07). Read alongside the fix below, at most 2.5 s; the server's
    // trigger holds the same line if this can't tell.
    const otherTime = arrival ? ownTimeOnOtherCleans(user.id, job.id, clockedInAt) : null
    // Where: a fix the phone takes at this tap, arrival or not (lib/punchStamp).
    // The check's fix when it got one, so no second wait; it doesn't ask the
    // phone at a property with no pin, and those punches still get their stamp.
    // Never blocks or fails the punch: no fix = no stamp.
    const stamp = await punchStamp({ proxy, gate, fix: () => quickGpsStamp() })
    let afterOtherClean = false
    if (otherTime) {
      const lifted = backdateFloor(clockedInAt, await otherTime, job.id, new Date())
      if (lifted.lifted) { clockedInAt = lifted.at; afterOtherClean = true }
    }

    // Create time entry — this row IS the crew member's pay. The id is minted
    // client-side so the write is an idempotent upsert: offline it queues in
    // the outbox (dead spot ≠ lost hours), and a replay whose ack was lost
    // can't double-insert. A real server rejection (RLS) still must NOT mark
    // the job in_progress: that's the "worked all day, no hours on payroll"
    // failure.
    const entry = {
      id: uuid4(),
      tenant_id: user.tenant_id, job_id: job.id, user_id: forUserId ?? user.id,
      clocked_in_at: clockedInAt.toISOString(), entry_type: 'work',
      source: arrival ? 'prompted' : 'manual',
      arrived_at: arrival?.at ?? null,
      clock_in_lat: stamp?.lat ?? null,
      clock_in_lng: stamp?.lng ?? null,
      clock_in_accuracy_m: stamp?.accuracyM ?? null,
      ...clockInFields(gate),
      ...officeMark,
    }
    const { error: entryErr, queued } = await writeThrough({
      table: 'job_time_entries', op: 'upsert', onConflict: 'id', values: entry,
    })
    // 23505 = this person already has a running entry on this clean
    // (job_time_entries_one_open_per_job). Usually the arrival auto clock-in,
    // which landed seconds before this tap on a screen that loaded without it
    // (Cleanfix 10/02, Celebrity Clean x9); or they started on the web. Carry
    // on with THAT entry: a second one would count the same minutes twice.
    const running = entryErr?.code === '23505' ? await fetchOpenEntry(entry.user_id) : null
    if (entryErr && !running) {
      setSaving(false)
      clockInRefused(entryErr)
      return
    }
    if (queued) Alert.alert('📡', t('queued_offline'))
    if (running) {
      // Its start stands; this tap's arrival record is spent either way.
      if (arrival) clearPendingArrival(job.id)
      Alert.alert('⏱', ti(t('already_clocked_in_since'), { time: fmtTimeAt(running.clocked_in_at, job?.client_addresses, locale) }))
    } else if (arrival) {
      clearPendingArrival(job.id)
      // Tell them the backdate happened — the timer starting "in the past"
      // without explanation reads as a bug.
      if (Date.now() - clockedInAt.getTime() > 90_000) {
        Alert.alert('📍', ti(t(afterOtherClean ? 'clocked_in_after_other_clean' : 'clocked_in_from_arrival'), {
          time: fmtTimeAt(clockedInAt, job?.client_addresses, locale),
        }))
      }
    }
    // On screen at once (and in the phone's saved copy), and kept there by
    // any answer older than the punch.
    tracker.punched(running ?? entry, user).catch(() => {})
    // Begin broadcasting location now that they're clocked in (don't wait for
    // an app relaunch, and don't require a job_assignment). Clock-in is the
    // user-initiated moment where we escalate to the "Always" location prompt
    // so tracking keeps working with the phone in their pocket.
    if (!proxy) startLocationTracking(user, { requestBackground: true }).catch(() => {})
    // Update job status
    // started_at = the tap, not the moment the outbox delivers it: offline
    // Starts replay later, and the server would otherwise stamp the replay.
    // The server keeps it only on the move into in_progress and only if
    // plausible (rinsebase-app migration 20261009170000) — needs that
    // migration live before this ships, or PostgREST refuses the column.
    await writeThrough({ table: 'jobs', op: 'update', match: { id: job.id }, matchIn: { status: STARTABLE }, values: { status: 'in_progress', started_at: new Date().toISOString() } })
    onStatusChange(job, 'in_progress')
    loadTimeEntries()
    setSaving(false)
    announceRequiredPhotos()
  }

  // A server answer to a clock-in or resume (a dead network queues instead).
  // 42501 for crew is the insert rule: not assigned to this clean (#1487).
  // Say so, and swap the button for the same words, rather than "check your
  // signal", which sends them to retry something that can only fail again.
  function clockInRefused(err: any) {
    if (err?.code === '42501' && !isAdminRole) {
      setRefusedHere(true)
      Alert.alert(t('error'), t('not_on_this_clean_failed'))
      return
    }
    Alert.alert(t('error'), t('clock_in_failed'))
  }

  /**
   * Tell the crew what this property owes in photos, at the moment they start.
   *
   * Clock-in is the one instant we know they have arrived and not yet worked —
   * the only time "19 photos are needed" is actionable. The same list used to
   * appear only at completion, after the clean was done and the crew had often
   * left, which is how jobs ended up stranded mid-clean for days.
   * Fires once per screen mount so a pause/resume does not nag.
   */
  function announceRequiredPhotos() {
    if (reqAnnounced || reqTotal === 0 || reqDone >= reqTotal) { askArrivalVideo(); return }
    setReqAnnounced(true)
    Alert.alert(
      `📸 ${t('required_photos_title')}`,
      ti(t('required_photos_on_start'), { n: String(reqTotal - reqDone) }),
      [{ text: t('ok'), onPress: () => { askArrivalVideo() } }]
    )
  }

  /**
   * The company requires the arrival video, and it can't be redone honestly
   * once the clean is under way: ask at the moment they start. Asked, never
   * insisted on: Start has gone through, and Complete says so if it's still
   * missing. Once per screen mount, like the photos above.
   */
  function askArrivalVideo() {
    // A company that rates at arrival: no question, the recorder opens
    // (guideArrival), whether or not the company requires the video.
    if (!arrivalAsked.current && !recordsForOthers && ratesAtArrival && !readOnly) {
      arrivalAsked.current = true
      void guideArrival()
      return
    }
    if (arrivalAsked.current || recordsForOthers || !videosOwed.includes('before')) return
    arrivalAsked.current = true
    Alert.alert(`🎥 ${t('walkthrough_arrival_title')}`, t('walkthrough_arrival_msg'), [
      { text: t('walkthrough_not_now'), style: 'cancel' },
      { text: t('walkthrough_record_arrival'), onPress: () => openWalkthrough('before') },
    ])
  }

  /**
   * Start at a company that rates at arrival (CKS, Catherine 2026-11-17: start
   * the clean, the arrival walk-through opens, then the rating, then the
   * cleaning; lib/stayAsk arrivalStep). The recorder opens on Arrival while the
   * clean has no arrival video; with one already (a teammate's) and no rating,
   * the rating is asked straight away. What the clean has is read live, a few
   * seconds at most: with no answer it counts as no video, so the crew records.
   */
  async function guideArrival() {
    const [hasArrival, rated] = await Promise.all([arrivalVideoNow(), ratedNow()])
    const step = arrivalStep({ hasArrival, rated: stay.saved || rated })
    if (step === 'record') {
      arrivalGuided.current = true
      openWalkthrough('before')
    } else if (step === 'ask') {
      askStayAtArrival(false)
    }
  }

  /** Does the clean have an arrival video (landed, announced by a phone, or on
   *  this one)? null = couldn't tell within the wait. */
  async function arrivalVideoNow(): Promise<boolean | null> {
    const list = (q: PromiseLike<{ data: any; error: any }>) => Promise.resolve(q).then(r => (r.error ? null : (r.data as any[]) ?? []), () => null)
    const lists = await within(Promise.all([
      list(supabase.from('job_videos').select('video_type, duration_seconds').eq('job_id', job.id).eq('video_type', 'before')),
      list(supabase.from('job_videos_on_the_way').select('video_type, duration_seconds').eq('job_id', job.id)),
      queuedJobVideos(job.id).catch(() => null),
    ]), 4000)
    return lists ? arrivalOnClean(lists) : null
  }

  /** Is a rating on the clean already? null = couldn't tell within the wait. */
  async function ratedNow(): Promise<boolean | null> {
    const res = await within(Promise.resolve(supabase.from('jobs').select('stay_rating').eq('id', job.id).maybeSingle()), 4000)
    if (!res || res.error) return null
    return !!(res.data as any)?.stay_rating
  }

  function openWalkthrough(type: WalkthroughType | null) {
    setWalkthroughFor(type)
    setShowWalkthrough(true)
  }

  /** A checklist line's name, in the crew's language. */
  function lineLabel(item: any): string {
    return item.labelKey ? t(item.labelKey) : (item.room ? `${tx(item.room)} — ${tx(item.title)}` : tx(item.title))
  }

  /** Does the line take a video clip (optional or required)? */
  function takesVideo(item: any): boolean {
    return (item.video_mode === 'optional' || item.video_mode === 'required') && !!item.jobItemId
  }

  // Under a video line's wording: Video required / Clip saved · uploading / Clip uploaded.
  // An optional line with no clip says nothing: its button is there.
  function lineVideoNote(item: any) {
    const st = item.jobItemId ? lineClips[item.jobItemId] : undefined
    if (!st && item.video_mode !== 'required') return null
    return (
      <Text style={{ fontSize: 9, color: st ? '#059669' : TEAL, fontWeight: '700', marginTop: 2 }}>
        🎥 {t(st === 'uploaded' ? 'line_video_uploaded' : st === 'sending' ? 'line_video_sending' : 'video_required_short')}
      </Text>
    )
  }

  // Under a trainee line's wording (lib/traineeLines): only trainees and the
  // office get these lines, and the office sees them among the rest.
  // A trainee line that asks for a photo says so until one is taken.
  function traineeChip(item: any) {
    if (!isTraineeLine(item)) return null
    const chip = <View style={styles.traineeChip}><Text style={styles.traineeChipText}>{t('trainee_line')}</Text></View>
    if (!asksForPhoto(item) || itemPhotos[item.id] > 0) return chip
    return (
      <View style={{ flexDirection: 'row', gap: 4 }}>
        {chip}
        <View style={styles.traineeChip}><Text style={styles.traineeChipText}>📷 {t('trainee_photo_asked')}</Text></View>
      </View>
    )
  }

  // The photo button for a trainee line that asks for one, on the rows that
  // have none of their own (a Check line, a room done as a whole). Never
  // required: the photo never holds up Complete.
  function askedPhotoButton(item: any) {
    if (!asksForPhoto(item)) return null
    return (
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('trainee_photo_asked')}
        style={[styles.itemPhotoBtn, itemPhotos[item.id] > 0 && styles.itemPhotoBtnDone]}
        onPress={() => { setActivePhotoItem(item); setShowPhotos(true) }}>
        <Text style={styles.itemPhotoBtnText}>{itemPhotos[item.id] > 0 ? `📷 ${itemPhotos[item.id]}` : '📷'}</Text>
      </TouchableOpacity>
    )
  }

  // A video line's record button, beside its photo button.
  function lineVideoButton(item: any) {
    const st = item.jobItemId ? lineClips[item.jobItemId] : undefined
    return (
      <TouchableOpacity disabled={readOnly} onPress={() => openLineRecorder(item)}
        accessibilityRole="button" accessibilityLabel={t('line_video_record')}
        style={[styles.itemPhotoBtn, st && styles.itemPhotoBtnDone, !st && item.video_mode === 'required' && { borderColor: TEAL, borderWidth: 1.5 }, readOnly && { opacity: 0.5 }]}>
        <Text style={styles.itemPhotoBtnText}>{st ? '🎥 ✓' : item.video_mode === 'required' ? '🎥!' : '🎥'}</Text>
      </TouchableOpacity>
    )
  }

  /** Record the clip a checklist line asks for (WalkthroughScreen's line mode). */
  function openLineRecorder(item: any) {
    if (!item?.jobItemId || readOnly) return
    setLineFor(item)
  }

  /** A required clip for a Do line was saved: it ticks the line, as a photo does a
   *  photo line. An optional clip ticks nothing; a Check line and a question are
   *  still answered by the crew. */
  function lineClipSaved(item: any, seconds: number) {
    refreshQueuedLineClips()
    if (seconds < LINE_CLIP_MIN_SECONDS || item.video_mode !== 'required' || item.item_kind === 'verify'
      || questionType(item) || checked[item.id]) return
    setChecked(prev => ({ ...prev, [item.id]: true }))
    saveCheckItem(item, true)
  }

  /** Save (or clear) a question's answer, through the outbox like a tick so it
   *  holds with no signal. Answering completes the line (lib/lineAnswers). */
  async function saveAnswer(item: any, answer: string | null) {
    if (!item?.jobItemId) return
    checklistLoads.edited()
    const before = { answer: item.answer ?? null, checked: !!checked[item.id] }
    setChecklist(prev => prev.map(i => (i.id === item.id ? { ...i, answer } : i)))
    setChecked(prev => ({ ...prev, [item.id]: answer != null }))
    const { error } = await writeThrough({
      table: 'job_checklist_items', op: 'update', match: { id: item.jobItemId },
      values: answerWrite(answer, user.id, new Date().toISOString()),
    })
    if (error) {
      setChecklist(prev => prev.map(i => (i.id === item.id ? { ...i, answer: before.answer } : i)))
      setChecked(prev => ({ ...prev, [item.id]: before.checked }))
      Alert.alert(t('error'), t('could_not_save'))
    }
  }

  function setAnswerDraft(id: string, value: string) {
    answerDraftsRef.current = { ...answerDraftsRef.current, [id]: value }
    setAnswerDrafts(answerDraftsRef.current)
  }

  /** A typed answer, finished (blur or Done): saved if it changed; one the server
   *  would refuse is refused here, and the saved answer stays. */
  function commitAnswer(item: any): Promise<void> | undefined {
    const raw = answerDraftsRef.current[item.id]
    if (raw === undefined) return
    const { [item.id]: _done, ...rest } = answerDraftsRef.current
    answerDraftsRef.current = rest
    setAnswerDrafts(rest)
    const type = questionType(item)
    if (!type) return
    const n = normaliseAnswer(type, raw)
    if (!n.ok) {
      Alert.alert(t('error'), t(n.reason === 'too_long' ? 'answer_too_long' : 'answer_number_invalid'))
      return
    }
    if (n.value === (item.answer ?? null)) return
    return saveAnswer(item, n.value)
  }

  /** Every answer still being typed, saved before Complete asks the gate. */
  async function commitAllAnswers() {
    const drafts = answerDraftsRef.current
    await Promise.all(checklist.filter((i: any) => drafts[i.id] !== undefined).map((i: any) => commitAnswer(i)))
  }

  // A question line: its answer control in place of the checkbox. Photos and a
  // clip as on any line; the office's problem answer is never shown here.
  function questionRow(item: any) {
    const type = questionType(item)
    const answered = item.answer != null
    const draft = answerDrafts[item.id]
    return (
      <View key={item.id} style={styles.checkItem}>
        <View style={{ flex: 1, gap: 6 }}>
          <View>
            <Text style={styles.checkLabel}>{item.labelKey ? t(item.labelKey) : tx(item.title)}</Text>
            {traineeChip(item)}
            {item.level === 'required' && !answered && (
              <Text style={{ fontSize: 9, color: TEAL, fontWeight: '700', marginTop: 2 }}>{t('answer_required_short')}</Text>
            )}
            {item.requires_photo && !itemPhotos[item.id] && (
              <Text style={{ fontSize: 9, color: TEAL, fontWeight: '700', marginTop: 2 }}>{t('photo_required_short')}</Text>
            )}
            {takesVideo(item) && lineVideoNote(item)}
          </View>
          {type === 'yes_no' ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {(['yes', 'no'] as const).map(v => {
                const on = item.answer === v
                return (
                  <TouchableOpacity key={v} disabled={readOnly} onPress={() => { saveAnswer(item, on ? null : v) }}
                    accessibilityRole="button" accessibilityState={{ selected: on }}
                    style={[styles.answerPill, on && styles.answerPillOn, readOnly && !on && { opacity: 0.5 }]}>
                    <Text style={[styles.answerPillText, on && styles.answerPillTextOn]}>{t(v)}</Text>
                  </TouchableOpacity>
                )
              })}
            </View>
          ) : (
            <TextInput
              editable={!readOnly}
              value={draft ?? item.answer ?? ''}
              onChangeText={v => setAnswerDraft(item.id, v)}
              onBlur={() => { commitAnswer(item) }}
              onSubmitEditing={() => { commitAnswer(item) }}
              placeholder={t(type === 'number' ? 'answer_number_ph' : 'answer_text_ph')}
              placeholderTextColor="#9CA3AF"
              keyboardType={type === 'number' ? 'decimal-pad' : 'default'}
              multiline={type === 'text'}
              blurOnSubmit
              returnKeyType="done"
              maxLength={type === 'text' ? ANSWER_MAX : 24}
              style={[styles.answerInput, type === 'text' && styles.answerInputText, answered && draft === undefined && styles.answerInputDone]}
            />
          )}
        </View>
        <TouchableOpacity
          style={[styles.itemPhotoBtn, itemPhotos[item.id] > 0 && styles.itemPhotoBtnDone, item.requires_photo && !itemPhotos[item.id] && { borderColor: TEAL, borderWidth: 1.5 }]}
          onPress={() => { setActivePhotoItem(item); setShowPhotos(true) }}
        >
          <Text style={styles.itemPhotoBtnText}>{itemPhotos[item.id] > 0 ? `📷 ${itemPhotos[item.id]}` : item.requires_photo ? '📷!' : '📷'}</Text>
        </TouchableOpacity>
        {takesVideo(item) && lineVideoButton(item)}
      </View>
    )
  }

  /** Complete stopped for lines that ask for a video clip: name them, and open the recorder on the first. */
  function alertVideoLinesNeeded(left: VideoLineBlocker[]) {
    const items = left.map(b => checklist.find((i: any) => i.jobItemId === b.checklist_item_id))
    const lines = left.map((b, idx) => {
      const item = items[idx]
      return item ? lineLabel(item) : (b.room ? `${tx(b.room)} — ${tx(b.task ?? '')}` : tx(b.task ?? ''))
    })
    const first = items.find(Boolean)
    Alert.alert(`🎥 ${t('line_video_required_title')}`, `${t('line_videos_missing_msg')}\n\n• ${lines.join('\n• ')}`, [
      ...(first && !readOnly ? [{ text: t('line_video_record'), onPress: () => openLineRecorder(first) }] : []),
      { text: t('cancel'), style: 'cancel' as const },
    ])
  }

  /** Complete stopped for these videos: say which, and open the recorder on the first. */
  function alertVideosNeeded(types: WalkthroughType[]) {
    const label = (x: WalkthroughType) => t(x === 'before' ? 'walkthrough_type_before' : 'walkthrough_type_after')
    Alert.alert(`🎥 ${t('walkthrough_required_title')}`, ti(t('walkthrough_required_msg'), { list: types.map(label).join(', ') }), [
      { text: t(types[0] === 'before' ? 'walkthrough_record_arrival' : 'walkthrough_record_finished'), onPress: () => openWalkthrough(types[0]) },
      { text: t('cancel'), style: 'cancel' },
    ])
  }

  // Daily mode: start the clean for status + photo proof only — no per-job
  // time entry (hours come from the day's shift on the Dashboard).
  async function startJobDaily() {
    setSaving(true)
    // started_at = the tap, not the moment the outbox delivers it: offline
    // Starts replay later, and the server would otherwise stamp the replay.
    // The server keeps it only on the move into in_progress and only if
    // plausible (rinsebase-app migration 20261009170000) — needs that
    // migration live before this ships, or PostgREST refuses the column.
    const at = new Date().toISOString()
    const res = await writeThrough({ table: 'jobs', op: 'update', match: { id: job.id }, matchIn: { status: STARTABLE }, values: { status: 'in_progress', started_at: at } })
    // The clock runs from the tap. Delivered, it takes the server's start, which
    // is earlier when a teammate had already started this job.
    setJobStartAt(at)
    if (!res.queued && !res.error) {
      cachedRead(checkFirstStartRead(job.id))
        .then(r => { const s = (r.data as any)?.started_at; if (s) setJobStartAt(s) })
        .catch(() => {})
    }
    onStatusChange(job, 'in_progress')
    setSaving(false)
    announceRequiredPhotos()
  }

  // "On my way" — one tap tells dispatch (and the client portal, which already
  // shows "On the way") the crew is heading to this job, and starts GPS now so
  // they appear moving on the dispatch map BEFORE they arrive. No time entry /
  // no pay yet — that begins at clock-in when they get there.
  async function handleOnMyWay() {
    setSaving(true)
    // Set en_route FIRST, then start tracking — location broadcasting is now
    // gated on being actively working (clocked in OR en_route/in_progress), so
    // the status must be committed before startLocationTracking checks it.
    const { error } = await writeThrough({ table: 'jobs', op: 'update', match: { id: job.id }, matchIn: { status: EN_ROUTE_FROM }, values: { status: 'en_route' } })
    if (error) { setSaving(false); Alert.alert(t('error'), t('en_route_failed')); return }
    onStatusChange(job, 'en_route')
    startLocationTracking(user, { requestBackground: true }).catch(() => {})
    setSaving(false)
  }

  async function handlePause() {
    setShowPauseModal(true)
  }

  // Complete, as its button asks it: an inspection goes to its form (it is
  // closed by filing a result); anything else is asked first, with the time on
  // the clock. The button, clocked in, stranded or paused, and the Pause
  // sheet's "I'm finished".
  function askComplete() {
    if (isInspection) { setShowInspection(true); return }
    // elapsedMinutes is the sum of CLOSED entries once the timer stops, so it
    // stays accurate for a stranded or paused clean; only shown when there is
    // actually time on the clock.
    // Which clean, by name: units of one building can look alike on a phone,
    // and Complete stops that clean's clock (Busy Bees, 2026-12-07).
    Alert.alert(
      t('complete_job_confirm'),
      [propLabel, elapsedMinutes > 0 ? `${t('total_time')}: ${fmtDuration(elapsedMinutes)}` : ''].filter(Boolean).join('\n'),
      [
        { text: t('cancel'), style: 'cancel' },
        { text: t('complete_job'), onPress: completeJob }
      ],
    )
  }

  // "I'm finished" on the Pause sheet: not a pause, the Complete (which clocks
  // out itself). No pause reason is written. The sheet closes first: iOS drops
  // an alert raised while a sheet is still closing.
  function finishFromPause() {
    setShowPauseModal(false)
    setPauseReason('')
    setTimeout(askComplete, 650)
  }

  async function confirmPause() {
    if (!pauseReason) { Alert.alert(t('select_reason')); return }
    setSaving(true)
    const now = new Date()
    const mins = (now.getTime() - new Date(activeEntry.clocked_in_at).getTime()) / 60000
    const paused = {
      clocked_out_at: now.toISOString(),
      pause_reason: pauseReason,
      duration_minutes: Math.round(mins),
    }
    const { error: pauseErr } = await writeThrough({
      table: 'job_time_entries', op: 'update', match: { id: activeEntry.id }, values: paused,
    })
    if (pauseErr) {
      setSaving(false)
      Alert.alert(t('error'), t('clock_out_failed'))
      return
    }
    // Paused on screen at once (Resume), and kept so by any older answer.
    tracker.punched({ ...activeEntry, ...paused }, user).catch(() => {})
    setShowPauseModal(false)
    setPauseReason('')
    loadTimeEntries()
    setSaving(false)
  }

  // A server answer that means "no signal" rather than "no": the phone can't
  // queue these two (they decide on the server), so say so plainly.
  function unfinishedError(error: any): string {
    const m = String(error?.message ?? '')
    if (!m || /network|fetch|timed? ?out|abort|offline/i.test(m)) return t('cant_finish_offline')
    return m
  }

  // "Can't finish today": on a per-clean clock, stop this person's clock first
  // (the same write as Pause, noted "Can't finish today"), then the server
  // pauses the clean and tells the office. Nothing else on the clean changes.
  async function confirmCantFinish() {
    if (!cantReason) { Alert.alert(t('select_reason')); return }
    setSaving(true)
    if (!dailyMode && activeEntry && activeEntry.user_id === user.id && !activeEntry.clocked_out_at) {
      const now = new Date()
      const closed = {
        clocked_out_at: now.toISOString(),
        pause_reason: CANT_FINISH_PAUSE_NOTE,
        duration_minutes: Math.round((now.getTime() - new Date(activeEntry.clocked_in_at).getTime()) / 60000),
      }
      const { error: closeErr } = await writeThrough({
        table: 'job_time_entries', op: 'update', match: { id: activeEntry.id }, values: closed,
      })
      if (closeErr) {
        setSaving(false)
        Alert.alert(t('error'), t('clock_out_failed'))
        return
      }
      tracker.punched({ ...activeEntry, ...closed }, user).catch(() => {})
    }
    const { data, error } = await supabase.rpc('mark_clean_unfinished', {
      p_job_id: job.id, p_reason: cantReason, p_note: cantNote.trim() ? cantNote.trim().slice(0, 500) : null,
    })
    setSaving(false)
    loadTimeEntries()
    if (error) { Alert.alert(t('error'), unfinishedError(error)); return }
    setUnfinishedAt((data as any)?.unfinished_at ?? new Date().toISOString())
    setShowCantFinish(false)
    setCantReason('')
    setCantNote('')
    Alert.alert('⏸ ' + t('cant_finish'), t('cant_finish_sent'))
  }

  // Continue a paused clean on a day shift (no punch: the shift is the pay).
  async function handleContinueDaily() {
    setSaving(true)
    const { error } = await supabase.rpc('resume_unfinished_clean', { p_job_id: job.id })
    setSaving(false)
    if (error) { Alert.alert(t('error'), unfinishedError(error)); return }
    setUnfinishedAt(null)
  }

  async function handleResume() {
    if (!(await passLocationOn(handleResume))) return
    if (!(await passClockInLocation(handleResume))) return
    const gate = clockInGate.current
    clockInGate.current = null
    setSaving(true)
    // Client-minted id, same as clock-in: offline the resume queues instead of
    // failing, and replays idempotently.
    const entry = {
      id: uuid4(),
      tenant_id: user.tenant_id, job_id: job.id, user_id: user.id,
      clocked_in_at: new Date().toISOString(), entry_type: 'work',
      ...clockInFields(gate),
    }
    const { error: resumeErr } = await writeThrough({
      table: 'job_time_entries', op: 'upsert', onConflict: 'id', values: entry,
    })
    // 23505: already running here (resumed from the web, or a second tap).
    const running = resumeErr?.code === '23505' ? await fetchOpenEntry(user.id) : null
    if (resumeErr && !running) {
      setSaving(false)
      clockInRefused(resumeErr)
      return
    }
    tracker.punched(running ?? entry, user).catch(() => {})
    startLocationTracking(user, { requestBackground: true }).catch(() => {})
    loadTimeEntries()
    setSaving(false)
    // Back on a clean that was paused ("Can't finish today"): it isn't any
    // more. No signal leaves it paused on the server; the punch still counts.
    if (unfinishedAt) {
      Promise.resolve(supabase.rpc('resume_unfinished_clean', { p_job_id: job.id }))
        .then(({ error }: any) => { if (!error) setUnfinishedAt(null) })
        .catch(() => {})
    }
  }

  // Lead-owned sign-off: only the job's flagged lead completes; owner/manager
  // always can; solo crew or a roster with no lead flagged falls back to any
  // assignee (a job must never be stuck waiting on a lead that was never set).
  // Fails OPEN on lookup errors — flaky signal must not strand a crew, and the
  // DB gate remains the source of truth for the photo requirements. With the
  // link not answering it isn't asked at all (the same answer, 15 s sooner).
  async function canSignOffAsViewer(answering: boolean): Promise<boolean> {
    if (user?.role === 'owner' || user?.role === 'admin' || user?.role === 'manager') return true
    if (!answering) return true
    const { data: roster, error } = await supabase
      .from('job_assignments')
      .select('user_id, is_lead')
      .eq('job_id', job.id)
    if (error || !roster || roster.length === 0) return true
    const mine = roster.find((a: any) => a.user_id === user?.id)
    if (!mine) return true
    const hasLead = roster.some((a: any) => a.is_lead)
    if (!hasLead || roster.length === 1) return true
    return !!mine.is_lead
  }

  // "How did the guests leave it?" at Complete (lib/stayAsk): on a clean that
  // shows the rating card and has no rating, until it's answered (Skip, or a
  // rating saved; just closing it asks again next time), and always while a
  // 1-4 star pick is left unsaved. Resolves true to carry on (rated or
  // skipped), false to stop (the sheet closed, or the save refused).
  async function askStayFirst(): Promise<boolean> {
    const askedBefore = stayAskedHere.current || await stayAskedBefore(job.id)
    const lowUnsaved = lowPickUnsaved({ rating: stay.value.rating, saved: stay.saved, dirty: stay.dirty })
    if (!asksAtComplete({ shows: stayShows && !readOnly, rated: stay.saved, askedBefore, lowUnsaved })) return true
    return new Promise<boolean>(resolve => {
      stayAnswer.current = resolve
      stayGo.current = null
      setStayAskMode('complete')
      setStayAskOpen(true)
    })
  }
  // Right after a Finished walkthrough video is saved (WalkthroughScreen
  // onSaved; CKS 2026-11-13, lib/stayAsk asksAfterVideo): on a clean that
  // shows the rating card and has no rating, the recorder closes and the ask
  // opens on this screen, with Save and no way out but a rating (no Skip, no
  // back button; Todd 2026-11-13). true = the recorder is closed.
  // At a company that rates at arrival, an Arrival video asks the same way
  // ('arrival': the photos are the only way under 5 stars, CKS 2026-11-17).
  function askStayAfterVideo(type: WalkthroughType): boolean {
    arrivalGuided.current = false
    if (stayAskOpen || !asksAfterVideo({ type, shows: stayShows && !readOnly, rated: stay.saved, atArrival: ratesAtArrival })) return false
    setShowWalkthrough(false)
    if (videoEnabled && !isTask) loadVideosOwed()
    setStayAskVideoSaved(true)
    setStayAskMode(type === 'before' ? 'arrival' : 'video')
    setStayAskOpen(true)
    return true
  }
  // The ask at arrival without a saved Arrival video: the clean already had
  // one at Start (a teammate's), or Start's recorder was left without one.
  function askStayAtArrival(videoSaved: boolean) {
    if (stayAskOpen) return
    setStayAskVideoSaved(videoSaved)
    setStayAskMode('arrival')
    setStayAskOpen(true)
  }
  // Start's recorder left without a video saved from it: the rating still
  // comes now, before the cleaning, on a clean that shows the card and has none.
  function leftArrivalRecorder() {
    if (!arrivalGuided.current) return
    arrivalGuided.current = false
    if (stayShows && !readOnly && !stay.saved) askStayAtArrival(false)
  }
  // The ask's three answers. Save: the rating through the outbox (a saved
  // rating is remembered); at Complete a refusal stops the Complete. Skip: the
  // ask is answered, remembered on this phone. Closing (Android's back, only
  // when the sheet lets it, StayAskModal): nothing is remembered, so the next
  // Complete asks again. (After a video the sheet offers neither Skip nor
  // closing: only Save, and a refused save, which closes it to say why.)
  // No photos to add (confirmed in the sheet, CKS 2026-11-16) is a Save with
  // the office's flag: photosSkipped.
  async function saveStayAsk(opts?: { photosSkipped?: boolean }) {
    const { error } = await stay.save(opts)
    if (stayAskMode === 'complete') answerStayAsk(!error)
    else setStayAskOpen(false)
    if (error) setTimeout(() => Alert.alert(t('error'), error.message || String(error)), 650)
  }
  function skipStayAsk() {
    stayAskedHere.current = true
    rememberStayAsked(job.id).catch(() => {})
    if (stayAskMode === 'complete') answerStayAsk(true)
    else setStayAskOpen(false)
  }
  function closeStayAsk() {
    if (stayAskMode === 'complete') answerStayAsk(false)
    else setStayAskOpen(false)
  }
  // The answer waits for the sheet to finish closing: an alert the Complete
  // raises next (a missing photo, "saved offline") doesn't show on iOS while a
  // modal is still going away.
  function answerStayAsk(go: boolean) {
    if (!stayAnswer.current || stayGo.current !== null) return
    stayGo.current = go
    setStayAskOpen(false)
    setTimeout(stayAskGone, 600)
  }
  // The stay rating's Take photos (lib/stayPhotos): the photo screen on
  // Before. From the ask the sheet stays open underneath (the photo screen
  // takes this screen's place), so it's back, a Complete still waiting on it,
  // when the photo screen closes and the count is re-read.
  function takeStayPhotos() {
    setActivePhotoItem(null)
    setPhotosType('before')
    setShowPhotos(true)
  }
  function stayAskGone() {
    const resolve = stayAnswer.current
    if (!resolve || stayGo.current === null) return
    stayAnswer.current = null
    resolve(stayGo.current)
  }

  async function completeJob() {
    // An answer still being typed goes first: the gate reads the saved ones.
    await commitAllAnswers()
    // An inspection is closed by FILING ITS RESULT, not by a generic Complete.
    // Marking it done with no result would produce a visit that counts for
    // nothing: QualityReport only counts inspections with a recorded result, so
    // it would vanish from first-pass yield instead of quietly passing.
    if (isInspection) {
      Alert.alert(t('insp_result_first'), t('insp_result_first_msg'), [
        { text: t('cancel'), style: 'cancel' },
        { text: t('insp_open_form'), onPress: () => setShowInspection(true) },
      ])
      return
    }
    // Not on this clean: the completion would change nothing on the server.
    if (completeNotOnClean) {
      Alert.alert(t('error'), t('not_on_this_clean'))
      return
    }
    // A note for the office holding a client portal link isn't sent
    // (lib/crewOfficeNotes PORTAL_LINK): said before anything else happens.
    if (hasPortalLink(notes)) {
      Alert.alert(t('error'), t('office_note_portal_link'))
      return
    }
    // Photo requirements — cleans only; laundry runs have no property to
    // photograph (their proof is the reconciliation form).
    if (isTask) { await completeJobNoPhotoCheck(); return }

    // On a link that has stopped answering (one bar, no data), each live step
    // below waited out its deadline before failing open: the lead check 15 s,
    // Check first 8 s, the uploads 10 s, the gate 30 s, then the clock-out's
    // write 30 s, about a minute and a half, much of it with no spinner.
    // Asked once here (netFetch linkAnswering(): a probe only after an old
    // failure); without an answer each step fails open at once, as it did at
    // its deadline, and the Complete queues in the outbox.
    setSaving(true)
    const answering = await linkAnswering()
    setSaving(false)

    if (!(await canSignOffAsViewer(answering))) {
      Alert.alert(`🔒 ${t('lead_signoff_title')}`, t('lead_signoff_msg'))
      return
    }

    // How did the guests leave it? Asked here, after the sign-off check, so
    // only someone who can close the clean is asked; never twice for a clean.
    // A rating it saves goes through the outbox ahead of this Complete.
    if (!(await askStayFirst())) return

    // Check first, by the phone's own copy, fresh: every line ticked and a
    // photo line's photo taken (one still on the phone counts). Offline the
    // gate below can't be asked and the Complete is queued; a refusal by the
    // server's gate would then park it. Only where the company turned it on;
    // a read that fails blocks nothing. On a bar too weak to answer soon, the
    // copy already on screen stands in (at once, with the link not answering).
    // Only at a property that had lines when the screen loaded: every other
    // Complete (most companies have no list) must not wait on a read for one.
    let cf: CheckFirstView | null = null
    if (cfHasLines.current) {
      if (!answering) cf = checkFirst
      else {
        setSaving(true)
        cf = await Promise.race([
          loadCheckFirst().catch(() => null),
          new Promise<CheckFirstView | null>(resolve => setTimeout(() => resolve(checkFirst), 8_000)),
        ])
        setSaving(false)
      }
    }
    if (cf) {
      const left = localBlockers(cf.required, cf.lines, new Set(cf.ticks.map(k => k.line_id)), new Set(Object.keys(cf.photos)),
        startedAt(firstClockIn([...timeEntries, ...(crewClockRows ?? [])]), cf.jobStartedAt))
      if (left.length > 0) {
        alertCheckFirst(left.map(x => ({ body: x.line.body, photo: x.state === 'needs_photo' })))
        return
      }
    }

    // Photos upload in the background, so some may still be on the phone; give
    // them a chance to land now so the gate below sees them. Capped: on one
    // weak bar a full queue can take many minutes, and a Complete tap that
    // silently hangs reads as broken — the gate below says what's going on.
    // Writes queued offline (Check first ticks among them) go too, or the gate
    // would answer from before them. With the link not answering they are
    // started, not waited for.
    setSaving(true)
    try {
      const sending = Promise.all([flushQueue(), flushOutbox(), announceVideos()])
      if (answering) await Promise.race([sending, new Promise(resolve => setTimeout(resolve, 10_000))])
      else sending.catch(() => {})
    } catch { /* offline — handled below */ }

    // Canonical completion gate — the same job_completion_blockers() the web
    // panel calls, so web and mobile can never disagree on what completion
    // requires. RPC error → fail open: the status update below needs signal
    // anyway, and the DB-side backstop enforces once it ships. Not asked with
    // the link not answering: it would fail open after its 30 s deadline.
    const { data: gateBlockers, error: gateErr } = answering
      ? await supabase.rpc('job_completion_blockers', { p_job_id: job.id })
      : { data: null, error: { message: 'link not answering' } }
    setSaving(false)
    let blockers: any[] | null = gateBlockers
    // Photos on this phone that answer every blocker: how many (the crew is told).
    let photosAhead = 0
    // Every blocker is a photo on its way, from this phone or a teammate's:
    // the server holds the clean at the end (completeHeldJob).
    let holdable = false
    if (!gateErr && blockers && blockers.length > 0) {
      // Queued-but-unuploaded photos would clear these blockers the moment
      // they land — keep the offline-aware messaging instead of a dead-end
      // "photo required" that reads as a bug.
      const queued = await pendingStatus(job.id).catch((): PendingStatus => ({ count: 0, serverRejected: 0, lastServerError: null }))
      if (queued.count > 0 && queued.serverRejected > 0) {
        // The server is rejecting the uploads — waiting for signal won't
        // help, so say what's wrong and who can fix it instead.
        Alert.alert(
          `⚠️ ${t('photo_upload_failing_title')}`,
          ti(t('photo_pending_complete_failing_msg'), { error: queued.lastServerError || '?' }),
        )
        return
      }
      // The server knows every phone's photos on their way, a teammate's too
      // (lib/photosOnTheWay): asked first, not holding yet. Everything left on
      // its way: held at the end, after the pet-fee question (auto-invoice
      // reads it when the clean completes). What nothing answers is named
      // below. No answer (no signal, an older server): this phone's own
      // photos, as before.
      const ask: HoldAnswer<any> = answering
        ? await askToHold(false, new Date().toISOString())
        : { kind: 'unavailable' }
      if (ask.kind === 'would_hold' || ask.kind === 'held') {
        // Refused at the last step a moment ago (completeHeldJob): don't go round
        // again now; the crew taps Complete again.
        if (holdRefusedRef.current) { Alert.alert(`📥 ${t('photo_pending_complete_title')}`, t('photo_pending_complete_msg')); return }
        holdable = true
        blockers = []
      } else if (ask.kind === 'clear') {
        blockers = []
      } else if (ask.kind === 'blocked') {
        blockers = ask.blockers
      } else if (queued.count > 0) {
        // Every blocker is a photo this phone is still sending: the Complete
        // goes now, at the tap, and the outbox holds it until they land
        // (lib/outbox), so the crew clocks out instead of waiting out the
        // upload, for hours on one bar (Celebrity Clean, 10/24). Some answered
        // here: the rest are named below, they still have to be done.
        const verdict: WhileUploading<any> = await photosOnPhone(job.id)
          .then(p => completeWhileUploading(blockers!, p))
          .catch(() => ({ kind: 'wait' as const }))
        if (verdict.kind === 'go') {
          photosAhead = queued.count
          blockers = []
        } else if (verdict.kind === 'name') {
          blockers = verdict.left
        } else {
          // Still uploading (signal is fine, the photos are just big) vs. no
          // signal — different advice.
          if (photoQueueActive()) {
            Alert.alert(`⬆️ ${t('photo_uploading_complete_title')}`, ti(t('photo_uploading_complete_msg'), { n: String(queued.count) }))
            return
          }
          Alert.alert(`📥 ${t('photo_pending_complete_title')}`, t('photo_pending_complete_msg'))
          return
        }
      }
    }
    // Required walkthrough videos. With no answer from the gate: what the server
    // says this clean owes, or last said with no signal, less what's on this
    // phone (a Complete queued without them would be refused when it lands, with
    // the crew long gone). The gate itself times out on some companies' data.
    const videosLeft = !gateErr ? videosInBlockers(blockers)
      : answering && videoEnabled && !isTask ? videosFromOwedRows((await cachedRead(videosOwedRead(job.id)).catch(() => ({ data: null }))).data)
      : videosOwed
    if (videosLeft.length > 0) {
      const needed = videosStillOwed(videosLeft, await queuedJobVideos(job.id).catch(() => []))
      if (needed.length > 0) { alertVideosNeeded(needed); return }
      // Recorded here, and the server hasn't heard yet (with no answer from it,
      // the Complete queues behind the record instead).
      if (!gateErr) {
        Alert.alert(`🎥 ${t('walkthrough_sending_title')}`, t('walkthrough_sending_msg'))
        return
      }
    }
    // Lines that ask for a video clip (missing_required_video, lib/lineVideos).
    // With no answer from the gate: the phone's own copy of the lines with no
    // clip anywhere it knows of (a Complete queued past one would be refused
    // when it lands, with the crew long gone). A clip on this phone the server
    // hasn't heard of yet: still sending, as for walkthrough videos.
    {
      const onPhone = await queuedJobVideos(job.id).catch((): QueuedJobVideo[] => [])
      const missing: VideoLineBlocker[] = !gateErr
        ? videoLinesInBlockers(blockers)
        : videoLinesMissing(countedLines(checklist), lineClipStates(lineClipsServer, onPhone))
          .map((i: any) => ({ checklist_item_id: i.jobItemId, room: i.room ?? null, task: i.title ?? null }))
      if (missing.length > 0) {
        const left = missing.filter(b => !(b.checklist_item_id && lineClipOnPhone(b.checklist_item_id, onPhone)))
        if (left.length > 0) { alertVideoLinesNeeded(left); return }
        if (!gateErr) {
          Alert.alert(`🎥 ${t('walkthrough_sending_title')}`, t('walkthrough_sending_msg'))
          return
        }
      }
    }
    // The after photo, with no answer from the gate (no signal, or it failed):
    // by what this phone knows (lib/afterPhotoOffline). Queued without one, the
    // Complete was refused when it landed, five times in a minute, and parked,
    // and some cleans were never completed (iClean, 2026-12-04).
    if (gateErr) {
      // Live where the link answers (briefly: the saved copy after 3 s), else
      // the saved copy at once.
      const known = async (r: CacheRead): Promise<any> => {
        if (!answering) return readCacheEntry(r.key)
        const got = await readSoon(r, 3_000)
        return got.error ? null : got.data
      }
      setSaving(true)
      const noAfterPhoto = await afterPhotoMissingNow(job, {
        setting: () => known(afterPhotoTenantRead(user.tenant_id)),
        savedRows: () => known(itemPhotosRead(job.id)),
        onPhone: () => photosOnPhone(job.id),
        landedHere: () => photosLandedHere(job.id),
      }).catch(() => false)
      setSaving(false)
      if (noAfterPhoto) {
        Alert.alert(
          `📸 ${t('photo_required_alert')}`,
          t('add_after_photo_msg'),
          [
            { text: t('add_photo_btn'), onPress: () => { setActivePhotoItem(null); setShowPhotos(true) } },
            { text: t('cancel'), style: 'cancel' }
          ]
        )
        return
      }
    }
    // What still stops the Complete.
    if (!gateErr && blockers && blockers.length > 0) {
      if (blockers.some((b: any) => b.code === 'no_after_photo')) {
        Alert.alert(
          `📸 ${t('photo_required_alert')}`,
          t('add_after_photo_msg'),
          [
            { text: t('add_photo_btn'), onPress: () => { setActivePhotoItem(null); setShowPhotos(true) } },
            { text: t('cancel'), style: 'cancel' }
          ]
        )
        return
      }

      const missingBlockers = blockers.filter((b: any) => b.code === 'missing_required_photo')
      if (missingBlockers.length > 0) {
        // Prefer the local checklist item for localized labels; fall back to
        // the room/task the gate returned.
        const missingItems = missingBlockers
          .map((b: any) => checklist.find((i: any) => i.jobItemId === b.checklist_item_id))
        const lines = missingBlockers.map((b: any, idx: number) => {
          const item = missingItems[idx]
          return item ? (item.labelKey ? t(item.labelKey) : (item.room ? `${tx(item.room)} — ${tx(item.title)}` : tx(item.title))) : (b.room ? `${tx(b.room)} — ${tx(b.task)}` : tx(b.task))
        })
        const firstItem = missingItems.find(Boolean)
        Alert.alert(
          `📸 ${t('photo_required_alert')}`,
          `${t('item_photos_missing_msg')}\n\n• ${lines.join('\n• ')}`,
          [
            { text: t('add_photo_btn'), onPress: () => { setActivePhotoItem(firstItem ?? null); setShowPhotos(true) } },
            { text: t('cancel'), style: 'cancel' }
          ]
        )
        return
      }

      // Named property shots (Photos screen → Required photos). Listed by area
      // so the crew knows which rooms to go back to, and the button drops them
      // straight into the shot list rather than a generic photo screen.
      const missingAreas = blockers.filter((b: any) => b.code === 'missing_required_area_photo')
      if (missingAreas.length > 0) {
        const lines = missingAreas.map((b: any) => (b.room ? `${tx(b.room)} — ${tx(b.task)}` : tx(b.task)))
        Alert.alert(
          `📸 ${t('photo_required_alert')}`,
          `${t('required_area_photos_missing_msg')}\n\n• ${lines.join('\n• ')}`,
          [{ text: t('ok'), onPress: () => {
            const opens: Record<string, boolean> = {}
            for (const b of missingAreas) {
              const ev = evidence.find((x: any) => x.id === b.requirement_id)
              if (ev) opens[ev.room_id || '__other__'] = true
            }
            setOpenRooms(prev => ({ ...prev, ...opens }))
          } }]
        )
        return
      }

      // Phase 3 (opt-in per tenant): items marked Required on the turnover
      // checklist must be ticked (or their room signed off, or answered as an
      // issue). List the rooms and pop them open — the work is on this screen.
      const requiredLeft = blockers.filter((b: any) => b.code === 'unchecked_required_item')
      if (requiredLeft.length > 0) {
        // Rooms of the unticked lines; a question by name ("Answer: …", lib/lineAnswers).
        const roomsLeft = requiredItemBullets(requiredLeft, checklist, {
          room: (r: string) => tx(r),
          answer: (item: any, task: string) => ti(t('answer_needed_line'), { task: tx(item?.title ?? task) }),
        })
        const affected = checklist.filter((i: any) => requiredLeft.some((b: any) => b.checklist_item_id === i.jobItemId))
        Alert.alert(
          `☑️ ${t('required_items_missing_title')}`,
          `${t('required_items_missing_msg')}\n\n• ${roomsLeft.join('\n• ')}`,
          [{ text: t('ok'), onPress: () => {
            const opens: Record<string, boolean> = {}
            for (const i of affected) if (i.room_uid) opens[i.room_uid] = true
            setOpenRooms(prev => ({ ...prev, ...opens }))
          } }]
        )
        return
      }

      // Laundry runs: cash reconciliation is required (and must tie out)
      // before the run can be completed — offer to open the laundry form.
      if (blockers.some((b: any) => b.code === 'laundry_cash_missing' || b.code === 'laundry_cash_mismatch')) {
        const mismatch = blockers.some((b: any) => b.code === 'laundry_cash_mismatch')
        Alert.alert(
          `💵 ${t('laundry_cash_required_title')}`,
          mismatch ? t('laundry_cash_mismatch_block_msg') : t('laundry_cash_required_msg'),
          [
            { text: t('laundry_open_form'), onPress: () => setShowLaundry(true) },
            { text: t('cancel'), style: 'cancel' }
          ]
        )
        return
      }

      // Check first lines (check_first_unticked / check_first_photo_missing;
      // task = the line's wording, requirement_id = its id). Named, and the
      // card on top is where they're done. A line this phone has already
      // ticked is still on its way (the outbox): say so rather than ask again.
      const cfLeft = blockers.filter((b: any) => b.code === 'check_first_unticked' || b.code === 'check_first_photo_missing')
      if (cfLeft.length > 0) {
        const doneHere = (b: any) => b.code === 'check_first_unticked'
          ? !!cf?.ticks.some(k => k.line_id === b.requirement_id)
          : !!cf?.photos[b.requirement_id]
        if (cfLeft.every(doneHere)) { Alert.alert('📡', t('queued_offline')); return }
        alertCheckFirst(cfLeft.filter((b: any) => !doneHere(b))
          .map((b: any) => ({ body: String(b.task ?? ''), photo: b.code === 'check_first_photo_missing' })))
        return
      }

      // Any other blocker code (future gate rules): block instead of silently
      // falling through — web and mobile must never disagree on completion.
      Alert.alert(t('error'), t('completion_blocked_generic'))
      return
    }

    // Pets — asked last, once every blocker has cleared, so nobody answers a
    // billing question on a clean they are about to be sent back to finish.
    // Skipped when they already ticked the toggle mid-clean: they have answered.
    if (!petFeeApplied && (petFriendly || petFee > 0)) {
      if (await askPetFee() === 'yes') {
        details.flagEdited()
        setPetFeeApplied(true)
        // ORDER MATTERS. auto-invoice fires from a DB trigger on the status
        // change to 'completed' and reads jobs.pet_fee_applied at that moment,
        // so this write has to land first or the fee misses the invoice
        // entirely. Offline the outbox replays strictly FIFO, which preserves
        // the same ordering on reconnect.
        const { error } = await writeThrough({
          table: 'jobs', op: 'update', match: { id: job.id }, values: { pet_fee_applied: true },
        })
        if (error) {
          setPetFeeApplied(false)
          // Don't complete on a failed pet write: completing now would bill the
          // clean without the fee, and the fee cannot be added afterwards
          // without editing an already-issued invoice.
          Alert.alert(t('error'), error.message)
          return
        }
      }
    }

    if (holdable) { await completeHeldJob(); return }
    await completeJobNoPhotoCheck(photosAhead)
  }

  // complete_when_photos_land (lib/photosOnTheWay), with this phone's own
  // photos still queued for the clean. hold false only asks. No signal, or a
  // server without it yet, answers 'unavailable'.
  async function askToHold(hold: boolean, completedAt: string): Promise<HoldAnswer<any>> {
    try {
      const onPhone = await photosOnTheWay(job.id).catch(() => [])
      const { data, error } = await supabase.rpc('complete_when_photos_land', {
        p_job_id: job.id, p_completed_at: completedAt, p_on_phone: onPhone, p_hold: hold,
      })
      return readHoldAnswer(data, error)
    } catch {
      return { kind: 'unavailable' }
    }
  }

  // Every blocker was a photo on its way (completeJob asked): clocked out at
  // the tap, then the server holds the clean, closing every other clock on it,
  // and completes it with this tap's time and name when the photos land. The
  // crew's note and a return visit are saved as a Complete carries them.
  async function completeHeldJob() {
    setSaving(true)
    const completedAt = new Date().toISOString()
    // Before the hold: its last photo completes the clean on the server, maybe
    // while this is still asking, and the guest-ready email reads the note then.
    const noteFirst = clientNoteValues(clientNote, clientNoteSavedRef.current)
    if ('guest_ready_note' in noteFirst) {
      const { error } = await writeThrough({ table: 'jobs', op: 'update', match: { id: job.id }, values: noteFirst })
      if (error) { setSaving(false); Alert.alert(t('error'), error.message); return }
      clientNoteSavedRef.current = !!noteFirst.guest_ready_note
    }
    if (!(await clockOutActive())) { setSaving(false); return }
    const held = await askToHold(true, completedAt)
    // Landed meanwhile: an ordinary Complete.
    if (held.kind === 'clear') { await sendComplete(completedAt, 0); return }
    if (held.kind !== 'held') {
      setSaving(false)
      // Something new to do (a photo now presumed lost): named, from the top.
      if (held.kind === 'blocked') {
        holdRefusedRef.current = true
        try { await completeJob() } finally { holdRefusedRef.current = false }
        return
      }
      Alert.alert(`📥 ${t('photo_pending_complete_title')}`, t('photo_pending_complete_msg'))
      return
    }
    const extra = { ...(await boxNoteValues()), ...returnVisitValues(job, needsReturn) }
    if (Object.keys(extra).length > 0) {
      const { error } = await writeThrough({ table: 'jobs', op: 'update', match: { id: job.id }, values: extra })
      if (error) Alert.alert(t('error'), error.message)
    }
    // (Completed already: the last photo landed while it was being held. Nothing to say.)
    const { teammates, mine } = whoHasThePhotos(held.waitingOn, user?.id)
    if (held.completed) { /* done */ }
    else if (teammates.length > 0) {
      Alert.alert(`✅ ${t('complete_held_title')}`, [
        ti(t('complete_held_msg'), { names: teammates.join(' & ') }),
        mine > 0 ? ti(t('complete_held_yours_too'), { n: String(mine) }) : null,
      ].filter(Boolean).join('\n\n'))
    } else if (mine > 0) {
      Alert.alert(`✅ ${t('complete_photos_uploading_title')}`, ti(t('complete_photos_uploading_msg'), { n: String(mine) }))
    }
    maybeStopLocationTracking(user).catch(() => {})
    onStatusChange(job, 'completed')
    onBack()
    setSaving(false)
  }

  // "Check first: tick these before completing", naming the lines, then back
  // to the card at the top of the screen.
  function alertCheckFirst(left: { body: string; photo: boolean }[]) {
    const list = (photo: boolean) => left.filter(x => x.photo === photo).map(x => tx(x.body))
    const todo = list(false), photos = list(true)
    const msg = [
      todo.length ? ti(t('check_first_blocked_unticked'), { list: `\n\n• ${todo.join('\n• ')}` }) : null,
      photos.length ? ti(t('check_first_blocked_photo'), { list: `\n\n• ${photos.join('\n• ')}` }) : null,
    ].filter(Boolean).join('\n\n')
    Alert.alert(`☑️ ${t('check_first_title')}`, msg, [{ text: t('ok'), onPress: () => {
      scrollRef.current?.scrollTo({ y: Math.max(0, cfY.current - 12), animated: true })
    } }])
  }

  // Clock out the active entry — the clock-out IS the paid duration. Offline it
  // queues (never lost); only a real server rejection is fatal: an open entry on
  // a "completed" job would run forever and corrupt payroll.
  //
  // Extracted from completeJobNoPhotoCheck so JobInspectionScreen can run it
  // BEFORE it files a record — filing stamps job_inspections.completed_at, whose
  // trigger completes the visit job, and that ordering is what keeps a completed
  // job from ever carrying an open entry.
  //
  // Returns false only on a hard rejection (the alert is already shown);
  // `queued` is reported through the ref so the caller can still say so.
  const clockOutQueuedRef = useRef(false)
  // completeHeldJob's hold was refused and it went back through completeJob to
  // name what's left: that pass must not try to hold again.
  const holdRefusedRef = useRef(false)
  // completeHeldJob saved the client's note and the clean didn't complete: the
  // box is what counts on the next tap, cleared too.
  const clientNoteSavedRef = useRef(false)
  async function clockOutActive(): Promise<boolean> {
    clockOutQueuedRef.current = false
    if (!activeEntry) return true
    const now = new Date()
    const mins = (now.getTime() - new Date(activeEntry.clocked_in_at).getTime()) / 60000
    // GPS-stamp the punch-out too (best-effort — never blocks the clock-out).
    const outStamp = await quickGpsStamp()
    const out = {
      clocked_out_at: now.toISOString(),
      duration_minutes: Math.round(mins),
      clock_out_lat: outStamp?.lat ?? null,
      clock_out_lng: outStamp?.lng ?? null,
      clock_out_accuracy_m: outStamp?.accuracyM ?? null,
    }
    const { error: outErr, queued: outQueued } = await writeThrough({
      table: 'job_time_entries', op: 'update', match: { id: activeEntry.id }, values: out,
    })
    if (outErr) {
      Alert.alert(t('error'), t('clock_out_failed'))
      return false
    }
    // The saved copy too: reopened later, the clean doesn't show a running clock.
    tracker.punched({ ...activeEntry, ...out }, user).catch(() => {})
    if (outQueued) clockOutQueuedRef.current = true
    return true
  }

  // The inspection form already clocked out and filed the record; the DB trigger
  // trg_complete_inspection_job has completed the visit job. Nothing left to
  // write — just tear down and tell the list. `held`: filed before its clean
  // was completed (lib/inspectionCleanGate); the server completed the visit
  // and files the record when the crew completes the clean. One alert, so
  // iOS shows it (a second one raised at once is dropped).
  function finishFiledInspection(held?: boolean) {
    if (held) Alert.alert(`⏳ ${t('insp_held_title')}`, clockOutQueuedRef.current ? `${t('insp_held_msg')}\n\n${t('queued_offline')}` : t('insp_held_msg'))
    else if (clockOutQueuedRef.current) Alert.alert('📡', t('queued_offline'))
    maybeStopLocationTracking(user).catch(() => {})
    onStatusChange(job, 'completed')
    setShowInspection(false)
    onBack()
  }

  // photosAhead: photos on this phone the gate is still waiting for (completeJob).
  // The Complete then queues behind them, and the crew is told so.
  async function completeJobNoPhotoCheck(photosAhead = 0) {
    setSaving(true)
    // completed_at = the tap, not the moment the outbox delivers it: offline
    // Completes replay later, and the server would otherwise stamp the replay.
    // Taken before the clock-out's GPS fix so it can't trail the clock-out.
    // The server keeps it only on the move into completed and only if
    // plausible (rinsebase-app migration 20261012170000); before that
    // migration it is overwritten with the delivery time, as today.
    const completedAt = new Date().toISOString()
    if (!(await clockOutActive())) { setSaving(false); return }
    await sendComplete(completedAt, photosAhead)
  }

  // Send the office a note from this clean: its own row (crew_office_notes),
  // which only the office and its writer read. Through the offline queue: the
  // id is made here, and a replay stores it once (ON CONFLICT DO NOTHING).
  async function sendOfficeNote(typed: string): Promise<{ ok: boolean; queued?: boolean; error?: string }> {
    const note = officeNoteText(typed)
    if (!note) return { ok: true }
    const id = uuid4()
    const { error, queued } = await writeThrough({
      table: 'crew_office_notes', op: 'upsert', onConflict: 'id', ignoreDuplicates: true,
      values: officeNoteRow({ id: job.id, tenant_id: user.tenant_id }, user.id, note, id),
    })
    if (error) return { ok: false, error: error.message }
    setSentNotes(s => sortSent([{ id, note, created_at: queued ? null : new Date().toISOString(), seen_at: null }, ...s.filter(x => x.id !== id)]))
    return { ok: true, queued }
  }

  async function onSendOfficeNote() {
    if (hasPortalLink(notes)) { Alert.alert(t('error'), t('office_note_portal_link')); return }
    setSendingNote(true)
    const r = await sendOfficeNote(notes)
    setSendingNote(false)
    if (!r.ok) { Alert.alert(t('error'), r.error || t('office_note_failed')); return }
    setNotes('')
    if (!r.queued) void loadSentNotes()
  }

  // What Complete does with what's still in the box. On a task, into Job notes
  // (noteValues). Otherwise it's sent to the office first, the same as Send;
  // a note the office can't take (no table yet, or this person isn't on the
  // clean's crew) goes into Job notes as before, so nothing typed is lost.
  async function boxNoteValues(): Promise<{ internal_notes?: string }> {
    if (!sendsToOffice(job)) return noteValues()
    if (!officeNoteText(notes)) return {}
    const r = await sendOfficeNote(notes)
    if (r.ok) { setNotes(''); return {} }
    return noteValues()
  }

  // Append the crew's completion note to internal_notes instead of replacing
  // it — the field also carries the owner's note to crew (and a task's title),
  // which a plain overwrite used to erase. Nothing when there's no note.
  // Tasks only now; a clean's box goes to the office (boxNoteValues), unless
  // the office can't take it.
  function noteValues(): { internal_notes?: string } {
    const crewNote = notes.trim()
    if (!crewNote) return {}
    return { internal_notes: job.internal_notes ? `${job.internal_notes}\n— ${crewNote}` : crewNote }
  }

  // The Complete itself, once clocked out (completeJobNoPhotoCheck, or a held
  // clean whose photos landed while it was being held).
  async function sendComplete(completedAt: string, photosAhead: number) {
    const queuedOffline = clockOutQueuedRef.current
    const mergedNotes = (await boxNoteValues()).internal_notes ?? (job.internal_notes ?? null)
    const { error: doneErr, queued: doneQueued } = await writeThrough({
      table: 'jobs', op: 'update', match: { id: job.id },
      values: {
        status: 'completed',
        completed_at: completedAt,
        internal_notes: mergedNotes,
        // A repair visit whose tech has to come back: the same write, so the
        // visit is never done without it, offline included.
        ...returnVisitValues(job, needsReturn),
        // The same write again: the guest-ready email reads the note from it.
        ...clientNoteValues(clientNote, clientNoteSavedRef.current),
        // Sign-off attribution (distinct from per-item completed_by = last ticker).
        ...(user?.id ? { completed_by_user_id: user.id } : {}),
      },
    })
    if (doneErr) {
      setSaving(false)
      // The gate refused for a video this screen didn't know was owed.
      const refusedVideos = videosInRefusal(doneErr.message)
      if (refusedVideos.length > 0) { alertVideosNeeded(refusedVideos); return }
      const refusedLines = videoLinesInRefusal(doneErr.message)
      if (refusedLines.length > 0) { alertVideoLinesNeeded(refusedLines); return }
      Alert.alert(t('error'), doneErr.message)
      return
    }
    // Queued behind its photos: done and clocked out here, complete for the
    // office when they land. (Landed already: the write went, nothing to say.)
    if (photosAhead > 0 && doneQueued) {
      Alert.alert(`✅ ${t('complete_photos_uploading_title')}`, ti(t('complete_photos_uploading_msg'), { n: String(photosAhead) }))
    } else if (queuedOffline || doneQueued) Alert.alert('📡', t('queued_offline'))
    // Done working? Stop GPS. (No-op if another entry/shift is still open or
    // more jobs remain today — daily-shift crews keep broadcasting.)
    maybeStopLocationTracking(user).catch(() => {})
    onStatusChange(job, 'completed')
    onBack()
    setSaving(false)
  }

  // Every count is of the lines that count toward done: a line for trainees
  // only is a reminder, never part of a count or the bar (lib/traineeLines).
  const countedChecklist = countedLines(checklist)
  const completedCount = countedChecklist.filter(i => checked[i.id]).length
  // The room accordion's lines: none on a walkthrough clean (its card above has them).
  const roomChecklist = walkthroughJob ? [] : checklist
  const allChecked = countedChecklist.every(i => checked[i.id])
  const progressPct = countedChecklist.length ? Math.round((completedCount / countedChecklist.length) * 100) : 0

  if (showMessages) return <MessagesScreen job={job} user={user} onBack={() => setShowMessages(false)} />
  if (showInventory) return <JobInventoryScreen job={job} user={user} focusRoomId={typeof showInventory === 'object' ? showInventory.roomId : undefined} onBack={() => setShowInventory(false)} />
  if (showLaundry) return <LaundryRunScreen job={job} user={user} onBack={() => setShowLaundry(false)} />
  if (showInspection) return (
    <JobInspectionScreen
      job={job} user={user}
      onBack={() => setShowInspection(false)}
      clockOut={clockOutActive}
      onFiled={finishFiledInspection}
    />
  )
  if (showPhotos) return <JobPhotosScreen job={job} user={user} preselectedItem={activePhotoItem} requiredOutstanding={Math.max(0, reqTotal - reqDone)} initialType={photosType} readOnly={readOnly} onBack={() => { setShowPhotos(false); setPhotosType(undefined); loadChecklist(); loadPhotoRequirements(); stay.refreshPhotos() }} />
  if (lineFor) {
    // Back from the recorder: no checklist reload, which could beat the tick's
    // write and show the line unticked. The tick is on screen already; the line
    // reads uploaded once the clip lands (the poll above reloads then).
    return <WalkthroughScreen job={job} user={user} defaultType="after" asked
      line={{ id: lineFor.jobItemId, room: lineFor.room ?? null, title: lineFor.title, label: lineLabel(lineFor) }}
      onLineSaved={secs => lineClipSaved(lineFor, secs)}
      onBack={() => { setLineFor(null); refreshQueuedLineClips() }} />
  }
  if (showWalkthrough) {
    // Arrival until the clean is ~15 minutes in, finished after that, until the
    // recorder reads whether the clean has its arrival video. The crew can switch
    // it there. Day shift has no punch on the clean, so its Start is the clock
    // (lib/finishedClean). An inspection has no arrival: Walk-through, always
    // (CKS 2026-12-09, lib/inspectionVideos).
    const firstIn = timeEntries[0]?.clocked_in_at || activeEntry?.clocked_in_at || (dailyMode ? jobStartAt : null)
    const defaultType = isInspection ? INSPECTION_DEFAULT_TYPE : walkthroughDefault({ started: isStarted, startedAt: firstIn, now: Date.now() })
    return <WalkthroughScreen job={job} user={user} defaultType={walkthroughFor ?? defaultType} asked={walkthroughFor != null}
      started={isStarted} startedAt={firstIn} owed={videosOwed}
      onSaved={askStayAfterVideo}
      onBack={() => { setShowWalkthrough(false); if (videoEnabled && !isTask) loadVideosOwed(); leftArrivalRecorder() }} />
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}><Text style={styles.backText}>← {t('back')}</Text></TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>{isLaundry ? `🧺 ${t('laundry_run')}` : isInspection ? `🔍 ${t('inspection')}` : job.job_type === 'task' ? `📌 ${(job.internal_notes || t('task')).split('\n')[0]}` : (propLabel || t('job_detail'))}</Text>
        <View style={{ width: 60 }} />
      </View>

      <ScrollView ref={scrollRef} contentContainerStyle={styles.scroll}>
        {/* "Can you do this clean?" — only at a company that asks its crew to
            accept or decline, on a clean still ahead (lib/crewAnswers). A
            decline takes them off it, so the screen goes back. */}
        <CrewAnswerCard job={job} user={user} onDeclined={onBack} />
        {/* Finished: said first, then what the inspector found on THIS clean,
            shown to the cleaner who did it (the inspection push opens here).
            Read-only, findings-not-scores; the card renders nothing until an
            inspection is filed. */}
        {job.status === 'completed' && (
          <View style={[styles.completedBanner, { marginBottom: 12 }]}>
            <Text style={{ color: '#065F46', fontSize: 16, fontWeight: '800' }}>✓ {t('job_completed')}</Text>
            {elapsedMinutes > 0 && <Text style={{ color: '#065F46', fontSize: 13, marginTop: 4 }}>{t('total_time')}: {fmtDuration(elapsedMinutes)}</Text>}
            {readOnly && <Text style={{ color: '#065F46', fontSize: 12, marginTop: 6, textAlign: 'center' }}>{t('finished_view_only')}</Text>}
          </View>
        )}
        {job.status === 'completed' && !isTask && <InspectionResultCard job={job} />}

        {/* Check first: the property's own list, the very first thing on the
            screen, before and after Start (cleans only). */}
        {!!checkFirst && !isTask && (
          <View onLayout={e => { cfY.current = e.nativeEvent.layout.y }}>
            <CheckFirstCard view={checkFirst} started={cfStarted} canTick={cfCanTick} busy={cfBusy}
              tx={tx} nameOf={cfTickerName} onTick={tickCheckFirst} onPhoto={shootCheckFirst} />
          </View>
        )}
        {/* What the last inspection here found and no inspection has cleared
            since: before and after Start (open cleans only; lib/carriedLines). */}
        {!isTask && !walkthroughJob && <CarriedLinesCard job={job} />}
        {/* What the arrival prep recorded of how the guest left the home, when
            the office linked one to this clean (lib/arrivalPrep): its photos,
            and how many videos to watch on the web. Nothing without one. */}
        {!isTask && <ArrivalPrepCard job={job} />}
        {/* A laundry pickup lists the bags for its crew's cleans that day. */}
        <PickupBagsCard job={job} />
        {/* The office's note for this clean, pinned on top. */}
        {!!crewNoteShown && (
          <CrewNoteBanner note={crewNoteShown} translated={tx(crewNoteShown)} atClockIn={!!crewNoteAtClockIn} confirmed={!crewNoteNeedsAck} />
        )}
        {/* Property photo — not for location-less tasks (internal shell property) */}
        {(isTask && !hasTaskLocation) ? null : propertyPhotoUrl && !propertyPhotoBroken ? (
          <TouchableOpacity activeOpacity={0.85} onPress={() => setViewPropertyPhoto(true)}>
            <Image source={{ uri: propertyPhotoUrl }} onError={() => setPropertyPhotoBroken(true)} style={{ width: '100%', height: 180, borderRadius: 12, marginBottom: 12 }} resizeMode="cover" />
          </TouchableOpacity>
        ) : addr?.id && (
          <TouchableOpacity
            disabled={propertyPhotoBusy}
            style={{ width: '100%', height: 100, borderRadius: 12, marginBottom: 12, borderWidth: 1.5, borderStyle: 'dashed', borderColor: TEAL + '60', backgroundColor: TEAL + '08', alignItems: 'center', justifyContent: 'center', opacity: propertyPhotoBusy ? 0.6 : 1 }}
            onPress={async () => {
              if (propertyPhotoBusy) return
              try {
                // Gate on camera permission — launchCameraAsync throws
                // "Missing camera or camera roll permission" if it isn't granted.
                if (await ensureCameraCapture() !== 'granted') return
                const result = await ImagePicker.launchCameraAsync({ mediaTypes: 'images', quality: 0.8 })
                if (result.canceled || !result.assets?.[0]) return
                setPropertyPhotoBusy(true)
                const asset = result.assets[0]
                const extRaw = (asset.uri.split('.').pop() || 'jpg').toLowerCase()
                const ext = extRaw.length > 4 ? 'jpg' : extRaw
                // FormData upload. The old fetch → Blob → supabase-js .upload() saved
                // blank 0-byte covers under React Native (8 of 66 in prod, 2026-09-15),
                // and a saved cover hid this button, so nobody could retake it.
                const url = await uploadImageToJobPhotos(asset, `${user.tenant_id}/properties/${addr.id}_${Date.now()}.${ext}`)
                const { error: saveErr } = await supabase.from('client_addresses').update({ photo_url: url }).eq('id', addr.id)
                if (saveErr) { Alert.alert(t('upload_failed'), saveErr.message); return }
                setPropertyPhotoUrl(url)
                setPropertyPhotoBroken(false)
                Alert.alert(t('photo_saved'), t('property_photo_saved'))
              } catch (err: any) {
                Alert.alert(t('error'), err.message || t('upload_failed'))
              } finally {
                setPropertyPhotoBusy(false)
              }
            }}>
            {propertyPhotoBusy ? <ActivityIndicator color={TEAL} /> : (
              <>
                <Text style={{ fontSize: 24, color: TEAL, marginBottom: 4 }}>📷</Text>
                <Text style={{ fontSize: 12, color: TEAL, fontWeight: '600' }}>{t('take_property_photo')}</Text>
              </>
            )}
          </TouchableOpacity>
        )}

        {/* Job info card */}
        <View style={styles.card}>
          <Text style={styles.clientName}>{isLaundry ? `🧺 ${t('laundry_run')}` : isInspection ? <>🔍 {t('inspection')} · {propLabel}</> : job.job_type === 'task' ? `📌 ${(job.internal_notes || t('task')).split('\n')[0]}` : <>{propLabel}{job.is_turnover ? `  🏠 ${t('turnover')}` : ''}{(job as any).job_number ? <Text style={{ fontWeight: '400', opacity: 0.55 }}>  #{(job as any).job_number}</Text> : null}</>}</Text>
          {routeStop && (
            <View style={styles.routeStopBadge}>
              <Text style={styles.routeStopText}>🧭 {ti(t('route_stop_of'), { k: String(routeStop.k), m: String(routeStop.m) })}</Text>
            </View>
          )}
          <Text style={styles.timeRow}>🕐 {fmtTimeRangeAt(job.scheduled_start, job.scheduled_end, job.client_addresses, locale)}</Text>
          {/* 📅 A booking made this clean: where it came from (lib/calendarMade). */}
          {calSource && (
            <Text style={{ fontSize: 12, fontWeight: '600', color: '#374151', marginTop: 2 }}>{calendarSourceLine(calSource, t)}</Text>
          )}
          {/* The office moves the clean or changes its crew from the road; once
              it has started, corrects its booked time (lib/officeEdit). */}
          {canEditClean(user.role, job) && (
            <TouchableOpacity style={styles.editBtn} onPress={() => setShowEdit(true)}>
              <Text style={styles.editBtnText}>✏️  {cleanStarted(job) ? t('oe_edit_time_btn') : t('oe_edit_btn')}</Text>
            </TouchableOpacity>
          )}
          {turnover?.checkout && (
            <View style={{ backgroundColor: turnover.urgency === 'rapid' ? '#FEF2F2' : turnover.urgency === 'tight' ? '#FFFBEB' : '#EFF6FF', borderRadius: 10, padding: 10, marginTop: 8, marginBottom: 4 }}>
              <Text style={{ fontSize: 13, fontWeight: '700', color: '#111827' }}>🧳 {t('guest_checkout')}: {fmtStayTimeAt(turnover.checkout, job.scheduled_start, job.client_addresses, locale)}</Text>
              {turnover.checkin && (
                <Text style={{ fontSize: 13, fontWeight: '700', color: '#111827', marginTop: 3 }}>🔑 {t('next_checkin')}: {fmtStayTimeAt(turnover.checkin, job.scheduled_start, job.client_addresses, locale)}</Text>
              )}
              {guestCount != null && (
                <Text style={{ fontSize: 12, fontWeight: '600', color: '#374151', marginTop: 3 }}>👥 {ti(t('guests_stayed'), { n: String(guestCount) })}</Text>
              )}
              {!!bookedPets && (
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#92400E', marginTop: 3 }}>🐾 {ti(t('pets_on_booking'), { n: String(bookedPets) })}</Text>
              )}
              {turnover.window != null && (
                <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6 }}>
                  {/* Same pill colours as Home and Schedule (components/B2BPill). */}
                  <View style={{ backgroundColor: B2B_COLORS[turnover.urgency === 'rapid' ? 'rapid' : turnover.urgency === 'tight' ? 'tight' : 'normal'], borderRadius: 6, paddingVertical: 2, paddingHorizontal: 8 }}>
                    <Text style={{ color: '#fff', fontSize: 11, fontWeight: '800' }}>⚡ {t('back_to_back')}</Text>
                  </View>
                  <Text style={{ fontSize: 12, fontWeight: '700', marginLeft: 8, color: '#374151' }}>{ti(t('turnover_window'), { h: String(Math.round(turnover.window / 60 * 10) / 10) })}</Text>
                </View>
              )}
            </View>
          )}
          {/* A guest arrives this day and nobody is due out: the check-in, and no
              window to fit (lib/cleanKind arrivalDayCheckin). */}
          <ArrivalPill job={arrivalJob} style={{ marginTop: 8 }} />
          {/* Next arrival off the calendar. Skipped when the strip or the pill
              above already shows the same-day guest's exact check-in. */}
          {nextArrival && !((turnover?.checkin || arrivalShown) && nextArrival.kind === 'guest' && nextArrival.sameDay) && (() => {
            const n = nextArrival
            if (n.kind === 'none') {
              return <Text style={{ fontSize: 12, color: '#6B7280', marginTop: 6 }}>🔑 {t('next_arrival_none')}</Text>
            }
            const day = n.sameDay ? t('next_arrival_same_day')
              : new Date(n.date + 'T12:00:00').toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })
            const time = fmtWallTime(n.time, locale)
            // A bare time at this home: it names the clock as the clean's own time does.
            const tag = zoneTag(job.client_addresses, job.scheduled_start)
            const when = time ? `${day} · ${time}${tag ? ` ${tag}` : ''}` : day
            if (n.kind === 'hold') {
              return (
                <View style={{ backgroundColor: '#FFFBEB', borderRadius: 10, padding: 10, marginTop: 8 }}>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: '#92400E' }}>🚫 {t('next_arrival_blocked')}: {when}</Text>
                  <Text style={{ fontSize: 11, color: '#92400E', marginTop: 3 }}>{t('next_arrival_blocked_hint')}</Text>
                </View>
              )
            }
            return (
              <Text style={{ fontSize: 13, fontWeight: '700', color: '#111827', marginTop: 6 }}>
                🔑 {t('next_checkin')}: {when}
                {n.timeIsDefault && time ? <Text style={{ fontWeight: '400', color: '#6B7280' }}> ({t('usual_time')})</Text> : null}
              </Text>
            )
          })()}
          {(!isTask || hasTaskLocation) && (() => {
            // The property's own read (pin, zip) over whatever the opening list
            // carried: lib/mapsLink.
            const url = mapsUrl(withPropertyLocation(addr, propMeta))
            const where = [addr?.street, addr?.city].filter(Boolean).join(', ')
            return (
              <TouchableOpacity onPress={() => { if (url) Linking.openURL(url).catch(() => {}) }}
                accessibilityRole={url ? 'link' : undefined}>
                <Text style={styles.address}>
                  📍 {where || (addr || isAdminRole ? '' : hiddenAddressLabel(job, hiddenAddressText(t)))}
                  {/* Say the line opens Google Maps: crew new to the job didn't
                      know to tap the address (iClean, 2026-12-14). Same words
                      as the driver's stops (DriverStopsCard). */}
                  {url && where ? <Text style={styles.addressDirections}>{`  ·  ${t('directions')} ›`}</Text> : null}
                </Text>
              </TouchableOpacity>
            )
          })()}
          {(propMeta?.bedrooms != null || propMeta?.bathrooms != null || propMeta?.sqft != null) && (
            <Text style={styles.propSpecs}>
              🏠 {[
                propMeta?.bedrooms != null ? `${propMeta.bedrooms} ${t('beds_short')}` : null,
                propMeta?.bathrooms != null ? `${propMeta.bathrooms} ${t(Number(propMeta.bathrooms) === 1 ? 'baths_short_one' : 'baths_short')}` : null,
                propMeta?.beds != null ? `🛏 ${propMeta.beds} ${t(Number(propMeta.beds) === 1 ? 'beds_total_short_one' : 'beds_total_short')}` : null,
                propMeta?.sleeps != null ? `👥 ${ti(t('sleeps_n'), { n: String(propMeta.sleeps) })}` : null,
                propMeta?.sqft != null ? `${propMeta.sqft.toLocaleString(locale)} ${t('sqft_short')}` : null,
              ].filter(Boolean).join('   ·   ')}
            </Text>
          )}
          {accessCode && (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>🔑</Text>
              <View><Text style={styles.infoLabel}>{t('crew_door_code')}</Text><Text style={styles.infoValue}>{accessCode}</Text></View>
            </View>
          )}
          {lockboxCode && (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>🔐</Text>
              <View><Text style={styles.infoLabel}>{t('lockbox_code')}</Text><Text style={styles.infoValue}>{lockboxCode}</Text></View>
            </View>
          )}
          {/* Press and hold copies the password: selectable rather than a copy
              button, since expo-clipboard is not installed and adding it would
              need a native rebuild (see ProfileScreen's build line). */}
          {(wifiName || wifiPassword) && (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>📶</Text>
              <View style={{ flex: 1 }}>
                {wifiName && (<><Text style={styles.infoLabel}>{t('wifi_name')}</Text><Text style={styles.infoValue} selectable>{wifiName}</Text></>)}
                {wifiPassword && (
                  <>
                    <Text style={[styles.infoLabel, wifiName ? { marginTop: 6 } : null]}>{t('wifi_password')}</Text>
                    <Text style={styles.infoValue} selectable>{wifiPassword}</Text>
                    <Text style={styles.infoOriginal}>{t('hold_to_copy')}</Text>
                  </>
                )}
              </View>
            </View>
          )}
          {leadNotes?.trim() ? (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>🔒</Text>
              <View style={{ flex: 1 }}><Text style={styles.infoLabel}>{t('leads_only')}</Text><Text style={styles.infoValue} selectable>{leadNotes}</Text></View>
            </View>
          ) : null}
          {arrivalInstructions && (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>📋</Text>
              <View style={{ flex: 1 }}><Text style={styles.infoLabel}>{t('arrival_instructions')}</Text><Text style={styles.infoValue}>{tx(arrivalInstructions)}</Text>{tx(arrivalInstructions) !== arrivalInstructions && <Text style={styles.infoOriginal}>{arrivalInstructions}</Text>}</View>
            </View>
          )}
          {(!isTask || hasTaskLocation) && propMeta?.crew_notes && (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>📄</Text>
              <View style={{ flex: 1 }}><Text style={styles.infoLabel}>{t('property_notes')}</Text><Text style={styles.infoValue}>{tx(propMeta.crew_notes)}</Text>{tx(propMeta.crew_notes) !== propMeta.crew_notes && <Text style={styles.infoOriginal}>{propMeta.crew_notes}</Text>}</View>
            </View>
          )}
          {/* Same rule as the camera chip below (§7.10): inspections keep this
              even though other task types hide it. It was gated on `!isTask`
              alone, and isTask is `job_type !== 'clean'` — so the one role whose
              whole job is checking the property looks right could not see the
              reference shots at all. */}
          {(!isTask || isInspection) && stagingPhotos.length > 0 && (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>📸</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.infoLabel}>{t('staging_photos')}</Text>
                <StagingPhotoGroups photos={stagingPhotos} size={110} onOpen={setStagingViewerIndex} />
              </View>
            </View>
          )}
          {!isTask && (bagColor || bagCount) && (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>🧺</Text>
              <View style={{ flex: 1 }}><Text style={styles.infoLabel}>{t('laundry_bags_label')}</Text><Text style={styles.infoValue}>{bagLine(bagCount, bagColor ? tx(bagColor) : '', n => n === 1 ? t('bags_one') : ti(t('bags_n'), { n: String(n) }))}</Text></View>
            </View>
          )}
          {isRepairVisit(job) && <RepairVisitPhotos reportId={job.source_report_id} notes={job.internal_notes} />}
          {isRepairVisit(job) && <RepairQuoteCard visitId={job.id} addressId={job.client_addresses?.id || job.address_id} status={job.status}
            canMove={isOfficeRole(user.role)}
            onMoved={start => {
              const length = new Date(job.scheduled_end).getTime() - new Date(job.scheduled_start).getTime()
              const patch: EditedPatch = { scheduled_start: start, scheduled_end: new Date(new Date(start).getTime() + length).toISOString() }
              onJobEdited?.(patch)
              details.load({ ...job, ...patch }).catch(() => {})
            }} />}
          {!!jobNote && (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>📝</Text>
              <View style={{ flex: 1 }}><Text style={styles.infoLabel}>{t('job_notes')}</Text><Text style={styles.infoValue}>{tx(jobNote)}</Text>{tx(jobNote) !== jobNote && <Text style={styles.infoOriginal}>{jobNote}</Text>}</View>
            </View>
          )}
          {!isTask && crewOnJob.length > 0 && (
            <View style={styles.infoRow}>
              <Text style={styles.infoIcon}>👥</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.infoLabel}>{t('crew_on_job')}</Text>
                {/* One line per person with their clock, so everyone on the clean
                    sees who is on the clock — not just their own timer below. */}
                {crewOnJob.map(c => {
                  const clock = crewClockOf(c.id)
                  return (
                    <Text key={c.id} style={styles.infoValue}>
                      {c.isLead && showLeadTag(crewOnJob.length) ? `${c.name} (${t('lead_tag')})` : c.name}
                      {clock && (
                        <Text style={[styles.crewClock, clock.state === 'on' && styles.crewClockOn]}>
                          {'  '}{crewClockLabel(clock)}
                        </Text>
                      )}
                    </Text>
                  )
                })}
              </View>
            </View>
          )}
          {/* Job-type primary action keeps its full-width button — a laundry
              run IS the form, an inspection IS the form. Everything else is a
              compact chip row: four tall buttons used to sit between the crew
              and the checklist, so the work started below the fold (Todd,
              on-device 2026-08-24). Photos/Supplies are secondary by design
              now — evidence is captured inside the rooms. */}
          {isLaundry && (
            <TouchableOpacity style={[styles.suppliesBtn, { borderColor: TEAL }]} onPress={() => setShowLaundry(true)}>
              <Text style={[styles.suppliesBtnText, { color: TEAL }]}>🧺 {t('laundry_form')}</Text>
            </TouchableOpacity>
          )}
          {isDepartureCheck && !readOnly && (
            <Text style={{ fontSize: 13, color: TEXT_MUTED, marginBottom: 10, lineHeight: 18 }}>🚪 {t(isStarted ? 'departure_hint_started' : 'departure_hint')}</Text>
          )}
          {isInspection && (
            <TouchableOpacity style={[styles.suppliesBtn, { borderColor: GOLD }]} onPress={() => setShowInspection(true)}>
              <Text style={[styles.suppliesBtnText, { color: GOLD }]}>🔍 {t('insp_open')}</Text>
            </TouchableOpacity>
          )}
          <View style={styles.actionRow}>
            {/* Direct host contact only if the owner allows it; otherwise crew
                reach dispatch — the company stays the single point of contact. */}
            {user._contact?.crewCanContactClient && client?.phone ? (
              <TouchableOpacity style={styles.actionChip} onPress={() => Linking.openURL(`tel:${client.phone}`)}>
                <Text style={styles.actionChipIcon}>📞</Text>
                <Text style={styles.actionChipLabel} numberOfLines={1}>{client.full_name?.split(' ')[0]}</Text>
              </TouchableOpacity>
            ) : user._contact?.dispatchPhone ? (
              <TouchableOpacity style={styles.actionChip} onPress={() => Linking.openURL(`tel:${user._contact.dispatchPhone}`)}>
                <Text style={styles.actionChipIcon}>📞</Text>
                <Text style={styles.actionChipLabel} numberOfLines={1}>{t('call_dispatch')}</Text>
              </TouchableOpacity>
            ) : null}
            {/* §7.10 — inspections keep the camera even though other task
                types hide it; cleans keep it for before/after/damage. */}
            {(!isTask || isInspection) && (
              <TouchableOpacity style={styles.actionChip} onPress={() => { setActivePhotoItem(null); setShowPhotos(true) }}>
                <Text style={styles.actionChipIcon}>📸</Text>
                <Text style={styles.actionChipLabel} numberOfLines={1}>{t('job_photos')}</Text>
              </TouchableOpacity>
            )}
            {/* The walkthrough recorder: cleans, and an inspection whose company
                sends its videos to the property owner until it is filed or
                held (CKS 2026-12-09). Never a task, a laundry run or a
                departure check. */}
            {(!isTask || inspectionVideos) && videoEnabled && !readOnly && (
              <TouchableOpacity style={styles.actionChip} onPress={() => openWalkthrough(null)}>
                <Text style={styles.actionChipIcon}>🎥</Text>
                <Text style={styles.actionChipLabel} numberOfLines={1}>{t('walkthrough_chip')}{videosOwed.length > 0 ? ` (${videosOwed.length})` : ''}</Text>
              </TouchableOpacity>
            )}
            {/* Reference shots, with the count on the chip. The photo-requirement
                list taught this: reachable is not the same as findable — crew
                found the required shots only when the number was on the button
                (mobile 4dd0954). Same fix, same reason. Scrolls the property
                straight into the existing full-screen viewer — swipeable, captions
                included — which is what someone checking "does this look right?"
                actually wants, rather than a 110px strip further down. */}
            {(!isTask || isInspection) && stagingPhotos.length > 0 && (
              <TouchableOpacity style={styles.actionChip} onPress={() => setStagingViewerIndex(0)}>
                <Text style={styles.actionChipIcon}>🖼</Text>
                <Text style={styles.actionChipLabel} numberOfLines={1}>{t('staging_photos')} ({stagingPhotos.length})</Text>
              </TouchableOpacity>
            )}
            {/* Cleans, inspections and departure checks: the home's supplies, and what's
                already flagged low there (CKS, 2026-10-22: "visible to
                cleaners AND inspectors while they're standing in the home").
                Not on a finished clean the crew only read: the screen saves counts. */}
            {(!isTask || isInspection || isDepartureCheck) && !readOnly && (
              <TouchableOpacity style={styles.actionChip} onPress={() => setShowInventory(true)}>
                <Text style={styles.actionChipIcon}>📦</Text>
                {/* "Turnover restock" won't fit one line of a chip; two lines, shrunk if needed */}
                <Text style={[styles.actionChipLabel, { textAlign: 'center' }]} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>{t('supplies')}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.actionChip} onPress={() => setShowMessages(true)}>
              <Text style={styles.actionChipIcon}>💬</Text>
              <Text style={styles.actionChipLabel} numberOfLines={1}>{t('messages')}</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Time tracker card */}
        <View style={[styles.card, isClockedIn && { borderColor: TEAL, borderWidth: 2 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <Text style={styles.sectionTitle}>{dailyMode ? '🧹 ' + t('this_job') : '⏱ ' + t('time_tracker')}</Text>
            {!dailyMode && elapsedMinutes > 0 && (
              <Text style={{ fontSize: 18, fontWeight: '900', color: TEAL }}>{fmtDuration(elapsedMinutes)}</Text>
            )}
            {/* Day shift: time on this job so far, from its Start (lib/jobTimer). */}
            {dailyMode && <JobClock job={{ status: job.status, started_at: jobStartAt, unfinished_at: unfinishedAt, paused_seconds: pausedSecs }} style={{ fontSize: 18, fontWeight: '900', color: TEAL, fontVariant: ['tabular-nums'] }} />}
          </View>

          {/* The office lets a refused crew member clock in here. Nothing shows
              with the company's clock-in location switch off. A dispatcher is
              checked as crew, so they can't let themselves in. */}
          {isAdminRole && !dailyMode && !readOnly && (
            <ClockInOfficeCard
              jobId={job.id}
              tenantId={user.tenant_id}
              crew={crewOnJob.filter(c => c.id !== user.id || notCheckedRole(user.role))}
            />
          )}

          {/* Time entries history */}
          {!dailyMode && timeEntries.filter(e => e.clocked_out_at).map((entry, i) => (
            <View key={entry.id} style={styles.timeEntry}>
              <Text style={styles.timeEntryText}>
                {entryOwnerLabel(entry)}{t('session')} {i + 1}: {fmtTimeAt(entry.clocked_in_at, job.client_addresses, locale)} – {fmtTimeAt(entry.clocked_out_at, job.client_addresses, locale)}
              </Text>
              <Text style={styles.timeEntryDuration}>{fmtDuration(entry.duration_minutes || 0)}</Text>
              {entry.pause_reason && <Text style={styles.timeEntryReason}>⏸ {pauseReasonLabel(entry.pause_reason, t)}</Text>}
            </View>
          ))}

          {/* Active session */}
          {!dailyMode && isClockedIn && (
            <View style={[styles.timeEntry, { backgroundColor: '#ECFDF5', borderColor: TEAL }]}>
              <Text style={[styles.timeEntryText, { color: '#065F46' }]}>
                🟢 {entryOwnerLabel(activeEntry)}{t('active_since')} {fmtTimeAt(activeEntry.clocked_in_at, job.client_addresses, locale)}
              </Text>
            </View>
          )}

          {!dailyMode && isPaused && !unfinishedAt && (
            <View style={[styles.timeEntry, { backgroundColor: '#FEF9C3', borderColor: '#FCD34D' }]}>
              <Text style={[styles.timeEntryText, { color: '#854D0E' }]}>⏸ {t('paused')}</Text>
            </View>
          )}

          {/* Day shift: when this job started, beside its clock. */}
          {dailyMode && jobStartAt && jobClockMs({ status: job.status, started_at: jobStartAt }, Date.now()) != null && (
            <View style={[styles.timeEntry, { backgroundColor: '#ECFDF5', borderColor: TEAL }]}>
              <Text style={[styles.timeEntryText, { color: '#065F46' }]}>🟢 {t('active_since')} {fmtTimeAt(jobStartAt, job.client_addresses, locale)}</Text>
            </View>
          )}

          {/* On my way — tell dispatch you're heading out (starts GPS early).
              Mode-agnostic: shows before the clean is started.
              It sits right above Clock in / Start, so it keeps twice the
              usual gap below it: a thumb aimed at one shouldn't land on the
              other (Five Star 11/12). */}
          {job.status === 'scheduled' && (
            <TouchableOpacity style={[styles.clockBtn, { backgroundColor: '#8B5CF6', marginTop: 12, marginBottom: 12 }]} onPress={handleOnMyWay} disabled={saving}>
              {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.clockBtnText}>🚗 {t('on_my_way')}</Text>}
            </TouchableOpacity>
          )}
          {job.status === 'en_route' && (
            <View style={[styles.timeEntry, { backgroundColor: '#F5F3FF', borderColor: '#DDD6FE', marginTop: 12 }]}>
              <Text style={[styles.timeEntryText, { color: '#6D28D9' }]}>🚗 {t('on_the_way_banner')}</Text>
            </View>
          )}

          {/* Daily mode: Start / Complete. No per-job punches; the clock in the
              header runs from Start (lib/jobTimer). */}
          {dailyMode && job.status !== 'completed' && (
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
              {job.status !== 'in_progress' ? (
                <TouchableOpacity style={[styles.clockBtn, { backgroundColor: TEAL }]} onPress={handleStartDaily} disabled={saving}>
                  {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.clockBtnText}>{t('start_job')}</Text>}
                </TouchableOpacity>
              ) : completeNotOnClean ? (
                <View style={[styles.timeEntry, { flex: 1, marginBottom: 0, backgroundColor: '#FFFBEB', borderColor: '#FCD34D' }]}>
                  <Text style={[styles.timeEntryText, { color: '#92400E' }]}>{t('not_on_this_clean')}</Text>
                </View>
              ) : (
                <TouchableOpacity style={[styles.clockBtn, { backgroundColor: '#10B981' }]} onPress={() => {
                  // An inspection is closed by filing its result — go straight
                  // to the form rather than stacking a confirm on top of it.
                  if (isInspection) { setShowInspection(true); return }
                  Alert.alert(t('complete_job_confirm'), propLabel || '', [
                    { text: t('cancel'), style: 'cancel' },
                    { text: t('complete_job'), onPress: completeJob },
                  ])
                }} disabled={saving}>
                  <Text style={styles.clockBtnText}>✓ {isInspection ? t('insp_complete') : t('complete_job')}</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* Action buttons */}
          {!dailyMode && job.status !== 'completed' && (
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
              {/* Not on this clean: the server would refuse the punch and
                  leave the clean as it is, so say why in place of Clock in,
                  Resume and Complete. Pause stays: an entry already running
                  can still be closed. */}
              {notOnThisClean && (!isStarted || isPaused || ((isClockedIn || isStrandedInProgress) && completeNotOnClean)) && (
                <View style={[styles.timeEntry, { flex: 1, marginBottom: 0, backgroundColor: '#FFFBEB', borderColor: '#FCD34D' }]}>
                  <Text style={[styles.timeEntryText, { color: '#92400E' }]}>{t('not_on_this_clean')}</Text>
                </View>
              )}
              {!isStarted && !notOnThisClean && (
                <TouchableOpacity style={[styles.clockBtn, { backgroundColor: TEAL }]} onPress={handleClockIn} disabled={saving}>
                  {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.clockBtnText}>{t('clock_in_short')}</Text>}
                </TouchableOpacity>
              )}
              {isClockedIn && (
                <TouchableOpacity style={[styles.clockBtn, { backgroundColor: '#F59E0B', flex: 1 }]} onPress={handlePause} disabled={saving}>
                  <Text style={styles.clockBtnText}>⏸ {t('pause')}</Text>
                </TouchableOpacity>
              )}
              {isPaused && !notOnThisClean && (
                <TouchableOpacity style={[styles.clockBtn, { backgroundColor: TEAL }]} onPress={handleResume} disabled={saving}>
                  {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.clockBtnText}>{t('resume')}</Text>}
                </TouchableOpacity>
              )}
              {(isClockedIn || isStrandedInProgress || pausedCanComplete) && !completeNotOnClean && (
                <TouchableOpacity style={[styles.clockBtn, { backgroundColor: '#10B981', flex: 1 }]} onPress={askComplete} disabled={saving}>
                  <Text style={styles.clockBtnText}>✓ {isInspection ? t('insp_complete') : t('complete_job')}</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          {/* Can't finish today / paused for another day (CKS 11/16,
              lib/unfinishedReason). Cleans only, started, by someone on the
              clean or the office. Per-clean clock: Resume (above) picks it
              back up; a day shift has its own Continue here. */}
          {!readOnly && !isTask && job.status === 'in_progress' && (onThisClean || isAdminRole) && (
            isPausedClean(job, unfinishedAt) ? (
              <View style={{ marginTop: 12 }}>
                <View style={[styles.timeEntry, { backgroundColor: '#FEF3C7', borderColor: '#FCD34D', marginBottom: 0 }]}>
                  <Text style={[styles.timeEntryText, { color: '#92400E', fontWeight: '700' }]}>
                    ⏸ {pausedText(job, unfinishedAt, clockOf(job.client_addresses), { paused: t('paused'), finishing: t('paused_finishing') }, locale)}
                  </Text>
                  {!finishingAt(job, unfinishedAt, clockOf(job.client_addresses)) && (
                    <Text style={[styles.timeEntryText, { color: '#92400E', marginTop: 2 }]}>{t('paused_clean_banner')}</Text>
                  )}
                </View>
                {/* Left to do (CKS 11/18): why it was paused, the note left
                    for whoever picks it up, and what the checklist still has,
                    room by room, before they tap Continue. */}
                {(() => {
                  const left = leftToDo(
                    groupRooms(roomsMeta, roomChecklist, evidence, defaultMode, EXTRA_TASKS_ROOM),
                    { checked, evidence, signoffs, notOwed, questionType, countsLine: countsTowardDone })
                  const reasonKey = handover?.reason ? UNFINISHED_REASONS.find(r => r.value === handover.reason)?.key : undefined
                  const why = [reasonKey ? t(reasonKey) : null, handover?.marked_by || null].filter(Boolean).join(' · ')
                  const hasChecklist = left.roomsTotal > 0
                  if (!why && !handover?.note && !hasChecklist) return null
                  return (
                    <View style={[styles.timeEntry, { backgroundColor: '#FFFBEB', borderColor: '#FDE68A', marginTop: 8, marginBottom: 0 }]}>
                      {!!why && (
                        <Text style={[styles.timeEntryText, { color: '#92400E' }]}>
                          <Text style={{ fontWeight: '700' }}>{t('left_why')} </Text>{why}
                        </Text>
                      )}
                      {!!handover?.note && (
                        <Text style={[styles.timeEntryText, { color: '#92400E', marginTop: 2, fontStyle: 'italic' }]}>“{tx(handover.note)}”</Text>
                      )}
                      {hasChecklist && (
                        <>
                          <Text style={[styles.timeEntryText, { color: '#92400E', fontWeight: '700', marginTop: why || handover?.note ? 8 : 0 }]}>
                            {t('left_to_do')}{left.rooms.length > 0 ? ` · ${ti(t('left_rooms_done'), { done: String(left.roomsDone), total: String(left.roomsTotal) })}` : ''}
                          </Text>
                          {left.rooms.length === 0 ? (
                            <Text style={[styles.timeEntryText, { color: '#92400E', marginTop: 2 }]}>{t('left_to_do_none')}</Text>
                          ) : left.rooms.map(r => (
                            <Text key={r.key} style={[styles.timeEntryText, { color: '#92400E', marginTop: 2 }]}>
                              • {tx(r.name)}: {[
                                r.itemsLeft > 0 ? ti(t('left_items'), { n: String(r.itemsLeft) }) : null,
                                r.needsSignoff ? t('left_signoff') : null,
                                r.questionsLeft > 0 ? ti(t('left_questions'), { n: String(r.questionsLeft) }) : null,
                                r.photosLeft > 0 ? ti(t('left_photos'), { n: String(r.photosLeft) }) : null,
                              ].filter(Boolean).join(', ')}
                            </Text>
                          ))}
                        </>
                      )}
                    </View>
                  )
                })()}
                {dailyMode && !completeNotOnClean && (
                  <TouchableOpacity style={[styles.clockBtn, { backgroundColor: TEAL, marginTop: 8 }]} onPress={handleContinueDaily} disabled={saving}>
                    {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={styles.clockBtnText}>▶ {t('continue_clean')}</Text>}
                  </TouchableOpacity>
                )}
              </View>
            ) : canMarkUnfinished(job, unfinishedAt) && !notOnThisClean ? (
              <TouchableOpacity style={[styles.clockBtn, { backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FCD34D', marginTop: 10 }]}
                onPress={() => setShowCantFinish(true)} disabled={saving}>
                <Text style={[styles.clockBtnText, { color: '#92400E' }]}>⏸ {t('cant_finish')}</Text>
              </TouchableOpacity>
            ) : null
          )}
        </View>

        {/* The order of the work (CKS, 2026-11-03; every company from 11/6):
            arrive and record the walk-through, say how the guests left it and
            report what's wrong, THEN clean. Both sat below the checklist, so
            damage was reported after cleaning had covered it. The office notes
            stay at the bottom. Complete still asks for a missing rating once
            (lib/stayAsk). */}
        {/* Stay condition rating — how the guests left it (host sees it with photos) */}
        {stayShows && <StayRatingCard stay={stay} readOnly={readOnly} onError={m => Alert.alert(t('error'), m)} onTakePhotos={takeStayPhotos} />}

        {/* Property incident report — damage / missing / maintenance / pest /
            safety / lost & found (manager reviews before the host is told).
            The per-room "Report an issue here" buttons in the checklist below
            scroll back up to it through incidentY. */}
        <View onLayout={e => { incidentY.current = e.nativeEvent.layout.y }}>
          {/* Cleans and inspections: inspectors report what they find on the
              visit, a needed deep clean above all (CKS, 2026-10-22). And a
              departure check: the first eyes after checkout log lost items and
              damage (Stellar Flips, 2026-12-03). */}
          {isStarted && (!isTask || isInspection || isDepartureCheck) && !readOnly && <IncidentReportCard job={job} user={user} rooms={roomsMeta} presetRoom={incidentRoom} presetKey={incidentKey} />}
        </View>

        {/* Turnover checklist — cleans only; laundry runs use the reconciliation
            form. Phase 2: rooms accordion in the order the cleaner walks the
            house; DO ☐ / VERIFY ◇ / photos per room. Items with no room (old
            jobs, template-less properties) group under "Other". Hidden
            entirely when there is nothing to work — a company running with
            checklists off must not see an empty "0/0" card. */}
        {/* A clean booked as the inspection service: the walkthrough, sections
            in the owner's order, one Looks good each. The room card below
            then holds only the property's own required shots. */}
        {isStarted && !isTask && walkthroughJob && (
          <View style={styles.card}>
            <WalkthroughChecklist job={job} user={user} readOnly={readOnly}
              onAddPhoto={item => { setActivePhotoItem(item); setShowPhotos(true) }}
              onChanged={() => loadChecklist(true)} />
          </View>
        )}

        {isStarted && !isTask && (roomChecklist.length > 0 || evidence.length > 0 || (loadingChecklist && !walkthroughJob)) && (
          <View style={styles.card}>
            {(() => {
              // Rooms and the "is this room done" rule live in lib/leftToDo, so
              // the paused card's Left to do list reads exactly what this card
              // ticks green (CKS 11/18).
              const shown = groupRooms(roomsMeta, roomChecklist, evidence, defaultMode, EXTRA_TASKS_ROOM)
              const stateOf = (g: any) => roomState(g, { checked, evidence, signoffs, notOwed, questionType, countsLine: countsTowardDone })

              // The rooms that count: a room of trainee lines only is in no
              // total (lib/leftToDo inTotals), as on a cleaner's phone.
              const counting = shown.filter(g => stateOf(g).inTotals)
              const firstOpen = (counting.find(g => !stateOf(g).complete) || shown[0])?.key
              const roomsDone = counting.filter(g => stateOf(g).complete).length
              // Trainee lines and nothing else: no count and no bar ("0/0").
              const nothingCounts = counting.length === 0

              return (
                <View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                    <Text style={styles.sectionTitle}>{t('cleaning_checklist')}</Text>
                    {!nothingCounts && (
                      <Text style={{ fontSize: 13, fontWeight: '700', color: TEAL }}>
                        {counting.length > 1 ? `${t('turnover_rooms_done')} ${roomsDone}/${counting.length}` : `${completedCount}/${countedLines(roomChecklist).length}`}
                      </Text>
                    )}
                  </View>
                  {!nothingCounts && <View style={styles.progressBg}><View style={[styles.progressFill, { width: `${progressPct}%` as any }]} /></View>}
                  {loadingChecklist ? (
                    <ActivityIndicator color={TEAL} style={{ marginVertical: 20 }} />
                  ) : shown.map(g => {
                    const st = stateOf(g)
                    const isOpen = openRooms[g.key] ?? (g.key === firstOpen)
                    return (
                      <View key={g.key} style={{ borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 10, marginBottom: 6, overflow: 'hidden' }}>
                        <TouchableOpacity onPress={() => setOpenRooms(prev => ({ ...prev, [g.key]: !isOpen }))}
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 10, backgroundColor: st.complete ? '#ECFDF5' : '#F9FAFB' }}>
                          <Text style={{ flex: 1, fontSize: 14, fontWeight: '800', color: '#111827' }} numberOfLines={1}>
                            {st.complete ? '✓ ' : ''}{tx(g.name)}
                          </Text>
                          {st.issues > 0 && <Text style={{ fontSize: 11, fontWeight: '800', color: '#DC2626' }}>⚠ {st.issues}</Text>}
                          <Text style={{ fontSize: 11, color: '#6B7280' }}>
                            {!st.inTotals ? ''
                              : g.mode === 'room_complete'
                              ? (st.signed ? '✓' : '…')
                              : `${st.doneTasks + st.answered}/${st.lines}`}
                            {st.req.total > 0 ? `  📷 ${st.req.done}/${st.req.total}` : ''}
                          </Text>
                          <Text style={{ color: '#9CA3AF' }}>{isOpen ? '▾' : '▸'}</Text>
                        </TouchableOpacity>
                        {isOpen && (
                          <View style={{ padding: 10, paddingTop: 4 }}>
                            {g.mode === 'room_complete' && (
                              <Text style={{ fontSize: 11, color: '#6B7280', marginBottom: 6 }}>{t('room_standards_hint')}</Text>
                            )}
                            {g.items.map((item: any) => {
                              if (item.item_kind === 'verify' && item.jobItemId) {
                                return (
                                  <View key={item.id} style={{ paddingVertical: 5 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                      <Text style={{ color: '#B45309', width: 16, textAlign: 'center' }}>◇</Text>
                                      <View style={{ flex: 1 }}>
                                        <Text style={styles.checkLabel}>{tx(item.title)}</Text>
                                        {traineeChip(item)}
                                        {takesVideo(item) && lineVideoNote(item)}
                                        {item.result === 'issue' && item.issue_note && issueForId !== item.id && (
                                          <Text style={{ fontSize: 11, color: '#DC2626', marginTop: 1 }}>⚠ {item.issue_note}</Text>
                                        )}
                                      </View>
                                      {(['ok', 'issue', 'na'] as const).map(v => {
                                        const on = item.result === v
                                        const col = v === 'ok' ? '#16A34A' : v === 'issue' ? '#DC2626' : '#9CA3AF'
                                        return (
                                          <TouchableOpacity key={v} disabled={readOnly}
                                            onPress={() => {
                                              if (v === 'issue' && !on) { setIssueForId(item.id); setIssueText(item.issue_note || ''); return }
                                              const next = on ? null : v
                                              const risk = noteAtRisk(item.result, next, item.issue_note)
                                              if (!risk) { saveVerify(item, next); return }
                                              Alert.alert(t('issue_remove_title'), ti(t('issue_remove_msg'), { note: risk }), [
                                                { text: t('cancel'), style: 'cancel' },
                                                { text: t('issue_remove_btn'), style: 'destructive', onPress: () => saveVerify(item, next) },
                                              ])
                                            }}
                                            style={{ paddingVertical: 3, paddingHorizontal: 8, borderRadius: 10, borderWidth: 1,
                                              borderColor: on ? col : '#E5E7EB', backgroundColor: on ? col : '#fff' }}>
                                            <Text style={{ fontSize: 10, fontWeight: '800', color: on ? '#fff' : '#6B7280' }}>
                                              {v === 'ok' ? `✓ ${t('verify_ok')}` : v === 'issue' ? `⚠ ${t('verify_issue')}` : t('verify_na')}
                                            </Text>
                                          </TouchableOpacity>
                                        )
                                      })}
                                      {askedPhotoButton(item)}
                                      {takesVideo(item) && lineVideoButton(item)}
                                    </View>
                                    {issueForId === item.id && (
                                      <View style={{ flexDirection: 'row', gap: 6, marginTop: 5, marginLeft: 24 }}>
                                        <TextInput value={issueText} onChangeText={setIssueText} placeholder={t('issue_note_ph')} autoFocus
                                          style={{ flex: 1, borderWidth: 1, borderColor: '#FECACA', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, fontSize: 12 }} />
                                        <TouchableOpacity disabled={!issueText.trim()} onPress={() => saveVerify(item, 'issue', issueText)}
                                          style={{ backgroundColor: issueText.trim() ? '#DC2626' : '#FCA5A5', borderRadius: 8, paddingHorizontal: 12, justifyContent: 'center' }}>
                                          <Text style={{ color: '#fff', fontSize: 11, fontWeight: '800' }}>{t('report_issue_btn')}</Text>
                                        </TouchableOpacity>
                                      </View>
                                    )}
                                  </View>
                                )
                              }
                              // A question (lib/lineAnswers): answered in any mode; a
                              // room's sign-off doesn't answer it.
                              if (questionType(item) && item.jobItemId) return questionRow(item)
                              // task row (also verify rows on unseeded legacy jobs)
                              if (g.mode === 'room_complete') {
                                return (
                                  <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
                                    <Text style={{ color: '#9CA3AF', width: 16, textAlign: 'center' }}>•</Text>
                                    <View style={{ flex: 1 }}>
                                      <Text style={styles.checkLabel}>{item.labelKey ? t(item.labelKey) : tx(item.title)}</Text>
                                      {traineeChip(item)}
                                      {takesVideo(item) && lineVideoNote(item)}
                                    </View>
                                    {askedPhotoButton(item)}
                                    {takesVideo(item) && lineVideoButton(item)}
                                  </View>
                                )
                              }
                              return (
                                <View key={item.id} style={styles.checkItem}>
                                  <TouchableOpacity disabled={readOnly} onPress={() => {
                                    const newVal = !checked[item.id]
                                    // A video line ticks with its clip (lib/lineVideos), as a photo line with its photo.
                                    if (newVal && item.video_mode === 'required' && !lineClips[item.jobItemId]) {
                                      Alert.alert(`🎥 ${t('line_video_required_title')}`, t('line_video_before_check_msg'), [
                                        { text: t('line_video_record'), onPress: () => openLineRecorder(item) },
                                        { text: t('cancel'), style: 'cancel' },
                                      ])
                                      return
                                    }
                                    if (newVal && item.requires_photo && !itemPhotos[item.id]) {
                                      Alert.alert(`📸 ${t('photo_required_alert')}`, t('item_photo_before_check_msg'), [
                                        { text: t('add_photo_btn'), onPress: () => { setActivePhotoItem(item); setShowPhotos(true) } },
                                        { text: t('cancel'), style: 'cancel' },
                                      ])
                                      return
                                    }
                                    setChecked(prev => ({ ...prev, [item.id]: newVal }))
                                    saveCheckItem(item, newVal)
                                  }} style={{ flexDirection: 'row', alignItems: 'center', flex: 1, gap: 12 }}>
                                    <View style={[styles.checkbox, checked[item.id] && styles.checkboxDone]}>
                                      {checked[item.id] && <Text style={{ color: '#fff', fontSize: 13, fontWeight: '800' }}>✓</Text>}
                                    </View>
                                    <View style={{ flex: 1 }}>
                                      <Text style={[styles.checkLabel, checked[item.id] && { color: '#9CA3AF', textDecorationLine: 'line-through' }]}>{item.labelKey ? t(item.labelKey) : tx(item.title)}</Text>
                                      {traineeChip(item)}
                                      {item.requires_photo && !itemPhotos[item.id] && (
                                        <Text style={{ fontSize: 9, color: TEAL, fontWeight: '700', marginTop: 2 }}>{t('photo_required_short')}</Text>
                                      )}
                                      {takesVideo(item) && lineVideoNote(item)}
                                    </View>
                                  </TouchableOpacity>
                                  {/* Generated "Restock…" tasks jump to this room's supplies */}
                                  {/^restock/i.test((item.title || '').trim()) && item.room_uid && !readOnly && (
                                    <TouchableOpacity style={styles.itemPhotoBtn} onPress={() => setShowInventory({ roomId: item.room_uid })}>
                                      <Text style={styles.itemPhotoBtnText}>📦</Text>
                                    </TouchableOpacity>
                                  )}
                                  <TouchableOpacity
                                    style={[styles.itemPhotoBtn, itemPhotos[item.id] > 0 && styles.itemPhotoBtnDone, item.requires_photo && !itemPhotos[item.id] && { borderColor: TEAL, borderWidth: 1.5 }]}
                                    onPress={() => { setActivePhotoItem(item); setShowPhotos(true) }}
                                  >
                                    <Text style={styles.itemPhotoBtnText}>{itemPhotos[item.id] > 0 ? `📷 ${itemPhotos[item.id]}` : item.requires_photo ? '📷!' : '📷'}</Text>
                                  </TouchableOpacity>
                                  {takesVideo(item) && lineVideoButton(item)}
                                </View>
                              )
                            })}
                            {/* Evidence — captured HERE, in the room it proves.
                                The Photos screen is job-level shots only now. */}
                            {evidence.filter((e: any) => (e.room_id || '__other__') === g.key).map((e: any) => {
                              // Every photo the shot holds, latest first. The latest is the
                              // big thumbnail; the rest line up under the name.
                              const shown = shotsShown(e)
                              const open = (i: number) => setShotViewer({ title: tx(e.area_name), photos: shown, index: i })
                              return (
                              <View key={e.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
                                {e.photo_url
                                  ? <TouchableOpacity onPress={() => open(0)} onLongPress={() => deleteShot(e, shown[0])} accessibilityRole="imagebutton" accessibilityLabel={tx(e.area_name)}>
                                      <ShotThumb uri={e.photo_url} fallback={e.photo_fallback} size={34} />
                                    </TouchableOpacity>
                                  : <View style={{ width: 34, height: 34, borderRadius: 6, backgroundColor: '#F3F4F6', alignItems: 'center', justifyContent: 'center' }}><Text style={{ opacity: 0.5 }}>📷</Text></View>}
                                <View style={{ flex: 1 }}>
                                  <Text style={styles.checkLabel}>
                                    {tx(e.area_name)}
                                    {!e.required && <Text style={{ color: '#9CA3AF', fontStyle: 'italic', fontSize: 11 }}> · {t('optional_photo')}</Text>}
                                    {notOwed(e.id, e.required) && <Text style={{ color: '#9CA3AF', fontStyle: 'italic', fontSize: 11 }}> · {t('photo_not_required_this_clean')}</Text>}
                                  </Text>
                                  {!!e.photo_url && !!SHOT_MARK[e.photo_state as ShotState] && (
                                    <Text style={{ fontSize: 10, fontWeight: '700', marginTop: 1, color: SHOT_MARK[e.photo_state as ShotState].color }}>
                                      {t(SHOT_MARK[e.photo_state as ShotState].key)}
                                      {shown.length > 1 ? `  ·  ${ti(t('shot_photo_count'), { n: String(shown.length) })}` : ''}
                                    </Text>
                                  )}
                                  {shown.length > 1 && (
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                                      {shown.slice(1).map((sh, i) => (
                                        <TouchableOpacity key={`${sh.uri}:${i}`} onPress={() => open(i + 1)} onLongPress={() => deleteShot(e, sh)}>
                                          <ShotThumb uri={sh.uri} fallback={sh.fallback} size={26} />
                                        </TouchableOpacity>
                                      ))}
                                    </View>
                                  )}
                                </View>
                                {!readOnly && <TouchableOpacity onPress={() => shootEvidence(e)} disabled={shootingId === e.id}
                                  accessibilityRole="button" accessibilityLabel={e.photo_url ? t('add_shot_photo_a11y') : t('take_photo')}
                                  style={{ paddingVertical: 5, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1,
                                    borderColor: e.photo_url ? TEAL : '#8B5CF6',
                                    backgroundColor: e.photo_url ? '#fff' : '#F5F3FF' }}>
                                  <Text style={{ fontSize: 11, fontWeight: '800', color: e.photo_url ? TEAL : '#7C3AED' }}>
                                    {shootingId === e.id ? '…' : e.photo_url ? `＋ ${t('add_shot_photo')}` : t('take_photo')}
                                  </Text>
                                </TouchableOpacity>}
                              </View>
                              )
                            })}
                            {g.key !== '__other__' && !isTask && !readOnly && (
                              <TouchableOpacity onPress={() => reportIssueIn(g.key, g.name)}
                                style={{ marginTop: 6, alignSelf: 'flex-start', borderWidth: 1, borderStyle: 'dashed', borderColor: '#E5E7EB', borderRadius: 8, paddingVertical: 5, paddingHorizontal: 10 }}>
                                <Text style={{ fontSize: 11, fontWeight: '700', color: '#6B7280' }}>⚠ {ti(t('ir_report_in_room'), { room: tx(g.name) })}</Text>
                              </TouchableOpacity>
                            )}
                            {g.mode === 'room_complete' && g.key !== '__other__' && (
                              st.signed ? (
                                <Text style={{ fontSize: 12, color: '#059669', fontWeight: '800', marginTop: 6 }}>✓ {t('room_signed_off')}</Text>
                              ) : readOnly ? null : (
                                <TouchableOpacity disabled={st.req.done < st.req.total} onPress={() => signOffRoom(g.key)}
                                  style={{ marginTop: 6, borderRadius: 10, paddingVertical: 9, alignItems: 'center',
                                    backgroundColor: st.req.done < st.req.total ? '#E5E7EB' : '#10B981' }}>
                                  <Text style={{ color: st.req.done < st.req.total ? '#6B7280' : '#fff', fontSize: 13, fontWeight: '800' }}>
                                    {st.req.done < st.req.total
                                      ? `📷 ${ti(t('room_photos_to_go'), { n: String(st.req.total - st.req.done) })}`
                                      : `✓ ${t('complete_room_btn')}`}
                                  </Text>
                                </TouchableOpacity>
                              )
                            )}
                          </View>
                        )}
                      </View>
                    )
                  })}
                  {roomChecklist.some((i: any) => i.result === 'issue') && (
                    <Text style={{ fontSize: 10, color: '#6B7280', marginTop: 4 }}>{t('issue_blocks_note')}</Text>
                  )}
                </View>
              )
            })()}
          </View>
        )}

        {/* Take-home laundry — cleaner bags laundry on a clean and washes it at
            home for the per-bag bonus. Only shows when the tenant pays one. */}
        {isStarted && !isTask && !isResidential && showsLaundryCard(user._laundryBonus, linenHome, user._crewLogLaundry) && <TakeHomeLaundryCard job={job} user={user} bagColor={tx(bagColor)} readOnly={readOnly} paysBonus={user._laundryBonus > 0} />}

        {/* All laundry done on-site — one-tap flag, counted per crew on Payroll */}
        {isStarted && !isTask && !isResidential && (
          <View style={styles.card}>
            <TouchableOpacity onPress={toggleLaundryDoneOnsite} disabled={readOnly} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={[styles.checkbox, laundryDoneOnsite && styles.checkboxDone]}>
                {laundryDoneOnsite && <Text style={{ color: '#fff', fontSize: 13, fontWeight: '800' }}>✓</Text>}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.checkLabel}>🧺 {t('laundry_done_onsite')}</Text>
                <Text style={{ fontSize: 11, color: '#6B7280', marginTop: 2 }}>{t('laundry_done_onsite_hint')}</Text>
              </View>
            </TouchableOpacity>
          </View>
        )}

        {/* Pets at this clean — one-tap flag; adds the property pet fee to the invoice.
            Only shows when the property is pet-friendly or has a fee configured. */}
        {isStarted && !isTask && (petFriendly || petFee > 0) && (
          <View style={styles.card}>
            <TouchableOpacity onPress={togglePetFee} disabled={readOnly} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={[styles.checkbox, petFeeApplied && styles.checkboxDone]}>
                {petFeeApplied && <Text style={{ color: '#fff', fontSize: 13, fontWeight: '800' }}>✓</Text>}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.checkLabel}>🐾 {t('pet_at_clean')}{petFee > 0 ? ` — ${currencySymbol()}${petFee}` : ''}</Text>
                <Text style={{ fontSize: 11, color: '#6B7280', marginTop: 2 }}>{t('pet_at_clean_hint')}</Text>
              </View>
            </TouchableOpacity>
          </View>
        )}

        {/* Notes for the office. On a clean, Send (or Complete) sends each
            note to the office alone (lib/crewOfficeNotes, CKS 12/17), listed
            below with the office's seen mark. On a task, Complete adds it to
            Job notes as before. Not on a finished clean (readOnly). */}
        {isStarted && !readOnly && (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>{t('notes_for_office')}</Text>
            {sendsToOffice(job) && <Text style={{ fontSize: 11, color: '#6B7280', marginTop: 2, marginBottom: 6 }}>{t('office_note_hint')}</Text>}
            <TextInput style={styles.notesInput} value={notes} onChangeText={setNotes} placeholder={t(needsReturn ? 'needs_return_visit_ph' : 'notes_placeholder')} placeholderTextColor="#9CA3AF" multiline numberOfLines={3} maxLength={sendsToOffice(job) ? OFFICE_NOTE_MAX : undefined} />
            {isRepairVisit(job) && job.status !== 'completed' && !isLookAndQuoteNotes(job.internal_notes) && (
              <TouchableOpacity onPress={() => setNeedsReturn(v => !v)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 12 }}
                accessibilityRole="checkbox" accessibilityState={{ checked: needsReturn }}>
                <View style={[styles.checkbox, needsReturn && { backgroundColor: '#D97706', borderColor: '#D97706' }]}>
                  {needsReturn && <Text style={{ color: '#fff', fontSize: 13, fontWeight: '800' }}>✓</Text>}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.checkLabel, needsReturn && { color: '#B45309' }]}>↩ {t('needs_return_visit')}</Text>
                  <Text style={{ fontSize: 11, color: '#6B7280', marginTop: 2 }}>{t('needs_return_visit_hint')}</Text>
                </View>
              </TouchableOpacity>
            )}
            {sendsToOffice(job) && (
              <TouchableOpacity onPress={onSendOfficeNote} disabled={sendingNote || !officeNoteText(notes)}
                accessibilityRole="button"
                style={{ marginTop: 10, alignSelf: 'flex-start', backgroundColor: GOLD, borderRadius: 8, paddingVertical: 9, paddingHorizontal: 16, opacity: sendingNote || !officeNoteText(notes) ? 0.5 : 1 }}>
                <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>{sendingNote ? t('saving') : t('office_note_send')}</Text>
              </TouchableOpacity>
            )}
            {sendsToOffice(job) && sentNotes.length > 0 && (
              <View style={{ marginTop: 12, gap: 8 }}>
                {sentNotes.map(n => (
                  <View key={n.id} style={{ backgroundColor: '#F9FAFB', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: '#E5E7EB' }}>
                    <Text style={{ fontSize: 13, color: '#111827' }}>{n.note}</Text>
                    <Text style={{ fontSize: 11, color: n.seen_at ? '#15803D' : '#6B7280', marginTop: 4 }}>
                      {n.created_at ? ti(t('office_note_sent_at'), { time: fmtTimeAt(n.created_at, job?.client_addresses, locale) }) : t('office_note_waiting')}
                      {' · '}{n.seen_at ? `✓ ${t('office_note_seen')}` : t('office_note_not_seen')}
                    </Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}

        {/* The note for the client: said on the card, since it goes out as
            typed and the card above stays with the office. */}
        {isStarted && !readOnly && takesClientNote(job) && (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>{t('client_note_title')}</Text>
            <Text style={{ fontSize: 11, color: '#6B7280', marginTop: 2 }}>{t('client_note_hint')}</Text>
            <TextInput style={styles.notesInput} value={clientNote} onChangeText={setClientNote} placeholder={t('client_note_ph')} placeholderTextColor="#9CA3AF" multiline numberOfLines={3} maxLength={CLIENT_NOTE_MAX} />
          </View>
        )}

      </ScrollView>

      {viewPropertyPhoto && propertyPhotoUrl && (
        <PhotoViewer
          photos={[{ url: propertyPhotoUrl, caption: propLabel || null, meta: t('property_photo') }]}
          onClose={() => setViewPropertyPhoto(false)}
        />
      )}

      {shotViewer && shotViewer.photos.length > 0 && (
        <PhotoViewer
          // A saved shot opens from storage: its file on the phone may be gone.
          photos={shotViewer.photos.map(p => ({ url: p.state === 'saved' && p.fallback ? p.fallback : p.uri, caption: shotViewer.title }))}
          startIndex={shotViewer.index}
          onClose={() => setShotViewer(null)}
        />
      )}

      {stagingViewerIndex != null && stagingPhotos.length > 0 && (
        <PhotoViewer
          photos={stagingViewerPhotos(stagingPhotos, t)}
          startIndex={stagingViewerIndex}
          onClose={() => setStagingViewerIndex(null)}
        />
      )}

      {/* "Before you start": the office's note, dismissed only with "Got it" */}
      {!!crewNoteAtClockIn && (
        <CrewNoteModal visible={!!notePrompt} note={crewNoteAtClockIn} translated={tx(crewNoteAtClockIn)} place={propLabel}
          onGotIt={acknowledgeCrewNote} onNotYet={notePrompt?.then ? () => setNotePrompt(null) : null} />
      )}

      {/* "Check first" at Start, after the note: tick here, then "Start the
          clean" carries on with the start; "Not yet" backs out of it. */}
      {!!checkFirst && (
        <CheckFirstModal visible={!!cfPrompt} place={propLabel} view={checkFirst} started={cfStarted} canTick={cfCanTick}
          busy={cfBusy} tx={tx} nameOf={cfTickerName} onTick={tickCheckFirst} onPhoto={shootCheckFirst}
          onStart={startFromCheckFirst} onNotYet={() => setCfPrompt(null)} />
      )}

      {/* "How did the guests leave it?" at Complete (askStayFirst) and after a
          Finished video (askStayAfterVideo). A refused save says why (at
          Complete it stops the Complete); the next Complete asks again. */}
      <StayAskModal visible={stayAskOpen} stay={stay} mode={stayAskMode} videoSaved={stayAskVideoSaved}
        onSave={() => saveStayAsk()}
        onSaveNoPhotos={() => saveStayAsk({ photosSkipped: true })}
        onSkip={skipStayAsk}
        onClose={closeStayAsk}
        onTakePhotos={takeStayPhotos} />

      {/* The office's edit. A save updates this screen's clean in place (time
          on the card, crew re-read), and Home / Schedule re-read on the way back. */}
      {isAdminRole && (
        <OfficeEditSheet visible={showEdit} job={job} user={user} onClose={() => setShowEdit(false)}
          onSaved={patch => { onJobEdited?.(patch); details.load({ ...job, ...patch }).catch(() => {}) }} />
      )}

      {/* Pause modal */}
      <Modal visible={showPauseModal} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>⏸ {t('pause_title')}</Text>
            {/* Done here: the Complete, not a pause (iClean 12/04). Where
                Complete gives way to "not on this clean", so does this. */}
            {!completeNotOnClean && (
              <TouchableOpacity
                style={[styles.reasonBtn, { backgroundColor: '#10B981', borderColor: '#10B981', marginBottom: 16 }]}
                onPress={finishFromPause}
                disabled={saving}
              >
                <Text style={[styles.reasonBtnText, { color: '#fff', fontWeight: '700' }]}>✓ {isInspection ? t('insp_complete') : t('pause_finished')}</Text>
              </TouchableOpacity>
            )}
            <Text style={styles.modalSub}>{t('pause_coming_back')}</Text>
            {PAUSE_REASONS.map(({ value, key }) => (
              <TouchableOpacity
                key={value}
                style={[styles.reasonBtn, pauseReason === value && styles.reasonBtnActive]}
                onPress={() => setPauseReason(value)}
              >
                <Text style={[styles.reasonBtnText, pauseReason === value && { color: '#fff' }]}>{t(key)}</Text>
              </TouchableOpacity>
            ))}
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => { setShowPauseModal(false); setPauseReason('') }}>
                <Text style={{ color: '#6B7280', fontWeight: '600' }}>{t('cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalConfirmBtn, !pauseReason && { opacity: 0.4 }]} onPress={confirmPause} disabled={!pauseReason || saving}>
                {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={{ color: '#fff', fontWeight: '700' }}>{t('pause_job')}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Can't finish today (CKS 11/16) */}
      <Modal visible={showCantFinish} transparent animationType="slide" onRequestClose={() => { if (!saving) setShowCantFinish(false) }}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>⏸ {t('cant_finish_title')}</Text>
            <Text style={styles.modalSub}>{t('cant_finish_hint')}</Text>
            <Text style={[styles.modalSub, { fontWeight: '700', marginTop: 4 }]}>{t('cant_finish_pick')}</Text>
            {UNFINISHED_REASONS.map(({ value, key }) => (
              <TouchableOpacity
                key={value}
                style={[styles.reasonBtn, cantReason === value && styles.reasonBtnActive]}
                onPress={() => setCantReason(value)}
                disabled={saving}
              >
                <Text style={[styles.reasonBtnText, cantReason === value && { color: '#fff' }]}>{t(key)}</Text>
              </TouchableOpacity>
            ))}
            <TextInput
              value={cantNote}
              onChangeText={setCantNote}
              placeholder={t('cant_finish_note_ph')}
              placeholderTextColor="#9CA3AF"
              multiline
              maxLength={500}
              editable={!saving}
              style={{ borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 10, padding: 10, minHeight: 56, marginTop: 8, fontSize: 14, color: '#111827', textAlignVertical: 'top' }}
            />
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => { setShowCantFinish(false); setCantReason(''); setCantNote('') }} disabled={saving}>
                <Text style={{ color: '#6B7280', fontWeight: '600' }}>{t('cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalConfirmBtn, !cantReason && { opacity: 0.4 }]} onPress={confirmCantFinish} disabled={!cantReason || saving}>
                {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={{ color: '#fff', fontWeight: '700' }}>{t('cant_finish_send')}</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Whose time is this? — desk staff clocking in on a cleaner's clean */}
      <Modal visible={recordForOpen} transparent animationType="slide" onRequestClose={() => setRecordForOpen(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>⏱ {t('record_for_title')}</Text>
            <Text style={styles.modalSub}>{t('record_for_msg')}</Text>
            {/* The note gates a proxy punch too. Shown here rather than in a
                second modal (iOS can't present one while this one is up). The
                "Got it" is recorded as the person holding this phone, which is
                who actually read it; the cleaner is still asked on their own
                phone, since their clean is then under way and unconfirmed. */}
            {crewNoteNeedsAck && !!crewNoteAtClockIn && (
              <View style={{ marginBottom: 6 }}>
                <CrewNoteBanner note={crewNoteAtClockIn} translated={tx(crewNoteAtClockIn)} atClockIn confirmed={false} />
                <TouchableOpacity style={[styles.reasonBtn, { backgroundColor: '#1A1408' }]} onPress={acknowledgeCrewNote} accessibilityRole="button">
                  <Text style={[styles.reasonBtnText, { color: '#fff' }]}>✓ {t('crew_note_got_it')}</Text>
                </TouchableOpacity>
              </View>
            )}
            {crewOnJob.map(c => (
              <TouchableOpacity key={c.id} style={[styles.reasonBtn, styles.reasonBtnActive, crewNoteNeedsAck && { opacity: 0.4 }]} onPress={() => clockInAs(c.id)} disabled={saving || crewNoteNeedsAck}>
                <Text style={[styles.reasonBtnText, { color: '#fff' }]}>{c.isLead && showLeadTag(crewOnJob.length) ? `${c.name} (${t('lead_tag')})` : c.name}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={[styles.reasonBtn, crewNoteNeedsAck && { opacity: 0.4 }]} onPress={() => clockInAs(user.id)} disabled={saving || crewNoteNeedsAck}>
              <Text style={styles.reasonBtnText}>{t('record_for_me')}</Text>
            </TouchableOpacity>
            <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
              <TouchableOpacity style={styles.modalCancelBtn} onPress={() => setRecordForOpen(false)}>
                <Text style={{ color: '#6B7280', fontWeight: '600' }}>{t('cancel')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8F9FA' },
  header: { backgroundColor: NAVY, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 },
  backBtn: { padding: 4 },
  backText: { color: TEAL, fontSize: 14, fontWeight: '600' },
  headerTitle: { color: '#fff', fontSize: 16, fontWeight: '700', flex: 1, textAlign: 'center', marginHorizontal: 8 },
  scroll: { padding: 16, paddingBottom: 40 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, marginBottom: 12, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 2, borderWidth: 1, borderColor: '#F3F4F6' },
  clientName: { fontSize: 20, fontWeight: '800', color: '#111827', marginBottom: 6 },
  routeStopBadge: { alignSelf: 'flex-start', backgroundColor: '#F5F3FF', borderColor: '#DDD6FE', borderWidth: 1, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 4, marginBottom: 8 },
  routeStopText: { fontSize: 12, fontWeight: '800', color: '#6D28D9' },
  timeRow: { fontSize: 14, color: '#374151', marginBottom: 6, fontWeight: '500' },
  editBtn: { alignSelf: 'flex-start', borderWidth: 1.5, borderColor: TEAL, borderRadius: 10, paddingVertical: 7, paddingHorizontal: 12, marginBottom: 8 },
  editBtnText: { color: SLATE_DARK, fontSize: 13, fontWeight: '800' },
  address: { fontSize: 13, color: TEAL, marginBottom: 14, fontWeight: '500' },
  addressDirections: { fontWeight: '700' },
  propSpecs: { fontSize: 14, color: '#374151', fontWeight: '700', marginTop: -8, marginBottom: 14 },
  infoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginBottom: 10, padding: 10, backgroundColor: '#F9FAFB', borderRadius: 10 },
  infoIcon: { fontSize: 18 },
  infoLabel: { fontSize: 10, color: '#9CA3AF', fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  infoValue: { fontSize: 14, color: '#111827', fontWeight: '600', marginTop: 2 },
  crewClock: { fontSize: 12, color: '#6B7280', fontWeight: '500' },
  crewClockOn: { color: '#15803D', fontWeight: '600' },
  infoOriginal: { fontSize: 12, color: '#9CA3AF', marginTop: 2 },
  callBtn: { marginTop: 4, backgroundColor: '#F0FDF4', borderWidth: 1, borderColor: '#BBF7D0', borderRadius: 10, padding: 12, alignItems: 'center' },
  callBtnText: { color: '#15803D', fontSize: 13, fontWeight: '700' },
  messagesBtn: { marginTop: 8, backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#6EE7B7', borderRadius: 10, padding: 12, alignItems: 'center' },
  messagesBtnText: { color: '#065F46', fontSize: 13, fontWeight: '700' },
  actionRow: { flexDirection: 'row', gap: 6, marginTop: 10 },
  actionChip: { flex: 1, alignItems: 'center', paddingVertical: 8, paddingHorizontal: 2, borderRadius: 10, borderWidth: 1, borderColor: '#E5E7EB', backgroundColor: '#F9FAFB' },
  actionChipIcon: { fontSize: 17 },
  actionChipLabel: { fontSize: 10, fontWeight: '700', color: '#4B5563', marginTop: 2 },
  // A checklist line for trainees only (traineeChip).
  traineeChip: { alignSelf: 'flex-start', marginTop: 3, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 8, borderWidth: 1, borderColor: '#DDD6FE', backgroundColor: '#F5F3FF' },
  traineeChipText: { fontSize: 9, fontWeight: '800', color: '#6D28D9' },
  photosBtn: { marginTop: 8, backgroundColor: '#F5F3FF', borderWidth: 1, borderColor: '#DDD6FE', borderRadius: 10, padding: 12, alignItems: 'center' },
  photosBtnText: { color: '#7C3AED', fontSize: 13, fontWeight: '700' },
  suppliesBtn: { marginTop: 8, backgroundColor: '#FFFBEB', borderWidth: 1, borderColor: '#FCD34D', borderRadius: 10, padding: 12, alignItems: 'center' },
  suppliesBtnText: { color: '#92400E', fontSize: 13, fontWeight: '700' },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: '#111827' },
  timeEntry: { backgroundColor: '#F9FAFB', borderRadius: 8, padding: 10, marginBottom: 6, borderWidth: 1, borderColor: '#E5E7EB' },
  timeEntryText: { fontSize: 12, color: '#374151', fontWeight: '600' },
  timeEntryDuration: { fontSize: 12, color: TEAL, fontWeight: '700', marginTop: 2 },
  timeEntryReason: { fontSize: 11, color: '#9CA3AF', marginTop: 2 },
  clockBtn: { flex: 1, borderRadius: 12, padding: 14, alignItems: 'center', justifyContent: 'center' },
  // The label takes the button's whole width. Sized to its own text, Android
  // can measure "🚗 On my way" a little narrower than it draws (bold + an
  // emoji), wrap "way" onto a second line and clip it: the button read
  // "🚗 On my" on a Samsung (11/12).
  clockBtnText: { color: '#fff', fontSize: 14, fontWeight: '700', alignSelf: 'stretch', textAlign: 'center' },
  progressBg: { height: 6, backgroundColor: '#F3F4F6', borderRadius: 3, marginBottom: 14, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: TEAL, borderRadius: 3 },
  checkItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#F9FAFB', gap: 12 },
  checkbox: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: '#E5E7EB', alignItems: 'center', justifyContent: 'center' },
  checkboxDone: { backgroundColor: TEAL, borderColor: TEAL },
  checkLabel: { fontSize: 13, color: '#374151', flex: 1 },
  answerPill: { paddingVertical: 6, paddingHorizontal: 16, borderRadius: 14, borderWidth: 1, borderColor: '#E5E7EB', backgroundColor: '#fff' },
  answerPillOn: { backgroundColor: TEAL, borderColor: TEAL },
  answerPillText: { fontSize: 12, fontWeight: '800', color: '#374151' },
  answerPillTextOn: { color: '#fff' },
  answerInput: { borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 13, color: '#111827', backgroundColor: '#fff' },
  answerInputText: { minHeight: 56, textAlignVertical: 'top' },
  answerInputDone: { borderColor: '#6EE7B7', backgroundColor: '#ECFDF5' },
  itemPhotoBtn: { padding: 8, borderRadius: 8, backgroundColor: '#F3F4F6', borderWidth: 1, borderColor: '#E5E7EB' },
  itemPhotoBtnDone: { backgroundColor: '#ECFDF5', borderColor: '#6EE7B7' },
  itemPhotoBtnText: { fontSize: 14 },
  notesInput: { borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 10, padding: 12, fontSize: 13, color: '#111827', minHeight: 80, textAlignVertical: 'top', marginTop: 8 },
  completedBanner: { backgroundColor: '#D1FAE5', borderRadius: 14, padding: 18, alignItems: 'center' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalCard: { backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 24, paddingBottom: 40 },
  modalTitle: { fontSize: 18, fontWeight: '800', color: '#111827', marginBottom: 6 },
  modalSub: { fontSize: 13, color: '#9CA3AF', marginBottom: 16 },
  reasonBtn: { padding: 14, borderRadius: 12, borderWidth: 1.5, borderColor: '#E5E7EB', marginBottom: 8, backgroundColor: '#F9FAFB' },
  reasonBtnActive: { backgroundColor: NAVY, borderColor: NAVY },
  reasonBtnText: { fontSize: 14, fontWeight: '600', color: '#374151' },
  modalCancelBtn: { flex: 1, padding: 14, borderRadius: 12, alignItems: 'center', backgroundColor: '#F3F4F6' },
  modalConfirmBtn: { flex: 1, padding: 14, borderRadius: 12, alignItems: 'center', backgroundColor: '#EF4444' },
})
