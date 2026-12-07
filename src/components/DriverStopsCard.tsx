// "🚐 Your linen drops" — the linen driver's day on Home.
//
// A driver (jobs.driver_user_id, web migration 20261103214000_driver_on_clean)
// brings each clean its clean linen and takes the soiled away. The office puts
// them on the clean, or a property's default drivers do. They are NOT the
// clean's crew: they don't clock in to it, so this card opens no job. Each stop
// says when and where, who's cleaning, the door code, and the linen to bring
// (the property's Linens par plus this clean's extras, as on the Pull Sheet),
// with two buttons: Picked up and Dropped off (driver_mark_linen, which the
// office sees on the clean). A finished stop folds to one line so the next one
// is on screen; a tap opens it again. Today is open; the next six days are
// listed below. Under today's stops, the day's end: where the soiled bags went,
// the office or the owner's home (driver_return_linen; CKS, 2026-11-07).
//
// A property that sets pickup minutes (CKS, 2026-11-09: Sedona 45 before
// checkout, Cottonwood 15) gives its stop a pickup time, and the day's stops
// run in pickup order, so the card is the driver's morning pickup list at the
// office (lib/driverStops: pickupMinutes, orderByPickup).
//
// Renders nothing for anyone who drives no clean this week, so it costs crew
// who aren't drivers one small read.

import React, { useEffect, useMemo, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, Linking, Alert, ActivityIndicator } from 'react-native'
import { supabase } from '../lib/supabase'
import { useLang } from '../contexts/LangContext'
import { ti, localeFor, capFirst } from '../lib/i18n'
import { tv } from '../lib/vocab'
import { translateTexts, normalizeText } from '../lib/machineTranslate'
import { cachedRead } from '../lib/dataCache'
import { driverStopsRead, driverLinenReads, driverPickupReads, driverReturnRead } from '../lib/jobReads'
import { linenFor, stopsByDay, stopFinished, primaryTick, crewFirstNames, pickupsByPlace, orderByPickup, minutesToClock, returnTick, nextReturn, type LinenRow, type ExtraRow, type PickupPlace, type LinenReturn, type ReturnPlace } from '../lib/driverStops'
import { fmtWallTime } from '../lib/nextArrival'
import { bagLine } from '../lib/laundryBags'
import { setPartsLookup, partNames, type LinenTypeRow } from '../lib/linenSets'
import { fmtTimeAt, fmtDate, dayKey, todayKey } from '../lib/timezone'
import { GOLD_MUTED, SLATE, BORDER, TEXT, TEXT_MUTED } from '../lib/theme'
import { mapsUrl } from '../lib/mapsLink'

type Ticks = { linen_dropped_at: string | null; linen_collected_at: string | null }

export function DriverStopsCard({ user, reloadKey }: { user: any; reloadKey?: unknown }) {
  const { t, lang } = useLang()
  const locale = localeFor(lang)
  const today = todayKey()
  const [stops, setStops] = useState<any[]>([])
  const [linen, setLinen] = useState<LinenRow[]>([])
  const [extras, setExtras] = useState<ExtraRow[]>([])
  // The company's linen types: what each set holds, shown under it (lib/linenSets).
  const [types, setTypes] = useState<LinenTypeRow[]>([])
  const [names, setNames] = useState<Map<string, string>>(new Map())
  // Pickup time by property id, minutes after midnight on its clock.
  const [pickups, setPickups] = useState<Map<string, number>>(new Map())
  // Ticks saved on this phone since the last read.
  const [ticked, setTicked] = useState<Record<string, Ticks>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [openDays, setOpenDays] = useState<Record<string, boolean>>({})
  // A stop's item list, folded: crews move whole bags (CKS, 2026-11-04).
  const [openItems, setOpenItems] = useState<Record<string, boolean>>({})
  // A finished stop the driver opened again (to check it or untick a slip).
  const [openDone, setOpenDone] = useState<Record<string, boolean>>({})
  // Today's end-of-day bag return (one per driver per day), and the place being saved.
  const [ret, setRet] = useState<LinenReturn>(null)
  const [returnBusy, setReturnBusy] = useState<ReturnPlace | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { data } = await cachedRead(driverStopsRead(user, new Date()))
      const rows = (data as any[]) ?? []
      if (cancelled) return
      setStops(rows)
      setTicked({})
      if (rows.length === 0) return
      const reads = driverLinenReads(user, rows)
      const pick = driverPickupReads(user, rows)
      // The pickup reads fail on their own (a database without the column):
      // no pickup times then, and the rest of the card as it was.
      const [l, x, pp, pc, r, ty] = await Promise.all([cachedRead(reads.linen), cachedRead(reads.extras),
        cachedRead(pick.places).catch(() => ({ data: null, error: true })),
        cachedRead(pick.company).catch(() => ({ data: null, error: true })),
        cachedRead(driverReturnRead(user, today)).catch(() => ({ data: null, error: true })),
        // Fails alone on a database without the pieces: no pieces show then.
        cachedRead(reads.types).catch(() => ({ data: null, error: true }))])
      const places = pp.error ? [] : ((pp.data as PickupPlace[]) ?? [])
      const linenRows = ((l.data as any[]) ?? []) as LinenRow[]
      const typeRows = ty.error ? [] : (((ty.data as any[]) ?? []) as LinenTypeRow[])
      // Owner-typed linen names (and set pieces) in the driver's language; seeded ones resolve locally.
      const m = await translateTexts(lang, [...new Set([...linenRows.map(r => r.item_name), ...partNames(typeRows)])]).catch(() => new Map<string, string>())
      if (cancelled) return
      setLinen(linenRows)
      setTypes(typeRows)
      setExtras(((x.data as any[]) ?? []) as ExtraRow[])
      setRet(((r.data as any) ?? null) as LinenReturn)
      setNames(m)
      setPickups(pickupsByPlace(places, pc.error ? null : (pc.data as any)?.default_checkout_time))
    })().catch(() => { if (!cancelled) setStops([]) })
    return () => { cancelled = true }
  }, [user.id, user.tenant_id, lang, reloadKey, today])

  const days = useMemo(() => stopsByDay(stops, at => dayKey(at))
    .map(d => ({ ...d, stops: orderByPickup(d.stops, (s: any) => pickups.get(s.client_addresses?.id) ?? null) })), [stops, pickups])

  if (stops.length === 0) return null

  const linenName = (s: string) => names.get(normalizeText(s)) ?? tv(lang, s)
  // What a set holds, counted out for the stop: "2 × King fitted sheet · …".
  const setParts = setPartsLookup(types, linenName)
  const ticksOf = (s: any): Ticks => ticked[s.id] ?? { linen_dropped_at: s.linen_dropped_at, linen_collected_at: s.linen_collected_at }

  async function mark(stop: any, step: 'dropped' | 'collected', done: boolean) {
    setBusy(`${stop.id}:${step}`)
    const { data, error } = await supabase.rpc('driver_mark_linen', { p_job_id: stop.id, p_step: step, p_done: done })
    setBusy(null)
    if (error || !data) {
      Alert.alert(t('driver_tick_failed_title'), t('driver_tick_failed'))
      return
    }
    setTicked(prev => ({ ...prev, [stop.id]: data as Ticks }))
    // A tick that finishes the stop folds it, even one opened by hand.
    setOpenDone(prev => ({ ...prev, [stop.id]: false }))
  }

  // The day's end: a tap records the place (with the time), a tap on the other
  // place moves it (the first time stays), a tap on the ticked one takes it back.
  async function markReturn(place: ReturnPlace) {
    const to = nextReturn(ret, place)
    setReturnBusy(place)
    const { data, error } = await supabase.rpc('driver_return_linen', { p_day: today, p_to: to })
    setReturnBusy(null)
    if (error) {
      Alert.alert(t('driver_tick_failed_title'), t('driver_tick_failed'))
      return
    }
    setRet(to ? ((data as any) ?? null) as LinenReturn : null)
  }

  function openMaps(addr: any) {
    const url = mapsUrl(addr)
    if (url) Linking.openURL(url).catch(() => {})
  }

  const dayLabel = (day: string, first: any) => day === today ? t('today')
    : capFirst(fmtDate(first.scheduled_start, locale, { weekday: 'long' }))

  const renderStop = (s: any) => {
    const addr = s.client_addresses ?? {}
    const tk = ticksOf(s)
    const finished = stopFinished({ status: s.status, ...tk })
    const when = fmtTimeAt(s.scheduled_start, addr, locale)
    const where = addr.nickname || addr.street || '—'
    // Finished: one line, so the next stop isn't pushed off the screen (CKS,
    // 2026-11-04). A tap opens it again.
    if (finished && !openDone[s.id]) {
      return (
        <TouchableOpacity key={s.id} onPress={() => setOpenDone(p => ({ ...p, [s.id]: true }))} activeOpacity={0.7}
          accessibilityRole="button" accessibilityState={{ expanded: false }} style={[styles.stop, styles.stopFolded]}>
          <Text style={styles.foldedText} numberOfLines={1}>
            <Text style={styles.foldedTick}>✓</Text>  {when}  ·  {where}
          </Text>
          <Text style={styles.foldedChevron}>▸</Text>
        </TouchableOpacity>
      )
    }
    const items = linenFor(s, linen, extras)
    const crew = crewFirstNames(s)
    // Which bags and how many first: that is what a crew carrying closed bags
    // checks; the item list folds away behind a tap.
    const bags = bagLine(addr.laundry_bag_count, addr.laundry_bag_color, n => n === 1 ? t('bags_one') : ti(t('bags_n'), { n: String(n) }))
    const primary = primaryTick(tk)
    const pickupAt = pickups.get(addr.id)
    const pickupText = pickupAt == null ? null : fmtWallTime(minutesToClock(pickupAt), locale)
    return (
      <View key={s.id} style={[styles.stop, finished && styles.stopDone]}>
        {finished
          ? (
            <TouchableOpacity onPress={() => setOpenDone(p => ({ ...p, [s.id]: false }))} activeOpacity={0.7}
              accessibilityRole="button" accessibilityState={{ expanded: true }}>
              <Text style={styles.stopHead}>▾ ✓  {when}  ·  {where}</Text>
            </TouchableOpacity>
          )
          : <Text style={styles.stopHead}>{when}  ·  {where}</Text>}
        {!!(addr.street || addr.city) && (
          <TouchableOpacity onPress={() => openMaps(addr)} activeOpacity={0.6}>
            <Text style={styles.link}>{[addr.street, addr.city].filter(Boolean).join(', ')}  ·  {t('directions')} ›</Text>
          </TouchableOpacity>
        )}
        {!!pickupText && <Text style={styles.pickup}>⏰ {ti(t('driver_pickup_at'), { time: pickupText })}</Text>}
        {!!bags && <Text style={styles.bags}>🧺 {bags}</Text>}
        {!!addr.lockbox_code?.trim() && <Text style={styles.line}>🔑 {t('lockbox')}: {addr.lockbox_code}</Text>}
        {crew.length > 0 && <Text style={styles.line}>{ti(t('driver_cleaning'), { names: crew.join(', ') })}</Text>}
        {items.length > 0 && (
          <TouchableOpacity onPress={() => setOpenItems(p => ({ ...p, [s.id]: !p[s.id] }))} activeOpacity={0.7}
            accessibilityRole="button" accessibilityState={{ expanded: !!openItems[s.id] }}>
            <Text style={styles.fold}>{openItems[s.id] ? '▾' : '▸'} {t('driver_whats_in')} ({items.length})</Text>
          </TouchableOpacity>
        )}
        {items.length > 0 && openItems[s.id] && (() => {
          // A set with pieces gets its own line and its pieces under it, so the
          // driver checks each sheet in the bag (Todd, 2026-12-07); a list with
          // no sets that say what's in them stays one line.
          const pieces = items.map(i => setParts({ item_name: i.name, linen_item_type_id: i.linen_item_type_id }, i.qty))
          if (!pieces.some(Boolean)) return <Text style={styles.line}>{items.map(i => `${i.qty} × ${linenName(i.name)}`).join(' · ')}</Text>
          return items.map((i, k) => (
            <View key={`${s.id}:${k}`}>
              <Text style={styles.line}>{i.qty} × {linenName(i.name)}</Text>
              {!!pieces[k] && <Text style={styles.pieces}>{pieces[k]}</Text>}
            </View>
          ))
        })()}
        {!bags && items.length === 0 && <Text style={styles.muted}>{t('driver_no_bags')}</Text>}
        {/* Picked up first (CKS, 2026-11-04): their day starts with the bags at
            the office. Neither is highlighted until one is ticked. */}
        <View style={styles.buttons}>
          <TickButton label={t('driver_picked_up')} at={tk.linen_collected_at} addr={addr} locale={locale}
            busy={busy === `${s.id}:collected`} primary={primary === 'pickup'}
            onPress={() => mark(s, 'collected', !tk.linen_collected_at)} />
          <TickButton label={t('driver_dropped')} at={tk.linen_dropped_at} addr={addr} locale={locale}
            busy={busy === `${s.id}:dropped`} primary={false}
            onPress={() => mark(s, 'dropped', !tk.linen_dropped_at)} />
        </View>
      </View>
    )
  }

  const drops = (n: number) => n === 1 ? t('driver_n_drops_one') : ti(t('driver_n_drops'), { n: String(n) })
  const todays = days.find(d => d.day === today)
  const later = days.filter(d => d.day > today)

  return (
    <View style={styles.card}>
      <Text style={styles.title}>🚐 {t('driver_title')}</Text>
      {todays
        ? (<>
            <Text style={styles.dayHead}>{t('today')} · {drops(todays.stops.length)}</Text>
            {todays.stops.map(renderStop)}
            {/* The day's end (CKS, 2026-11-07): the leads bring the soiled bags
                to the office or the owner's home, and the office sees where and when. */}
            <View style={styles.returnBox}>
              <Text style={styles.returnHead}>🧺 {t('driver_return_title')}</Text>
              <View style={styles.buttons}>
                <TickButton label={t('driver_return_office')} at={returnTick(ret, 'office')} addr={todays.stops[0].client_addresses ?? {}}
                  locale={locale} busy={returnBusy === 'office'} primary={false} onPress={() => markReturn('office')} />
                <TickButton label={t('driver_return_home')} at={returnTick(ret, 'owner_home')} addr={todays.stops[0].client_addresses ?? {}}
                  locale={locale} busy={returnBusy === 'owner_home'} primary={false} onPress={() => markReturn('owner_home')} />
              </View>
            </View>
          </>)
        : <Text style={styles.muted}>{t('driver_none_today')}</Text>}
      {later.map(d => (
        <View key={d.day}>
          <TouchableOpacity onPress={() => setOpenDays(p => ({ ...p, [d.day]: !p[d.day] }))} activeOpacity={0.7}>
            <Text style={styles.dayHead}>
              {openDays[d.day] ? '▾' : '▸'} {dayLabel(d.day, d.stops[0])} · {drops(d.stops.length)}
            </Text>
          </TouchableOpacity>
          {openDays[d.day] && d.stops.map(renderStop)}
        </View>
      ))}
    </View>
  )
}

// Tapped once: ticked, with the time. Tapped again: unticked (a slip of the thumb).
function TickButton({ label, at, addr, locale, busy, primary, onPress }: {
  label: string; at: string | null; addr: any; locale: string; busy: boolean; primary: boolean; onPress: () => void
}) {
  const done = !!at
  return (
    <TouchableOpacity onPress={onPress} disabled={busy} activeOpacity={0.8}
      accessibilityRole="checkbox" accessibilityState={{ checked: done }}
      style={[styles.btn, done ? styles.btnDone : primary ? styles.btnPrimary : styles.btnPlain]}>
      {busy
        ? <ActivityIndicator size="small" color={done || primary ? '#fff' : SLATE} />
        : <>
            <Text style={[styles.btnText, (done || primary) && styles.btnTextOn]} numberOfLines={1}>
              {done ? `✓ ${label}` : label}
            </Text>
            {done && <Text style={styles.btnTime} numberOfLines={1}>{fmtTimeAt(at, addr, locale)}</Text>}
          </>}
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#F0F9FF', borderRadius: 14, borderWidth: 1, borderColor: '#BAE6FD', padding: 14, margin: 16 },
  title: { fontSize: 16, fontWeight: '700', color: SLATE, marginBottom: 4 },
  dayHead: { fontSize: 13, fontWeight: '700', color: GOLD_MUTED, marginTop: 10, marginBottom: 2 },
  stop: { borderTopWidth: 1, borderTopColor: BORDER, paddingVertical: 10 },
  stopDone: { opacity: 0.55 },
  stopFolded: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8 },
  foldedText: { flex: 1, fontSize: 13, fontWeight: '600', color: TEXT_MUTED },
  foldedTick: { color: '#15803D', fontWeight: '700' },
  foldedChevron: { fontSize: 13, color: TEXT_MUTED, marginLeft: 8 },
  stopHead: { fontSize: 14, fontWeight: '700', color: TEXT },
  link: { fontSize: 13, color: SLATE, marginTop: 4, textDecorationLine: 'underline' },
  line: { fontSize: 13, color: TEXT, marginTop: 4 },
  pieces: { fontSize: 12, color: TEXT_MUTED, marginTop: 1, marginLeft: 12 },
  bags: { fontSize: 14, fontWeight: '700', color: TEXT, marginTop: 6 },
  pickup: { fontSize: 14, fontWeight: '700', color: SLATE, marginTop: 6 },
  fold: { fontSize: 13, color: SLATE, marginTop: 4, fontWeight: '600' },
  muted: { fontSize: 12, color: TEXT_MUTED, marginTop: 4 },
  buttons: { flexDirection: 'row', gap: 8, marginTop: 10 },
  returnBox: { borderTopWidth: 1, borderTopColor: BORDER, paddingTop: 10 },
  returnHead: { fontSize: 14, fontWeight: '700', color: TEXT },
  btn: { flex: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center', borderWidth: 1, minHeight: 48 },
  btnPrimary: { backgroundColor: SLATE, borderColor: SLATE },
  btnDone: { backgroundColor: '#15803D', borderColor: '#15803D' },
  btnPlain: { backgroundColor: '#fff', borderColor: BORDER },
  btnText: { fontSize: 13, fontWeight: '700', color: SLATE },
  btnTextOn: { color: '#fff' },
  btnTime: { fontSize: 11, fontWeight: '600', color: '#fff', marginTop: 2, opacity: 0.9 },
})
