import React, { useState, useEffect, useRef } from 'react'
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, TextInput, ActivityIndicator, Alert } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { writeThrough, uuid4 } from '../lib/outbox'
import { planInventorySave, type InventoryLine, type SavedLogRow, type RestockLevel } from '../lib/inventoryLogSave'
// The screen's reads (the shared builders the offline day pack saves), and
// how soon the saved copy shows on a weak signal.
import { suppliesCard, rebaseLines, type SuppliesView } from '../lib/suppliesCard'
import { inventorySaveWrites } from '../lib/inventoryLogOutbox'
import { useLang } from '../contexts/LangContext'
import { tv } from '../lib/vocab'
import { ti, localeFor, type TranslationKey } from '../lib/i18n'
import { fmtDate } from '../lib/timezone'
// What's already flagged low at the home, and who sees counts.
import { countsAllowed, type ItemFlag } from '../lib/restockView'
import { setPartsLookup, type LinenTypeRow } from '../lib/linenSets'
import { SLATE_DARK, GOLD } from '../lib/theme'

const NAVY = SLATE_DARK
const AMBER = '#F59E0B'
const GREEN = '#10B981'

// The two choices (tenants.restock_two_choice), in the order they show.
const RESTOCK_KINDS: RestockLevel[] = ['last_one', 'out']
const RESTOCK_KIND_LABEL: Record<RestockLevel, TranslationKey> = { last_one: 'restock_last_one', out: 'restock_out' }

interface Props {
  job: any
  user: any
  onBack: () => void
  /** Opened from a room's Restock task — that room's section renders first. */
  focusRoomId?: string
}

interface Item {
  id: string
  item_name: string
  category: string | null
  par_level: number | null
  unit: string | null
  room_id: string | null
  /** The line's linen type, when the office linked one (lib/linenSets). */
  linen_item_type_id?: string | null
}

import { roomLabel } from '../lib/rooms'

// qty_remaining is the cycle-count value entered at end of clean. NULL means
// crew didn't count this item — they may have only logged usage / a manual
// low flag. The DB trigger auto-flags needs_restock when qty_remaining drops
// below par, so crew don't need to mark it themselves on counted items.
// incident_id: a linen incident filed from "Report an issue" links its ledger
// row to the report. The line carries it, so a save never unlinks it.
type LogState = Record<string, InventoryLine>

export function JobInventoryScreen({ job, user, onBack, focusRoomId }: Props) {
  const { t, lang } = useLang()
  const addrId = (job.client_addresses as any)?.id || job.address_id
  // Prefer the logged-in crew's tenant_id — the dashboard query doesn't
  // select job.tenant_id, so reading from `user` is more reliable. A crew
  // can only see jobs in their own tenant anyway, so the values are
  // equivalent when both exist.
  const tenantId = user?.tenant_id || job.tenant_id

  const [items, setItems] = useState<Item[]>([])
  const [rooms, setRooms] = useState<any[]>([])
  const [log, setLog] = useState<LogState>({})
  // What the database holds for each line, row id included, as last read or
  // saved (queued counts): the save writes only what differs from this. Ids
  // minted for lines with no row yet are kept until a save lands or queues.
  const savedRef = useRef<Record<string, SavedLogRow>>({})
  const mintedRef = useRef<Record<string, string>>({})
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  // Showing the phone's saved copy (no signal), not live data.
  const [offline, setOffline] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  // inventory_id → delta against par for this turnover (turnover_linen_extras).
  const [extras, setExtras] = useState<Record<string, number>>({})
  // The company's linen types: what a set holds shows under it (Todd, 2026-12-07).
  const [linenTypes, setLinenTypes] = useState<LinenTypeRow[]>([])
  // Lines the crew changed since the list loaded: a live answer that comes in
  // after the saved copy keeps them (lib/suppliesCard rebaseLines).
  const editedRef = useRef<Set<string>>(new Set())
  // inventory_id → flagged low here on an earlier visit and not restocked yet.
  const [open, setOpen] = useState<Record<string, ItemFlag>>({})
  // The company lets the crew add counts (tenants.crew_supply_counts); the
  // office always sees them. Off: Mark low only (CKS, 2026-10-22).
  const [crewCounts, setCrewCounts] = useState(true)
  const countsOk = countsAllowed(user?.role, crewCounts)
  // The company's two-choice switch (tenants.restock_two_choice, lib/restockView):
  // "Opened the last one" / "Out" in place of Mark low. Off: as before.
  const [twoChoice, setTwoChoice] = useState(false)
  const [card] = useState(() => suppliesCard({ show, setLoading }))

  useEffect(() => { card.load(job, addrId, tenantId).catch(() => {}) }, [])

  // `late`: the live answer, after the saved copy showed. Everything but the
  // lines is replaced; the lines the crew changed since are kept, the rest
  // and the baseline the save diffs against are the live ones.
  function show(v: SuppliesView, late: boolean) {
    setOffline(v.offline)
    setItems(v.items as Item[])
    setRooms(v.rooms)
    setExtras(v.extras)
    setLinenTypes(v.linenTypes as LinenTypeRow[])
    setOpen(v.open)
    setCrewCounts(v.crewCounts)
    setTwoChoice(v.twoChoice === true)
    savedRef.current = v.saved
    if (late) {
      setLog(prev => rebaseLines(v.lines, prev, editedRef.current))
      return
    }
    mintedRef.current = {}
    editedRef.current = new Set()
    setLog(v.lines)
  }

  function ensureRow(id: string) {
    if (log[id]) return log[id]
    return { qty_used: 0, qty_remaining: '', needs_restock: false, notes: '' }
  }

  function setQty(id: string, delta: number) {
    const row = ensureRow(id)
    const nextQty = Math.max(0, row.qty_used + delta)
    editedRef.current.add(id)
    setLog(prev => ({ ...prev, [id]: { ...row, qty_used: nextQty } }))
  }

  function setRemaining(id: string, raw: string) {
    // Numeric only, allow empty (= unrecorded). The DB trigger handles
    // auto-flagging restock when this value drops below par_level.
    const cleaned = raw.replace(/[^0-9]/g, '')
    editedRef.current.add(id)
    setLog(prev => ({ ...prev, [id]: { ...ensureRow(id), qty_remaining: cleaned } }))
  }

  // Mark low sets no kind of low: only the two choices below do.
  function toggleLow(id: string) {
    const row = ensureRow(id)
    editedRef.current.add(id)
    setLog(prev => ({ ...prev, [id]: { ...row, needs_restock: !row.needs_restock, restock_level: null } }))
  }

  // The two choices (switch on). Both are a flag; the line keeps which one.
  // Tapping the lit one clears the flag; tapping the other switches the kind.
  function setRestockKind(id: string, kind: RestockLevel) {
    const row = ensureRow(id)
    const lit = row.needs_restock && row.restock_level === kind
    editedRef.current.add(id)
    setLog(prev => ({ ...prev, [id]: { ...row, needs_restock: !lit, restock_level: lit ? null : kind } }))
  }

  function setNotes(id: string, notes: string) {
    const row = ensureRow(id)
    editedRef.current.add(id)
    setLog(prev => ({ ...prev, [id]: { ...row, notes } }))
  }

  // Counting every item at every house is what killed supply logging: across
  // the platform only ~10% of cleans carried any supply row at all, and the
  // ones that did were mostly "flag everything" taps. So a consumable now
  // asks one question on arrival — is it low? — and the counts sit behind
  // "+ Add counts" for the crews that do restock from the van. A row that
  // already HAS counts opens expanded, so nothing a crew typed goes hidden.
  // With the crew's counts switched off they don't show at all, whatever the
  // row holds: the save writes only lines that changed, so its numbers stay.
  function countsShown(id: string, row: { qty_used: number; qty_remaining: string }) {
    if (!countsOk) return false
    const has = row.qty_remaining !== '' || row.qty_used > 0
    return expanded[id] ?? has
  }

  async function save() {
    setSaving(true)
    // From here the list's own answer may predate what this save writes.
    card.saving()
    // Save the list without replacing it, as the web Inventory tab does (the
    // plan and why are in lib/inventoryLogSave). Rows keep their ids: changed
    // lines are updated in place, new ones inserted under ids minted here,
    // emptied ones deleted, untouched ones not written. So a resave no longer
    // drops what the office stamped on a row (restocked, client notified), and
    // an untouched flag no longer re-mails the restock alert.
    //
    // Every write goes through the outbox, so with no signal the save queues
    // and replays in order. Each is an upsert or delete by id, so a replay
    // can't double a row; they share a group, so if one is parked after
    // repeated rejections the rest are parked with it instead of landing alone.
    const plan = planInventorySave({
      tenantId, jobId: job.id, lines: log, saved: savedRef.current, catalog: items,
      minted: mintedRef.current, newId: uuid4, normalizeNotes: n => n.trim() || null,
    })
    mintedRef.current = { ...mintedRef.current, ...plan.minted }
    let queued = false
    for (const w of inventorySaveWrites(plan, job.id, uuid4())) {
      const r = await writeThrough(w)
      if (r.error) { setSaving(false); Alert.alert(t('could_not_save'), r.error.message); return }
      queued = queued || r.queued
    }
    savedRef.current = plan.saved
    mintedRef.current = {}
    setSaving(false); setSaved(true)
    if (queued) Alert.alert('📡', t('queued_offline'))
    setTimeout(() => setSaved(false), 2200)
  }

  // Room-scoped items group under their room (like the checklist accordion);
  // an item pointing at an archived/missing room falls back to whole-property.
  // Linens keep their own packed section regardless of room assignment.
  const roomIdSet = new Set(rooms.map((r: any) => r.id))
  const roomOf = (i: Item) => (i.room_id && roomIdSet.has(i.room_id) ? i.room_id : null)
  const roomSectionsRaw = rooms
    .map((rm: any) => ({ key: rm.id as string, title: tv(lang, roomLabel(rm)), isLinen: false, items: items.filter(i => i.category !== 'Linens' && roomOf(i) === rm.id) }))
    .filter(s => s.items.length > 0)
  // Opened from a room's Restock task → that room's section renders first.
  const roomSections = focusRoomId
    ? [...roomSectionsRaw.filter(s => s.key === focusRoomId), ...roomSectionsRaw.filter(s => s.key !== focusRoomId)]
    : roomSectionsRaw
  const catItems = items.filter(i => i.category === 'Linens' || roomOf(i) === null)
  const grouped = catItems.reduce<Record<string, Item[]>>((acc, it) => {
    const key = it.category || 'Other'
    if (!acc[key]) acc[key] = []
    acc[key].push(it)
    return acc
  }, {})
  const catSections = Object.entries(grouped).map(([cat, rows]) => ({
    key: `cat:${cat}`,
    title: roomSections.length > 0 && cat !== 'Linens' ? `${t('whole_property')} · ${tv(lang, cat)}` : tv(lang, cat),
    isLinen: cat === 'Linens',
    items: rows,
  }))
  const sections = [...roomSections, ...catSections]
  // A linen line → what its sets hold, in the crew's language where the vocab has it.
  const setParts = setPartsLookup(linenTypes, (n: string) => tv(lang, n))

  // What this turnover packs to: the property's standing par plus whatever the
  // office added for this booking on the Linen Pull Sheet. Floored at 0 so a
  // negative delta larger than the par can't ask for negative towels.
  function linenTarget(item: Item): number {
    return Math.max(0, (item.par_level ?? 0) + (extras[item.id] || 0))
  }
  // Mirror the DB trigger logic so the banner is accurate before save:
  // count anything manually flagged OR cycle-counted below par.
  function isBelowPar(item: Item, row: { qty_remaining: string }): boolean {
    if (row.qty_remaining === '' || item.par_level == null) return false
    return Number(row.qty_remaining) < item.par_level
  }
  // Consumables flagged low on an earlier visit and not restocked yet, in
  // catalog order (linen losses are filed as incidents, not here).
  const openItems = items.filter(i => i.category !== 'Linens' && open[i.id])
  const lowCount = items.reduce((n, item) => {
    const row = log[item.id]
    if (!row) return n
    return n + (row.needs_restock || isBelowPar(item, row) ? 1 : 0)
  }, 0)

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#F8FAFC' }}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack}><Text style={styles.back}>‹ {t('back')}</Text></TouchableOpacity>
        {/* Title + one line on what this is: this clean's restock report,
            not the house's standing list or the company's own closet. */}
        <View style={styles.titleWrap}>
          <Text style={styles.title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>{t('supplies')}</Text>
          <Text style={styles.subtitle} numberOfLines={2}>{t('supplies_sub')}</Text>
        </View>
        <TouchableOpacity onPress={save} disabled={saving} style={[styles.saveBtn, saving && { opacity: 0.5 }]}>
          <Text style={styles.saveBtnText}>{saving ? t('saving') : saved ? t('saved') : t('save')}</Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.center}><ActivityIndicator color={GOLD} /><Text style={styles.empty}>{t('loading_supplies')}</Text></View>
      ) : items.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.emptyBig}>{t('no_supplies_yet')}</Text>
          <Text style={styles.empty}>{t('ask_owner_setup')}</Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          {offline && (
            <View style={styles.lowBanner}>
              <Text style={styles.lowBannerText}>📡 {t('offline_cached')}</Text>
            </View>
          )}
          {/* No mention of Add counts where the crew don't have it */}
          <Text style={styles.helper}>
            {twoChoice
              ? t(countsOk ? 'supplies_helper_two_choice' : 'supplies_helper_two_choice_low_only')
              : t(countsOk ? 'supplies_helper' : 'supplies_helper_low_only')}
          </Text>
          {/* The home's restocking info: what's already low here (CKS: "what
              the home needs ... while they're standing in the home"). */}
          {openItems.length > 0 && (
            <View style={styles.openCard}>
              <Text style={styles.openTitle}>🛒 {t('restock_open_title')}</Text>
              {openItems.map(i => (
                <Text key={`open-${i.id}`} style={styles.openLine}>
                  <Text style={{ fontWeight: '700' }}>{tv(lang, i.item_name)}</Text>
                  {' · '}{ti(t('restock_open_since'), { date: fmtDate(open[i.id].since, localeFor(lang)) })}
                </Text>
              ))}
              <Text style={styles.openHint}>{t('restock_open_hint')}</Text>
            </View>
          )}
          {lowCount > 0 && (
            <View style={styles.lowBanner}>
              <Text style={styles.lowBannerText}>{ti(t('flagged_low'), { n: String(lowCount) })}</Text>
            </View>
          )}

          {sections.map(sec => {
            // Linens are tracked as PACKED (par + packed count) rather than the
            // supplies count-left/used/low — mirrors the web job panel.
            const isLinen = sec.isLinen
            const rows = sec.items
            // The tally has to count against what this turnover actually needs,
            // not the standing par, or a row carrying an extra reads as done
            // while short.
            const linenPar = isLinen ? rows.filter(r => linenTarget(r) > 0) : []
            const linenPacked = linenPar.filter(r => (log[r.id]?.qty_used || 0) >= linenTarget(r)).length
            return (
            <View key={sec.key} style={styles.categoryCard}>
              <Text style={styles.categoryHeader}>
                {isLinen ? `🧺 ${t('linens')}` : sec.title}
                {isLinen && linenPar.length > 0 ? `   ${ti(t('packed_tally'), { n: String(linenPacked), m: String(linenPar.length) })}` : ''}
              </Text>
              {rows.map(item => {
                const row = log[item.id] || { qty_used: 0, qty_remaining: '', needs_restock: false, notes: '' }
                if (isLinen) {
                  const par = item.par_level ?? 0
                  const extra = extras[item.id] || 0
                  const target = linenTarget(item)
                  const done = target > 0 && row.qty_used >= target
                  // What the sets hold, counted out for this clean: "2 × King fitted sheet · …".
                  const pieces = target > 0 ? setParts(item, target) : ''
                  return (
                    <View key={item.id} style={styles.itemRow}>
                      <View style={styles.itemHead}>
                        <Text style={styles.itemName}>{tv(lang, item.item_name)}</Text>
                        {/* Show the par AND the adjusted target when they differ,
                            so the number to pack is unambiguous on a small screen
                            and the crew can see the office changed it. */}
                        {extra !== 0 ? (
                          <Text style={styles.itemMeta}>
                            {t('par')}: {par}
                            <Text style={{ color: '#B45309', fontWeight: '700' }}>
                              {'  '}{extra > 0 ? `+${extra}` : extra} = {target}
                            </Text>
                          </Text>
                        ) : (
                          <Text style={styles.itemMeta}>{t('par')}: {par}</Text>
                        )}
                        {!!pieces && <Text style={styles.itemPieces}>{pieces}</Text>}
                      </View>
                      <View style={styles.itemControls}>
                        <View style={styles.qtyGroup}>
                          <Text style={styles.countLabel}>{t('packed')}</Text>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <TouchableOpacity style={styles.qtyBtn} onPress={() => setQty(item.id, -1)}><Text style={styles.qtyBtnText}>−</Text></TouchableOpacity>
                            <Text style={styles.qtyNum}>{row.qty_used}</Text>
                            <TouchableOpacity style={styles.qtyBtn} onPress={() => setQty(item.id, +1)}><Text style={styles.qtyBtnText}>+</Text></TouchableOpacity>
                          </View>
                        </View>
                        <TouchableOpacity
                          onPress={() => setQty(item.id, done ? -row.qty_used : target - row.qty_used)}
                          disabled={target === 0}
                          style={[styles.lowToggle, done && styles.lowToggleOn, target === 0 && { opacity: 0.4 }]}
                        >
                          <Text style={[styles.lowToggleText, done && { color: '#fff' }]}>{done ? '✓' : t('pack')}</Text>
                        </TouchableOpacity>
                      </View>
                      {/* Missing/damaged linen is filed from "Report an issue" (Linen type)
                          on the job screen, which flags this row and writes the note.
                          Read-only here — the old ⚠ toggle was never used by any crew. */}
                      {row.needs_restock && (
                        <Text style={{ fontSize: 12, color: '#854D0E', marginTop: 6 }}>
                          <Text style={{ fontWeight: '700' }}>⚠ {t('linen_reported')}</Text>{row.notes ? `: ${row.notes}` : ''}
                        </Text>
                      )}
                    </View>
                  )
                }
                const belowPar = isBelowPar(item, row)
                const showCounts = countsShown(item.id, row)
                return (
                  <View key={item.id} style={styles.itemRow}>
                    <View style={styles.itemHead}>
                      <Text style={styles.itemName}>{tv(lang, item.item_name)}</Text>
                      {item.par_level != null && (
                        <Text style={styles.itemMeta}>{t('par')}: {item.par_level}{item.unit ? ' ' + tv(lang, item.unit) : ''}</Text>
                      )}
                    </View>
                    {open[item.id] && (
                      <Text style={styles.openItem}>
                        ⚠ {ti(t('restock_open_since'), { date: fmtDate(open[item.id].since, localeFor(lang)) })}
                        {open[item.id].visits > 1 ? ` · ${ti(t('restock_open_visits'), { n: String(open[item.id].visits) })}` : ''}
                        {open[item.id].note ? ` · ${open[item.id].note}` : ''}
                      </Text>
                    )}
                    <View style={[styles.itemControls, twoChoice && styles.itemControlsWrap]}>
                      {showCounts && (<>
                      {/* Cycle count — primary action */}
                      <View style={styles.countGroup}>
                        <Text style={styles.countLabel}>{t('count_left')}</Text>
                        <TextInput
                          style={[styles.countInput, belowPar && styles.countInputLow]}
                          keyboardType="number-pad"
                          value={row.qty_remaining}
                          placeholder="—"
                          placeholderTextColor="#CBD5E1"
                          onChangeText={v => setRemaining(item.id, v)}
                          maxLength={4}
                        />
                      </View>
                      {/* Qty used — secondary, kept for crews who restock from the van */}
                      <View style={styles.qtyGroup}>
                        <Text style={styles.countLabel}>{t('used_short')}</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <TouchableOpacity style={styles.qtyBtn} onPress={() => setQty(item.id, -1)}><Text style={styles.qtyBtnText}>−</Text></TouchableOpacity>
                          <Text style={styles.qtyNum}>{row.qty_used}</Text>
                          <TouchableOpacity style={styles.qtyBtn} onPress={() => setQty(item.id, +1)}><Text style={styles.qtyBtnText}>+</Text></TouchableOpacity>
                        </View>
                      </View>
                      </>)}
                      {!showCounts && countsOk && (
                        <TouchableOpacity onPress={() => setExpanded(prev => ({ ...prev, [item.id]: true }))} style={styles.addCountsBtn}>
                          <Text style={styles.addCounts}>+ {t('add_counts')}</Text>
                        </TouchableOpacity>
                      )}
                      {twoChoice ? (
                        // Two choices in place of Mark low (CKS: warn when the
                        // last pack is opened, not when it's gone).
                        <View style={styles.kindGroup}>
                          {RESTOCK_KINDS.map(kind => {
                            const lit = row.needs_restock && row.restock_level === kind
                            return (
                              <TouchableOpacity
                                key={kind}
                                onPress={() => setRestockKind(item.id, kind)}
                                style={[styles.lowToggle, styles.kindBtn, lit && styles.lowToggleOn]}
                                accessibilityRole="button"
                                accessibilityState={{ selected: lit }}
                              >
                                <Text style={[styles.lowToggleText, lit && { color: '#fff' }]}>{t(RESTOCK_KIND_LABEL[kind])}</Text>
                              </TouchableOpacity>
                            )
                          })}
                        </View>
                      ) : (
                      /* Manual low toggle — for items the crew didn't count but knows are low */
                      <TouchableOpacity
                        onPress={() => toggleLow(item.id)}
                        style={[styles.lowToggle, (row.needs_restock || belowPar) && styles.lowToggleOn]}
                        disabled={belowPar /* DB trigger will set this anyway */}
                      >
                        <Text style={[styles.lowToggleText, (row.needs_restock || belowPar) && { color: '#fff' }]}>
                          {belowPar ? t('low') : row.needs_restock ? t('low') : t('mark_low')}
                        </Text>
                      </TouchableOpacity>
                      )}
                    </View>
                    {belowPar && (
                      <Text style={styles.belowParHint}>{t('below_par')}</Text>
                    )}
                  </View>
                )
              })}
              {isLinen && (
                <Text style={[styles.helper, { marginTop: 6 }]}>{t('linen_report_hint')}</Text>
              )}
            </View>
            )
          })}

          <View style={{ marginTop: 8, paddingHorizontal: 4 }}>
            <Text style={styles.helper}>{t('note_helper')}</Text>
            {/* Linen notes come from the incident report, not from here. */}
            {items.filter(i => i.category !== 'Linens' && log[i.id]?.needs_restock).map(item => {
              const kind = twoChoice ? log[item.id]?.restock_level : null
              return (
              <View key={`note-${item.id}`} style={styles.noteCard}>
                <Text style={styles.noteLabel}>
                  {tv(lang, item.item_name)}
                  {kind ? <Text style={styles.noteKind}>{` · ${t(RESTOCK_KIND_LABEL[kind])}`}</Text> : null}
                </Text>
                <TextInput
                  style={styles.noteInput}
                  placeholder={t('add_note_placeholder')}
                  placeholderTextColor="#94A3B8"
                  value={log[item.id]?.notes || ''}
                  onChangeText={v => setNotes(item.id, v)}
                  multiline
                />
              </View>
              )
            })}
          </View>
        </ScrollView>
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 12, backgroundColor: '#fff',
    borderBottomWidth: 1, borderBottomColor: '#E2E8F0',
  },
  back: { color: GOLD, fontSize: 15, fontWeight: '600' },
  titleWrap: { flex: 1, alignItems: 'center', marginHorizontal: 10 },
  title: { fontSize: 17, fontWeight: '800', color: NAVY },
  subtitle: { fontSize: 11, color: '#64748B', marginTop: 2, textAlign: 'center' },
  saveBtn: { backgroundColor: GOLD, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  saveBtnText: { color: '#fff', fontWeight: '800', fontSize: 13 },

  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  empty: { color: '#64748B', fontSize: 13, marginTop: 6, textAlign: 'center' },
  emptyBig: { color: NAVY, fontSize: 15, fontWeight: '700', textAlign: 'center' },

  helper: { color: '#64748B', fontSize: 12, marginBottom: 12, lineHeight: 17 },

  lowBanner: {
    backgroundColor: '#FEF3C7', borderColor: '#FCD34D', borderWidth: 1,
    borderRadius: 10, padding: 10, marginBottom: 12,
  },
  lowBannerText: { color: '#92400E', fontSize: 13, fontWeight: '700' },
  // Already flagged low at the home (lib/restockView)
  openCard: { backgroundColor: '#FFFBEB', borderColor: '#FCD34D', borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 12 },
  openTitle: { color: '#92400E', fontSize: 13, fontWeight: '800', marginBottom: 6 },
  openLine: { color: '#78350F', fontSize: 13, lineHeight: 19 },
  openHint: { color: '#92400E', fontSize: 11, marginTop: 6, lineHeight: 15 },
  openItem: { fontSize: 11, color: '#92400E', fontWeight: '600', marginTop: 2, marginBottom: 4 },

  categoryCard: {
    backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: '#E2E8F0',
    marginBottom: 12, overflow: 'hidden',
  },
  categoryHeader: {
    fontSize: 11, fontWeight: '800', color: GOLD, textTransform: 'uppercase',
    letterSpacing: 0.5, padding: 12, backgroundColor: '#F8FAFC',
    borderBottomWidth: 1, borderBottomColor: '#F1F5F9',
  },
  itemRow: {
    paddingHorizontal: 12, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: '#F1F5F9',
  },
  itemHead: { marginBottom: 8 },
  itemName: { fontSize: 14, fontWeight: '600', color: NAVY },
  itemMeta: { fontSize: 11, color: '#94A3B8', marginTop: 2 },
  itemPieces: { fontSize: 12, color: '#475569', marginTop: 3 },
  itemControls: { flexDirection: 'row', alignItems: 'flex-end', gap: 12 },
  // Two choices beside counts can be wider than a small phone: they wrap to their own line.
  itemControlsWrap: { flexWrap: 'wrap' },
  countGroup: { alignItems: 'flex-start' },
  countLabel: { fontSize: 10, fontWeight: '700', color: '#64748B', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 },
  countInput: {
    width: 56, height: 36, borderRadius: 7, borderWidth: 1, borderColor: '#CBD5E1',
    paddingHorizontal: 8, fontSize: 15, fontWeight: '700', color: NAVY,
    textAlign: 'center', backgroundColor: '#fff',
  },
  countInputLow: { borderColor: AMBER, backgroundColor: '#FFFBEB' },
  qtyGroup: { alignItems: 'flex-start' },
  qtyBtn: {
    width: 28, height: 28, borderRadius: 6, borderWidth: 1, borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC', justifyContent: 'center', alignItems: 'center',
  },
  qtyBtnText: { fontSize: 18, color: NAVY, lineHeight: 20 },
  qtyNum: { minWidth: 18, textAlign: 'center', fontSize: 14, fontWeight: '700', color: NAVY },
  lowToggle: {
    marginLeft: 'auto', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6,
    borderWidth: 1, borderColor: '#FCD34D', backgroundColor: '#FFFBEB',
    alignSelf: 'flex-end',
  },
  lowToggleOn: { backgroundColor: AMBER, borderColor: AMBER },
  lowToggleText: { color: '#92400E', fontWeight: '700', fontSize: 11 },
  kindGroup: { flexDirection: 'row', gap: 6, marginLeft: 'auto', alignSelf: 'flex-end' },
  kindBtn: { marginLeft: 0 },
  belowParHint: { fontSize: 10, color: '#92400E', fontWeight: '700', marginTop: 6, fontStyle: 'italic' },
  addCountsBtn: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: '#CBD5E1' },
  addCounts: { fontSize: 12, color: '#64748B', fontWeight: '600' },

  noteCard: {
    backgroundColor: '#fff', borderRadius: 10, borderWidth: 1, borderColor: '#E2E8F0',
    padding: 10, marginBottom: 8,
  },
  noteLabel: { fontSize: 12, fontWeight: '700', color: NAVY, marginBottom: 6 },
  noteKind: { color: '#B45309' },
  noteInput: {
    borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 8, padding: 8,
    fontSize: 13, color: NAVY, minHeight: 38,
  },
})
