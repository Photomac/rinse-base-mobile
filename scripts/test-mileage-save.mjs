#!/usr/bin/env node
// Mileage trips saved with no signal (Five Star, 2026-12-13).
//
// 1. Runs src/lib/__tests__/mileageSave.scenario.ts against the REAL
//    src/lib/mileageSave.ts and src/lib/outbox.ts, the outbox's imports
//    rewritten to the outbox test mocks (the same way scripts/test-outbox.mjs
//    builds it).
// 2. Checks MileageScreen still saves through it: no direct insert into
//    mileage_logs (that is the path that lost a trip when the signal was
//    gone), a refused GPS trip moves its miles into the form, and a trip
//    still on the phone reads "Waiting for signal".
//
// Usage: node scripts/test-mileage-save.mjs
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
let failures = 0
const ok = (name, cond) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`)
  if (!cond) failures++
}

// ── 2. The screen ─────────────────────────────────────────────────────────
const screen = readFileSync(join(repo, 'src/screens/MileageScreen.tsx'), 'utf8')
const code = screen.replace(/^\s*\/\/.*$/gm, '')
ok('MileageScreen never inserts into mileage_logs directly', !/from\(\s*'mileage_logs'\s*\)\s*\.\s*(insert|upsert)\s*\(/.test(code))
ok('both saves go through saveMileageTrip (lib/mileageSave)',
  /import \{[^}]*\bsaveMileageTrip\b[^}]*\} from '\.\.\/lib\/mileageSave'/.test(code) &&
  (code.match(/\bsaveTrip\(\{/g) || []).length === 2)
ok("a refused GPS trip moves its miles into the form ('failed' branch)",
  /result === 'failed'\) \{[\s\S]{0,400}?setForm\(fm => \(\{ \.\.\.fm, from: 'GPS tracked', to: 'GPS tracked', miles: String\(miles\)/.test(code))
ok("a kept trip tells the crew it's saved on the phone (both saves)",
  (code.match(/result === 'queued'\) Alert\.alert\(t\('trip_queued_title'\), t\('trip_queued_msg'\)\)/g) || []).length === 2)
ok('a trip still on the phone reads "Waiting for signal"', code.includes("isWaiting ? '⏳ ' + t('trip_waiting_signal')"))
ok('the list shows trips still on the phone (overlayPending) and reloads when they go (onOutboxDrained)',
  code.includes("overlayPending('mileage_logs'") && code.includes('onOutboxDrained(() => { load() })'))
ok("the company's rate is kept on the phone for a save with no signal (cachedQuery)",
  /cachedQuery\(`mileageRate:\$\{user\.tenant_id\}`/.test(code))

const i18n = readFileSync(join(repo, 'src/lib/i18n.ts'), 'utf8')
for (const key of ['trip_queued_title', 'trip_queued_msg', 'trip_waiting_signal']) {
  ok(`${key} in English, Spanish and Portuguese`, (i18n.match(new RegExp(`^\\s*${key}:`, 'gm')) || []).length === 3)
}

// ── 1. The save, on the real outbox ───────────────────────────────────────
const work = mkdtempSync(join(tmpdir(), 'mileage-save-test-'))
try {
  const outbox = readFileSync(join(repo, 'src/lib/outbox.ts'), 'utf8')
    .replace(`from '@react-native-async-storage/async-storage'`, `from './outbox.mocks'`)
    .replace(`import AsyncStorage`, `import { AsyncStorage }`)
    .replace(`from './supabase'`, `from './outbox.mocks'`)
    .replace(`from './errorReporter'`, `from './outbox.mocks'`)
    .replace(`from './photoQueue'`, `from './outbox.mocks'`)
    .replace(`from './netFetch'`, `from './outbox.mocks'`)
  writeFileSync(join(work, 'outbox.ts'), outbox)
  cpSync(join(repo, 'src/lib/__tests__/outbox.mocks.ts'), join(work, 'outbox.mocks.ts'))
  cpSync(join(repo, 'src/lib/timezone.ts'), join(work, 'timezone.ts'))
  cpSync(join(repo, 'src/lib/mileageSave.ts'), join(work, 'mileageSave.ts'))
  const scenario = readFileSync(join(repo, 'src/lib/__tests__/mileageSave.scenario.ts'), 'utf8')
    .replace(`from '../mileageSave'`, `from './mileageSave'`)
    .replace(`from '../outbox'`, `from './outbox'`)
  writeFileSync(join(work, 'scenario.ts'), scenario)

  execSync('npx --yes esbuild outbox.ts outbox.mocks.ts timezone.ts mileageSave.ts scenario.ts --format=cjs --platform=node --outdir=out', {
    cwd: work, stdio: ['ignore', 'ignore', 'inherit'],
  })
  execSync('node out/scenario.js', { cwd: work, stdio: 'inherit' })
} catch {
  failures++
} finally {
  rmSync(work, { recursive: true, force: true })
}

if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1) }
console.log('\nAll mileage save checks pass.')
