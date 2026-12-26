// The ⚡ back-to-back pill on Home's and Schedule's cards: a guest checks in
// the same day, so this clean comes first (lib/cleanKind b2bTag). Solid colour
// so it reads at a glance: amber, orange under 4h, red under 2h, the same
// thresholds the office's board and the job screen use.
//
// A clean on the day its next guest arrives, with nobody due out, gets the
// blue 🔑 pill in its place: the check-in to be done by, and no window
// (lib/cleanKind arrivalDayCheckin). A clean is never both.
import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { arrivalDayCheckin, arrivalText, b2bTag, type B2BTone, type KindJob } from '../lib/cleanKind'
import { useLang } from '../contexts/LangContext'
import { localeFor } from '../lib/i18n'
import { clockOf, dayKey, fmtTimeAt } from '../lib/timezone'

export const B2B_COLORS: Record<B2BTone, string> = { rapid: '#DC2626', tight: '#EA580C', normal: '#D97706' }
export const ARRIVAL_COLOR = '#2563EB'

type PillJob = KindJob & { client_addresses?: { timezone?: string | null } | null }

/** "🔑 Guest arrives · 4:00 PM" on an arrival-day clean; nothing on any other job. */
export function ArrivalPill({ job, style }: { job: PillJob; style?: any }) {
  const { t, lang } = useLang()
  const at = arrivalDayCheckin(job, iso => dayKey(iso, clockOf(job.client_addresses)))
  if (!at) return null
  const text = arrivalText(t('guest_arrives'), fmtTimeAt(at, job.client_addresses, localeFor(lang)))
  return (
    <View style={[styles.pill, { backgroundColor: ARRIVAL_COLOR }, style]} accessibilityRole="text" accessibilityLabel={text.replace('🔑 ', '')}>
      <Text style={styles.text}>{text}</Text>
    </View>
  )
}

export function B2BPill({ job, label, style }: { job: PillJob; label: string; style?: any }) {
  const tag = b2bTag(job, label)
  if (!tag) return <ArrivalPill job={job} style={style} />
  return (
    <View style={[styles.pill, { backgroundColor: B2B_COLORS[tag.tone] }, style]} accessibilityRole="text" accessibilityLabel={tag.text.replace('⚡ ', '')}>
      <Text style={styles.text}>{tag.text}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  pill: { alignSelf: 'flex-start', borderRadius: 6, paddingVertical: 2, paddingHorizontal: 8 },
  text: { color: '#fff', fontSize: 11, fontWeight: '800' },
})
