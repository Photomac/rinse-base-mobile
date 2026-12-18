// The ⚡ back-to-back pill on Home's and Schedule's cards: a guest checks in
// the same day, so this clean comes first (lib/cleanKind b2bTag). Solid colour
// so it reads at a glance: amber, orange under 4h, red under 2h, the same
// thresholds the office's board and the job screen use.
import React from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { b2bTag, type B2BTone, type KindJob } from '../lib/cleanKind'

export const B2B_COLORS: Record<B2BTone, string> = { rapid: '#DC2626', tight: '#EA580C', normal: '#D97706' }

export function B2BPill({ job, label, style }: { job: KindJob; label: string; style?: any }) {
  const tag = b2bTag(job, label)
  if (!tag) return null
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
