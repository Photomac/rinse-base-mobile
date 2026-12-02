// The full-screen block for "Location required to clock in" (lib/needsLocation).
// Mounted once in App.tsx, over every screen. It shows only after Clock in,
// Resume or Start my day was stopped: the rest of the app is never locked
// (neither store allows making location a condition of using an app).
//
// It says why, then offers the one thing that can fix it: the phone's own
// prompt when it can still ask, Android's "turn on location" window, or the
// Settings app. Coming back to the front checks again; on, it closes and the
// stopped tap carries on.
import React, { useEffect } from 'react'
import { AppState, Linking, Modal, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLang } from '../contexts/LangContext'
import { closeLocationBlock, recheckLocationBlock, useLocationBlock } from '../lib/needsLocation'
import { blockPlan } from '../lib/locationSettingRules'
import { askForegroundLocation, openAppSettings, turnOnLocationServices } from '../lib/permissions'
import type { TranslationKey } from '../lib/i18n'
import { BORDER, GOLD, SLATE, TEXT, TEXT_MUTED } from '../lib/theme'

export default function LocationRequiredScreen() {
  const block = useLocationBlock()
  const { t } = useLang()
  const shown = !!block

  // Back from Settings (or the phone's prompt): look again.
  useEffect(() => {
    if (!shown) return
    const sub = AppState.addEventListener('change', st => { if (st === 'active') void recheckLocationBlock() })
    return () => sub.remove()
  }, [shown])

  if (!block) return null
  const plan = blockPlan(block, Platform.OS)

  async function onPrimary() {
    if (plan.primary === 'ask') await askForegroundLocation()
    else if (plan.primary === 'turn_on') await turnOnLocationServices()
    else { await openAppSettings().catch(() => {}); return } // checked when the app comes back
    await recheckLocationBlock()
  }

  const primaryLabel: TranslationKey = plan.primary === 'ask' ? 'needs_location_allow' : plan.primary === 'turn_on' ? 'needs_location_turn_on' : 'open_settings'

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={closeLocationBlock}>
      <SafeAreaView style={s.screen}>
        <ScrollView contentContainerStyle={s.body}>
          <Text style={s.pin}>📍</Text>
          <Text style={s.title}>{t('needs_location_title')}</Text>
          <Text style={s.why}>{t('needs_location_why')}</Text>
          <View style={s.card}>
            <Text style={s.steps}>{t(plan.steps)}</Text>
          </View>
          {block.stillOff && <Text style={s.stillOff}>{t('needs_location_still_off')}</Text>}
          <TouchableOpacity style={s.primary} onPress={() => { void onPrimary() }} accessibilityRole="button">
            <Text style={s.primaryText}>{t(primaryLabel)}</Text>
          </TouchableOpacity>
          {plan.primary !== 'settings' && (
            <TouchableOpacity style={s.secondary} onPress={() => { void openAppSettings().catch(() => {}) }} accessibilityRole="button">
              <Text style={s.secondaryText}>{t('open_settings')}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={s.secondary} onPress={() => { void recheckLocationBlock() }} accessibilityRole="button">
            <Text style={s.secondaryText}>{t('clock_in_try_again')}</Text>
          </TouchableOpacity>
          {!!block.officePhone && (
            <TouchableOpacity style={s.secondary} onPress={() => { Linking.openURL(`tel:${block.officePhone}`).catch(() => {}) }} accessibilityRole="button">
              <Text style={s.secondaryText}>{t('clock_in_call_office')}</Text>
            </TouchableOpacity>
          )}
          <Text style={s.hint}>{t('needs_location_back_hint')}</Text>
          <TouchableOpacity style={s.cancel} onPress={closeLocationBlock} accessibilityRole="button">
            <Text style={s.cancelText}>{t('cancel')}</Text>
          </TouchableOpacity>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  )
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#FDFAF4' },
  body: { padding: 24, paddingTop: 40, alignItems: 'stretch' },
  pin: { fontSize: 56, textAlign: 'center', marginBottom: 12 },
  title: { fontSize: 24, fontWeight: '700', color: TEXT, textAlign: 'center', marginBottom: 12 },
  why: { fontSize: 16, lineHeight: 23, color: TEXT, textAlign: 'center', marginBottom: 20 },
  card: { backgroundColor: '#FFFFFF', borderColor: BORDER, borderWidth: 1, borderRadius: 14, padding: 16, marginBottom: 16 },
  steps: { fontSize: 15, lineHeight: 22, color: TEXT },
  stillOff: { fontSize: 14, fontWeight: '600', color: '#B45309', textAlign: 'center', marginBottom: 12 },
  primary: { backgroundColor: GOLD, borderRadius: 12, paddingVertical: 16, alignItems: 'center', marginBottom: 10 },
  primaryText: { color: SLATE, fontSize: 17, fontWeight: '700' },
  secondary: { borderColor: BORDER, borderWidth: 1, borderRadius: 12, paddingVertical: 14, alignItems: 'center', marginBottom: 10, backgroundColor: '#FFFFFF' },
  secondaryText: { color: TEXT, fontSize: 16, fontWeight: '600' },
  hint: { fontSize: 13, lineHeight: 19, color: TEXT_MUTED, textAlign: 'center', marginTop: 6, marginBottom: 6 },
  cancel: { paddingVertical: 14, alignItems: 'center' },
  cancelText: { color: TEXT_MUTED, fontSize: 16, fontWeight: '600' },
})
