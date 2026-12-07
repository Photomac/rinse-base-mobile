// "Get ready for today" — the crew's morning prep card on the Dashboard.
//
// Every line is derived from data the office already keeps, and a line only
// renders when it applies to one of THIS crew member's remaining cleans today.
// A crew with nothing to prep sees no card at all — an empty checklist every
// morning trains people to ignore it.
//
//   🧺 Linens to bring   — tenant opt-in (tenants.crew_prep_linens). Same math
//                          as the web Linen Pull Sheet: the property's Linens
//                          par + any per-turnover extra for that job, floored
//                          at 0. Off by default: companies with a linen
//                          service or linen room don't want this on a phone.
//   ⏰ Arriving today     — a confirmed guest stay checks in today at a property
//                          being cleaned today, or its calendar is blocked from
//                          today (said as a block — it may be an owner stay or
//                          another site's booking). Prep-day buffers and
//                          cross-listing echoes are skipped (lib/nextArrival).
//   🧴 Restock            — supplies still flagged low at today's properties.
//   🔑 Access             — no lockbox code AND no arrival instructions.
//   ☑ Check first today  — the Check first lines (lib/checkFirst.ts) at today's
//                          properties, grouped by property. Read here, ticked
//                          on the clean itself.
//
// Deliberately NOT a "read notes" line: property crew_notes are standing notes
// present on nearly every property, and 94% of cleans carry a sync-written
// internal_notes ("X checking out, next guest in 4d"). Either would show every
// single day. Check first is the "must read" signal the office sets on purpose,
// and the only one shown here.
//
// Ticks are per crew member, per tenant day, stored on the phone only — they
// are a personal checklist, not a record anyone else reads.

import React, { useEffect, useMemo, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useLang } from '../contexts/LangContext'
import { tv } from '../lib/vocab'
import { translateTexts, normalizeText } from '../lib/machineTranslate'
import { ti, localeFor } from '../lib/i18n'
import { cachedRead } from '../lib/dataCache'
// Shared with the offline day pack, which saves tomorrow's card tonight.
import { prepJobs, prepReads } from '../lib/jobReads'
import { pickNextArrival, fmtWallTime, type ArrivalRow } from '../lib/nextArrival'
import { linesByProperty } from '../lib/checkFirst'
import { setPartsLookup, partNames, type LinenTypeRow } from '../lib/linenSets'
import { todayKey, zoneTag } from '../lib/timezone'
import { GOLD, GOLD_MUTED, SLATE, BORDER, TEXT, TEXT_MUTED } from '../lib/theme'

type Prop = { job: any; name: string }
type Section = {
  key: string; icon: string; title: string; sub?: string
  // detail: a smaller line under the text (what a linen set holds).
  lines: { text: string; job?: any; detail?: string }[]
}

export function PrepCard({ user, jobs, onJobPress }: { user: any; jobs: any[]; onJobPress: (job: any) => void }) {
  const { t, lang } = useLang()
  const locale = localeFor(lang)
  const today = todayKey()
  const storeKey = `prep:${user.id}:${today}`

  // Only cleans still ahead of (or under) the crew need prep. Laundry runs,
  // tasks and inspections don't take linens or supplies to a property.
  const cleans = useMemo(() => prepJobs(jobs), [jobs])
  const props: Prop[] = useMemo(() => cleans.map((j: any) => ({
    job: j, name: j.client_addresses?.nickname || j.client_addresses?.street || '—',
  })), [cleans])
  const sig = cleans.map((j: any) => j.id).join(',')

  const [sections, setSections] = useState<Section[]>([])
  const [done, setDone] = useState<Record<string, boolean>>({})
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    AsyncStorage.getItem(storeKey).then(raw => { try { setDone(raw ? JSON.parse(raw) : {}) } catch { setDone({}) } }).catch(() => {})
  }, [storeKey])

  useEffect(() => {
    if (props.length === 0) { setSections([]); return }
    let cancelled = false
    ;(async () => {
      const addrIds = [...new Set(props.map(p => p.job.client_addresses?.id))]
      const nameByAddr: Record<string, string> = {}
      const jobByAddr: Record<string, any> = {}
      props.forEach(p => { nameByAddr[p.job.client_addresses?.id] = p.name; jobByAddr[p.job.client_addresses?.id] ||= p.job })

      // Each read is cached like the rest of the day, so the card survives a
      // dead zone. A failed read just drops its section — never the card.
      // Owner-typed names (custom linens, custom supplies) in the crew's
      // language via translate-crew-text; seeded names resolve locally through
      // vocab.ts and are never sent. Falls back to English on any failure.
      const mtx = async (names: string[]) => {
        const m = await translateTexts(lang, names)
        return (s: string) => m.get(normalizeText(s)) ?? tv(lang, s)
      }
      // Keyed by the day (lib/jobReads): the day pack saves tomorrow's copy
      // tonight, and a copy may hold more properties than today's — every
      // line below is looked up by today's own properties and jobs.
      const reads = prepReads(user, cleans, today)
      const [tenRes, addrRes, resvRes, restockRes, cfRes] = await Promise.all([
        cachedRead(reads.tenant), cachedRead(reads.addresses), cachedRead(reads.stays), cachedRead(reads.restock),
        cachedRead(reads.checkFirst),
      ])
      const tenant: any = tenRes.data ?? {}
      const addrs: any[] = addrRes.data ?? []
      const addrById: Record<string, any> = {}
      addrs.forEach(a => { addrById[a.id] = a })
      const out: Section[] = []

      // ☑ Check first — first: it is the one the office asked to be read.
      // One line per property, its lines in the office's order (📷 = a photo
      // is asked for). Read-only: they're ticked on the clean.
      const cfBy = linesByProperty(((cfRes.data as any[]) ?? []).filter((l: any) => nameByAddr[l.address_id]))
      const cx = await mtx(Object.values(cfBy).flatMap(ls => ls.map((l: any) => String(l.body))))
      const cfLines = addrIds.filter(id => cfBy[id]?.length).map(id => ({
        text: `${nameByAddr[id]}: ${cfBy[id].map((l: any) => `${cx(l.body)}${l.photo_required ? ' 📷' : ''}`).join(' · ')}`,
        job: jobByAddr[id],
      }))
      if (cfLines.length) out.push({ key: 'checkfirst', icon: '☑', title: t('check_first_prep_title'), lines: cfLines })

      // 🧺 Linens
      if (tenant.crew_prep_linens) {
        const [{ data: linen }, { data: extras }, ty] = await Promise.all([
          cachedRead(reads.linen), cachedRead(reads.extras),
          // What each set holds; fails alone (a database without the pieces).
          cachedRead(reads.types).catch(() => ({ data: null, error: true })),
        ])
        const types = (ty as any).error ? [] : (((ty as any).data as LinenTypeRow[]) ?? [])
        const invById: Record<string, any> = {}
        ;(linen ?? []).forEach((l: any) => { invById[l.id] = l })
        const extraFor: Record<string, number> = {}  // `${jobId}:${inventoryId}`
        ;(extras ?? []).forEach((x: any) => { extraFor[`${x.job_id}:${x.inventory_id}`] = x.extra_qty || 0 })
        // type: the first line's linen type, for its pieces (lines of one name are one type).
        const totals: Record<string, { qty: number; order: number; type: string | null }> = {}
        let cleansWithLinen = 0
        for (const p of props) {
          const rows = (linen ?? []).filter((l: any) => l.address_id === p.job.client_addresses?.id)
          if (rows.length) cleansWithLinen++
          for (const l of rows) {
            const qty = Math.max(0, (l.par_level || 0) + (extraFor[`${p.job.id}:${l.id}`] || 0))
            const cur = totals[l.item_name] ||= { qty: 0, order: l.sort_order ?? 9999, type: l.linen_item_type_id ?? null }
            cur.qty += qty
            cur.order = Math.min(cur.order, l.sort_order ?? 9999)
          }
        }
        // Custom linen names (owner-typed) and set pieces → crew language; seeded ones resolve locally.
        const lx = await mtx([...Object.keys(totals), ...partNames(types)])
        // What a set holds, counted out for the day: "4 × King fitted sheet · …".
        const setParts = setPartsLookup(types, lx)
        const lines = Object.entries(totals).filter(([, v]) => v.qty > 0)
          .sort((a, b) => (a[1].order - b[1].order) || a[0].localeCompare(b[0]))
          .map(([name, v]) => ({ text: `${v.qty} × ${lx(name)}`, detail: setParts({ item_name: name, linen_item_type_id: v.type }, v.qty) || undefined }))
        // Owner-typed and almost never a bare color in practice ("Blue laundry
        // bags", "Labelled bag - GP6"): translate the phrase; only wrap a bare
        // color in the "{color} bags" template.
        const bagIds = [...new Set(props.map(p => p.job.client_addresses?.id))].filter(id => addrById[id]?.laundry_bag_color)
        const bx = await mtx(bagIds.map(id => String(addrById[id].laundry_bag_color)))
        const bags = bagIds.map(id => {
          const raw = String(addrById[id].laundry_bag_color).trim()
          const shown = /bag|bolsa|saco|sacola/i.test(raw) ? bx(raw) : ti(t('prep_bags'), { color: bx(raw) })
          return { text: `${nameByAddr[id]}: ${shown}`, job: jobByAddr[id] }
        })
        if (lines.length) out.push({
          key: 'linens', icon: '🧺', title: t('prep_linens_title'),
          sub: ti(t('prep_linens_sub'), { n: String(cleansWithLinen) }), lines: [...lines, ...bags],
        })
      }

      // ⏰ Arriving today — property default, then tenant default, when the feed
      // sends no time (iCal never does). A block is said to be a block: it used
      // to read "guest arrives 4:00 PM" off an "Airbnb (Not available)" row the
      // office's schedule didn't show as an arrival (Precision H&W, 2026-10-03).
      const arrivals: Record<string, { time: string | null; hold: boolean }> = {}
      const resvByAddr: Record<string, ArrivalRow[]> = {}
      ;(resvRes.data ?? []).forEach((r: any) => { if (nameByAddr[r.address_id]) (resvByAddr[r.address_id] ||= []).push(r) })
      for (const [id, rows] of Object.entries(resvByAddr)) {
        // pickNextArrival re-filters to today, so an offline cache hit from
        // yesterday can't surface yesterday's arrivals.
        const n = pickNextArrival(today, rows,
          { property: addrById[id]?.default_checkin_time, company: tenant.default_checkin_time })
        if (n.kind !== 'none' && n.sameDay) arrivals[id] = { time: n.time, hold: n.kind === 'hold' }
      }
      const arrivalLines = Object.entries(arrivals)
        .sort((a, b) => (a[1].time || '99').localeCompare(b[1].time || '99'))
        .map(([id, a]) => {
          const time = fmtWallTime(a.time, locale)
          // A bare time at this home: it names the clock as the clean's own time does.
          const tag = zoneTag(addrById[id], jobByAddr[id]?.scheduled_start)
          const when = time && tag ? `${time} ${tag}` : time
          const what = a.hold
            ? (when ? ti(t('prep_blocked_from'), { time: when }) : t('prep_blocked_today'))
            : (when ? ti(t('prep_guest_arrives'), { time: when }) : t('prep_arrives_today'))
          return { text: `${nameByAddr[id]} — ${what}`, job: jobByAddr[id] }
        })
      if (arrivalLines.length) out.push({ key: 'arrivals', icon: '⏰', title: t('prep_turnaround_title'), lines: arrivalLines })

      // 🧴 Restock
      // Each item once per home, with its kind of low when the crew gave one
      // ("Opened the last one" / "Out", restock_level): Out wins over the last one.
      const low: Record<string, Map<string, string | null>> = {}
      ;(restockRes.data ?? []).forEach((r: any) => {
        const id = r.jobs?.address_id
        if (!id || !nameByAddr[id] || !r.item_name) return
        const items = (low[id] ||= new Map())
        const kind = r.restock_level === 'out' || r.restock_level === 'last_one' ? r.restock_level : null
        const had = items.get(r.item_name) ?? null
        items.set(r.item_name, had === 'out' || kind === 'out' ? 'out' : had ?? kind)
      })
      const rx = await mtx(Object.values(low).flatMap(m => [...m.keys()]))
      const kindTag = (kind: string | null) => (kind ? ` (${t(kind === 'out' ? 'restock_tag_out' : 'restock_tag_last_one')})` : '')
      const restockLines = Object.entries(low).map(([id, items]) => ({ text: `${nameByAddr[id]}: ${[...items].map(([n, kind]) => rx(n) + kindTag(kind)).join(', ')}`, job: jobByAddr[id] }))
      if (restockLines.length) out.push({ key: 'restock', icon: '🧴', title: t('prep_restock_title'), sub: t('prep_restock_sub'), lines: restockLines })

      // 🔑 Access — only judge properties we actually loaded, so an offline
      // miss never claims "no code on file".
      const accessLines = addrIds.filter(id => addrById[id] && !addrById[id].lockbox_code?.trim() && !addrById[id].arrival_instructions?.trim())
        .map(id => ({ text: nameByAddr[id], job: jobByAddr[id] }))
      if (accessLines.length) out.push({ key: 'access', icon: '🔑', title: t('prep_access_title'), sub: t('prep_access_sub'), lines: accessLines })

      if (!cancelled) setSections(out)
    })().catch(() => { if (!cancelled) setSections([]) })
    return () => { cancelled = true }
    // sig captures the set of cleans; lang re-renders the strings.
  }, [sig, lang, user.id, user.tenant_id, today])

  if (sections.length === 0) return null

  const toggle = (key: string) => {
    const next = { ...done, [key]: !done[key] }
    setDone(next)
    AsyncStorage.setItem(storeKey, JSON.stringify(next)).catch(() => {})
  }
  const allDone = sections.every(s => done[s.key])

  if (allDone && !expanded) {
    return (
      <TouchableOpacity style={[styles.card, styles.collapsed]} onPress={() => setExpanded(true)} activeOpacity={0.8}>
        <Text style={styles.collapsedText}>✓ {t('prep_all_set')}</Text>
        <Text style={styles.show}>{t('prep_show')}</Text>
      </TouchableOpacity>
    )
  }

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{t('prep_title')}</Text>
      {sections.map(s => {
        const isDone = !!done[s.key]
        return (
          <View key={s.key} style={[styles.section, isDone && styles.sectionDone]}>
            <TouchableOpacity style={styles.sectionHead} onPress={() => toggle(s.key)} activeOpacity={0.7}
              accessibilityRole="checkbox" accessibilityState={{ checked: isDone }}>
              <View style={[styles.box, isDone && styles.boxOn]}>{isDone && <Text style={styles.tick}>✓</Text>}</View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.sectionTitle, isDone && styles.strike]}>{s.icon}  {s.title}</Text>
                {!!s.sub && <Text style={styles.sub}>{s.sub}</Text>}
              </View>
            </TouchableOpacity>
            {!isDone && s.lines.map((l, i) => (
              <TouchableOpacity key={i} disabled={!l.job} onPress={() => l.job && onJobPress(l.job)} activeOpacity={0.6}>
                <Text style={[styles.line, l.job && styles.lineLink]}>{l.text}{l.job ? '  ›' : ''}</Text>
                {!!l.detail && <Text style={styles.detail}>{l.detail}</Text>}
              </TouchableOpacity>
            ))}
          </View>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#FFFBEB', borderRadius: 14, borderWidth: 1, borderColor: '#F3E3B3', padding: 14, margin: 16 },
  collapsed: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10 },
  collapsedText: { fontSize: 14, fontWeight: '600', color: '#15803D' },
  show: { fontSize: 13, color: GOLD_MUTED, fontWeight: '600' },
  title: { fontSize: 16, fontWeight: '700', color: SLATE, marginBottom: 8 },
  section: { borderTopWidth: 1, borderTopColor: BORDER, paddingVertical: 10 },
  sectionDone: { opacity: 0.55 },
  sectionHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: GOLD, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  boxOn: { backgroundColor: GOLD },
  tick: { color: '#fff', fontWeight: '800', fontSize: 13 },
  sectionTitle: { fontSize: 14, fontWeight: '600', color: TEXT },
  strike: { textDecorationLine: 'line-through' },
  sub: { fontSize: 12, color: TEXT_MUTED, marginTop: 2 },
  line: { fontSize: 13, color: TEXT, marginLeft: 32, marginTop: 6 },
  detail: { fontSize: 12, color: TEXT_MUTED, marginLeft: 44, marginTop: 1 },
  lineLink: { color: SLATE },
})
