#!/usr/bin/env node
// Profile → Request time off starts with no type picked (True Shine 12/20).
//
// It used to start on PTO, and crew whose agreement has no PTO sent PTO just
// by leaving it: the office had to change each one before approving. Now the
// crew member taps a type, Submit says so when none is picked, the hint shows
// until one is, and a sent request puts the form back to no type.
//
// Source checks on src/screens/ProfileScreen.tsx (a React Native screen, not
// runnable under Node), plus the two new strings in en, es and pt.
//
// Usage: node scripts/test-time-off-type.mjs
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const screen = readFileSync(join(repo, 'src/screens/ProfileScreen.tsx'), 'utf8')
const i18n = readFileSync(join(repo, 'src/lib/i18n.ts'), 'utf8')
let pass = 0, fail = 0
function check(name, ok) {
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}`)
}

check('the form starts with no type', screen.includes('useState<TimeOffType | null>(null)'))
check("nothing sets the type to PTO by itself", !/setToType\('pto'\)|useState<TimeOffType>\('pto'\)/.test(screen))

const submit = screen.slice(screen.indexOf('async function submitTimeOff'), screen.indexOf('const toTypeLabel'))
const guard = submit.indexOf("if (!toType) { Alert.alert(t('time_off'), t('to_type_required')); return }")
check('Submit with no type picked says so', guard > 0)
check('…before anything is sent', guard > 0 && guard < submit.indexOf(".from('crew_time_off').insert("))
check('the request carries the picked type', submit.includes('type: toType,'))
check('a sent request puts the form back to no type', submit.includes('setToType(null)'))

check('the "Pick one" hint shows until a type is picked', screen.includes("{!toType && <Text style={styles.toTypeHint}>{'  '}{t('to_type_pick')}</Text>}"))
check('every type is still offered', screen.includes("const TO_TYPES = ['pto', 'sick', 'personal', 'unpaid', 'holiday'] as const"))

for (const key of ['to_type_pick', 'to_type_required']) {
  check(`${key} is in en, es and pt`, (i18n.match(new RegExp(`\\b${key}: '`, 'g')) || []).length === 3)
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
