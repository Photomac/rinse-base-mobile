import React, { useState, useEffect } from 'react'
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, TextInput, ActivityIndicator, Alert, KeyboardAvoidingView, Platform } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { supabase } from '../lib/supabase'
import { useLang } from '../contexts/LangContext'
import { SLATE_DARK, GOLD } from '../lib/theme'
import { currencySymbol } from '../lib/money'

const NAVY = SLATE_DARK
const TEAL = GOLD
const RED = '#EF4444'
const GREEN = '#10B981'

interface Props {
  job: any
  user: any
  onBack: () => void
}

// Cash reconciliation for a laundromat run — mirrors the paper/Operto flow:
// money handed out → loaded onto the machine card → spent → left over.
// "Spent" is derived from the card balances; a mismatch banner shows when the
// handed-out cash isn't fully accounted for (loaded + pouch ≠ given).
//
// A company that pays the laundromat in cash (tenants.laundry_cash_only,
// rinsebase-app 20261130210043_laundry_cash_only; True Shine 2026-11-30) gets
// two amounts instead: Cash in (cash_given) and Cash out (cash_in_pouch),
// spent = in − out. A run with cash already entered keeps the form it was
// filled in on (laundry_runs.cash_only); one with none follows the company.
// The save sends cash_only so the completion gate asks for the same form.
// Reading the switch fails to the card form, as before the switch.
export function LaundryRunScreen({ job, user, onBack }: Props) {
  const { t } = useLang()
  const tenantId = user?.tenant_id || job.tenant_id

  const [form, setForm] = useState({
    cash_given: '', starting_card_balance: '', cash_loaded: '',
    ending_card_balance: '', cash_in_pouch: '', note: '',
  })
  const [bagsHome, setBagsHome] = useState(0)
  const [bagsOnsite, setBagsOnsite] = useState(0)
  const [bagsOffice, setBagsOffice] = useState(0)
  const [bagsMat, setBagsMat] = useState(0)
  const [existingUserId, setExistingUserId] = useState<string | null>(null)
  // The row's own form once it has cash on it (null: no row, or no cash yet).
  const [rowCashOnly, setRowCashOnly] = useState<boolean | null>(null)
  const [companyCashOnly, setCompanyCashOnly] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    // The company's switch, read beside the run so the form doesn't flip after
    // it shows. Any failure reads as the card form.
    const company = Promise.resolve(
      supabase.from('tenants').select('laundry_cash_only').eq('id', tenantId).maybeSingle()
    ).then(({ data, error }) => !error && (data as any)?.laundry_cash_only === true, () => false)
    const run = Promise.resolve(
      supabase.from('laundry_runs').select('*').eq('job_id', job.id).maybeSingle()
    ).then(({ data }) => data, () => null)
    Promise.all([company, run]).then(([cashOnly, data]) => {
      setCompanyCashOnly(cashOnly)
      if (data) {
        const anyCash = [data.cash_given, data.starting_card_balance, data.cash_loaded, data.ending_card_balance, data.cash_in_pouch]
          .some((v: any) => v != null && String(v).trim() !== '')
        setRowCashOnly(anyCash ? data.cash_only === true : null)
        setForm({
          cash_given: data.cash_given != null ? String(data.cash_given) : '',
          starting_card_balance: data.starting_card_balance != null ? String(data.starting_card_balance) : '',
          cash_loaded: data.cash_loaded != null ? String(data.cash_loaded) : '',
          ending_card_balance: data.ending_card_balance != null ? String(data.ending_card_balance) : '',
          cash_in_pouch: data.cash_in_pouch != null ? String(data.cash_in_pouch) : '',
          note: data.note ?? '',
        })
        setBagsHome(data.bags_taken_home ?? 0)
        setBagsOnsite(data.bags_onsite ?? 0)
        setBagsOffice(data.bags_to_office ?? 0)
        setBagsMat(data.bags_to_laundromat ?? 0)
        setExistingUserId(data.user_id ?? null)
      }
      setLoading(false)
    })
  }, [])

  const num = (v: string) => { const n = parseFloat(v); return isNaN(n) ? null : n }
  const start = num(form.starting_card_balance), loaded = num(form.cash_loaded), end = num(form.ending_card_balance)
  const given = num(form.cash_given), pouch = num(form.cash_in_pouch)
  const cashOnly = rowCashOnly ?? companyCashOnly
  // Card: start + loaded − end. Cash only: cash in − cash out.
  const spent = cashOnly
    ? (given !== null && pouch !== null ? given - pouch : null)
    : (start !== null && loaded !== null && end !== null ? start + loaded - end : null)
  const mismatch = !cashOnly && given !== null && loaded !== null && pouch !== null && Math.abs(given - (loaded + pouch)) > 0.005
  const outOverIn = cashOnly && given !== null && pouch !== null && pouch - given > 0.005

  function setField(key: keyof typeof form, raw: string) {
    // money fields: digits + one decimal point only
    const clean = key === 'note' ? raw : raw.replace(/[^0-9.]/g, '')
    setForm(f => ({ ...f, [key]: clean }))
  }

  async function save() {
    setSaving(true)
    const { error } = await supabase.from('laundry_runs').upsert({
      tenant_id: tenantId,
      job_id: job.id,
      // The runner is set by whoever records the run first; a later save
      // leaves them as they are (see TakeHomeLaundryCard in JobDetailScreen).
      ...(existingUserId ? {} : { user_id: user.id }),
      // Which form this was filled in on: the completion gate asks for it.
      cash_only: cashOnly,
      cash_given: given,
      starting_card_balance: start,
      cash_loaded: loaded,
      ending_card_balance: end,
      cash_in_pouch: pouch,
      bags_taken_home: bagsHome,
      bags_onsite: bagsOnsite,
      bags_to_office: bagsOffice,
      bags_to_laundromat: bagsMat,
      note: form.note.trim() || null,
    }, { onConflict: 'job_id' })
    setSaving(false)
    if (error) { Alert.alert(t('error'), error.message); return }
    // Saved with cash on it: the run keeps this form from now on.
    if (given !== null || pouch !== null || start !== null || loaded !== null || end !== null) setRowCashOnly(cashOnly)
    setSaved(true)
    setTimeout(() => setSaved(false), 2200)
  }

  const moneyField = (labelKey: string, key: keyof typeof form) => (
    <View style={styles.fieldWrap} key={key}>
      <Text style={styles.fieldLabel}>{t(labelKey as any)}</Text>
      <View style={styles.moneyInputWrap}>
        <Text style={styles.moneyPrefix}>{currencySymbol()}</Text>
        <TextInput
          style={styles.moneyInput}
          value={form[key]}
          onChangeText={v => setField(key, v)}
          keyboardType="decimal-pad"
          placeholder="0.00"
          placeholderTextColor="#9CA3AF"
        />
      </View>
    </View>
  )

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={{ padding: 4 }}>
          <Text style={{ color: TEAL, fontSize: 14, fontWeight: '600' }}>← {t('back')}</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>🧺 {t('laundry_form')}</Text>
        <TouchableOpacity onPress={save} disabled={saving || loading} style={{ padding: 4, minWidth: 60, alignItems: 'flex-end' }}>
          {saving
            ? <ActivityIndicator color={TEAL} size="small" />
            : <Text style={{ color: saved ? GREEN : TEAL, fontSize: 14, fontWeight: '700' }}>{saved ? `✓ ${t('saved')}` : t('save')}</Text>}
        </TouchableOpacity>
      </View>

      {loading ? (
        <ActivityIndicator color={TEAL} style={{ marginTop: 40 }} />
      ) : (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          {/* Owner's note to the runner (e.g. which bags to take today) — read-only,
              distinct from the runner's own note field at the bottom. */}
          {!!String(job.internal_notes || '').trim() && (
            <View style={[styles.card, { backgroundColor: '#FEF9C3', borderColor: '#FCD34D', borderWidth: 1 }]}>
              <Text style={{ fontSize: 12, fontWeight: '800', color: '#854D0E', marginBottom: 4 }}>📝 {t('job_notes')}</Text>
              <Text style={{ fontSize: 14, color: '#713F12', lineHeight: 20 }}>{String(job.internal_notes).trim()}</Text>
            </View>
          )}
          <Text style={styles.sectionTitle}>💵 {t(cashOnly ? 'laundry_cash_in_out_section' : 'laundry_cash_section')}</Text>
          <View style={styles.card}>
            {cashOnly ? (
              <>
                {moneyField('laundry_cash_in', 'cash_given')}
                {moneyField('laundry_cash_out', 'cash_in_pouch')}
              </>
            ) : (
              <>
                {moneyField('laundry_cash_given', 'cash_given')}
                {moneyField('laundry_start_balance', 'starting_card_balance')}
                {moneyField('laundry_cash_loaded', 'cash_loaded')}
                {moneyField('laundry_end_balance', 'ending_card_balance')}
                {moneyField('laundry_cash_pouch', 'cash_in_pouch')}
              </>
            )}

            <View style={[styles.fieldWrap, { borderTopWidth: 1, borderTopColor: '#F3F4F6', paddingTop: 12 }]}>
              <Text style={styles.fieldLabel}>{t('laundry_spent')}</Text>
              <Text style={styles.spentValue}>{spent !== null ? `${currencySymbol()}${spent.toFixed(2)}` : '—'}</Text>
            </View>

            {mismatch && (
              <View style={styles.mismatchBanner}>
                <Text style={styles.mismatchText}>
                  ⚠ {t('laundry_mismatch')} ({currencySymbol()}{Math.abs(given! - (loaded! + pouch!)).toFixed(2)})
                </Text>
              </View>
            )}
            {outOverIn && (
              <View style={styles.mismatchBanner}>
                <Text style={styles.mismatchText}>⚠ {t('laundry_cash_out_over')}</Text>
              </View>
            )}
          </View>

          {/* Bag counts live on each clean (TakeHomeLaundryCard) — that's what
              drives the bag bonus. Logging them again on the laundromat run
              double-counted, so the section is gone (2026-07-20, Elle). Save
              still round-trips whatever values the row already has. */}

          <Text style={styles.sectionTitle}>📝 {t('notes_optional')}</Text>
          <View style={styles.card}>
            <TextInput
              style={styles.notesInput}
              value={form.note}
              onChangeText={v => setField('note', v)}
              placeholder={t('laundry_note_placeholder')}
              placeholderTextColor="#9CA3AF"
              multiline
              numberOfLines={3}
            />
          </View>

          <TouchableOpacity style={[styles.saveBtn, saved && { backgroundColor: GREEN }]} onPress={save} disabled={saving}>
            {saving
              ? <ActivityIndicator color="#fff" size="small" />
              : <Text style={styles.saveBtnText}>{saved ? `✓ ${t('saved')}` : t('laundry_save_run')}</Text>}
          </TouchableOpacity>
        </ScrollView>
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8F9FA' },
  header: { backgroundColor: NAVY, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16 },
  headerTitle: { color: '#fff', fontSize: 16, fontWeight: '700', flex: 1, textAlign: 'center', marginHorizontal: 8 },
  scroll: { padding: 16, paddingBottom: 40 },
  sectionTitle: { fontSize: 13, fontWeight: '800', color: '#6B7280', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8, marginTop: 4 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: '#F3F4F6' },
  fieldWrap: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  fieldLabel: { fontSize: 14, color: '#374151', fontWeight: '600', flex: 1, paddingRight: 10 },
  moneyInputWrap: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 10, paddingHorizontal: 10, backgroundColor: '#F9FAFB', minWidth: 110 },
  moneyPrefix: { fontSize: 15, color: '#6B7280', fontWeight: '700', marginRight: 2 },
  moneyInput: { fontSize: 16, fontWeight: '700', color: '#111827', paddingVertical: 8, flex: 1 },
  spentValue: { fontSize: 20, fontWeight: '900', color: NAVY },
  mismatchBanner: { backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: RED, borderRadius: 10, padding: 10, marginTop: 4 },
  mismatchText: { color: '#991B1B', fontSize: 12, fontWeight: '700' },
  stepperRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  stepBtn: { width: 38, height: 38, borderRadius: 10, backgroundColor: NAVY, alignItems: 'center', justifyContent: 'center' },
  stepBtnText: { color: '#fff', fontSize: 20, fontWeight: '800', lineHeight: 22 },
  stepValue: { fontSize: 20, fontWeight: '900', color: '#111827', minWidth: 30, textAlign: 'center' },
  notesInput: { borderWidth: 1, borderColor: '#E5E7EB', borderRadius: 10, padding: 10, fontSize: 14, color: '#111827', backgroundColor: '#F9FAFB', minHeight: 70, textAlignVertical: 'top' },
  saveBtn: { backgroundColor: TEAL, borderRadius: 14, padding: 16, alignItems: 'center', marginTop: 4 },
  saveBtnText: { color: '#fff', fontSize: 16, fontWeight: '800' },
})
