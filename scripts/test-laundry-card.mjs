#!/usr/bin/env node
// The Laundry card on a clean shows at a home whose linen the company does,
// not only when the company pays a laundry bonus (2026-12-04). The Linen
// board's dirty shelf is fed by the card's "Bags dropped at office"; with the
// card gated on a bonus, a company that runs its linen but pays no bonus got
// an empty dirty shelf.
//
// Runs the REAL src/lib/laundryCard.ts under Node's type stripping and checks:
//   • a linen home: a Linens item with par_level > 0 (the Pull sheet's rule);
//     anything else, or nothing read, is not;
//   • the card: a bonus for any destination, or a linen home unless the
//     company turned the crew's laundry log off (tenants.crew_log_laundry);
//   • the screen: the gate goes through showsLaundryCard, the home is read
//     from the Supplies list's saved read (which the day pack keeps), and the
//     card's hint names bonuses only when the company pays one;
//   • the new hint is in English, Spanish and Portuguese.
//
// Usage: node scripts/test-laundry-card.mjs
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
let pass = 0, fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
const read = p => readFileSync(join(repo, p), 'utf8')
const has = (s, x) => s.includes(x)
const L = await import(pathToFileURL(join(repo, 'src/lib/laundryCard.ts')).href)

// ── A linen home ─────────────────────────────────────────────────────────────
check('a Linens item stocked is a linen home',
  L.isLinenHome([{ category: 'Toiletries', par_level: 4 }, { category: 'Linens', par_level: 2 }]), true)
check('Linens at par 0, or no par, is not',
  [L.isLinenHome([{ category: 'Linens', par_level: 0 }]), L.isLinenHome([{ category: 'Linens', par_level: null }])], [false, false])
check('par read as text still counts', L.isLinenHome([{ category: 'Linens', par_level: '3' }]), true)
check('other categories only, an empty list, or nothing read is not',
  [L.isLinenHome([{ category: 'Kitchen', par_level: 5 }]), L.isLinenHome([]), L.isLinenHome(null), L.isLinenHome({}), L.isLinenHome([null])],
  [false, false, false, false, false])

// ── The card ─────────────────────────────────────────────────────────────────
check('a bonus shows it anywhere', [L.showsLaundryCard(2, false), L.showsLaundryCard('1.5', false)], [true, true])
check('a linen home shows it with no bonus', L.showsLaundryCard(0, true), true)
check('the company turned the crew\'s log off: a linen home hides it, a bonus still shows it',
  [L.showsLaundryCard(0, true, false), L.showsLaundryCard(2, true, false), L.showsLaundryCard(2, false, false)], [false, true, true])
check('anything but false is on (unread, null, true)',
  [L.showsLaundryCard(0, true, undefined), L.showsLaundryCard(0, true, null), L.showsLaundryCard(0, true, true)], [true, true, true])
check('no bonus and not a linen home: hidden',
  [L.showsLaundryCard(0, false), L.showsLaundryCard(null, false), L.showsLaundryCard(undefined, false)], [false, false, false])

// ── The screen ───────────────────────────────────────────────────────────────
const detail = read('src/screens/JobDetailScreen.tsx')
check('the gate goes through showsLaundryCard; residential and tasks still never',
  has(detail, '{isStarted && !isTask && !isResidential && showsLaundryCard(user._laundryBonus, linenHome, user._crewLogLaundry) && <TakeHomeLaundryCard job={job} user={user} bagColor={tx(bagColor)} readOnly={readOnly} paysBonus={user._laundryBonus > 0} />}'), true)
check('no gate left on the bonus alone', has(detail, '&& user._laundryBonus > 0 && <TakeHomeLaundryCard'), false)
check('the home is read from the Supplies list\'s saved read, a failed read is no',
  [has(detail, 'cachedRead(inventoryItemsRead(linenAddr))'), has(detail, '.then(r => setLinenHome(!r.error && isLinenHome(r.data)))')], [true, true])
check('the hint names bonuses only when the company pays one',
  has(detail, "{t(paysBonus ? 'laundry_card_hint' : 'laundry_card_hint_nobonus')}"), true)
const reads = read('src/lib/jobReads.ts')
const inv = reads.slice(reads.indexOf('export const inventoryItemsRead'), reads.indexOf('export const inventoryLogRead'))
check('the Supplies read still brings category and par_level',
  has(inv, ".select('id, item_name, category, par_level, unit, room_id, linen_item_type_id')"), true)
check('the day pack keeps it for cleans', has(reads, 'reads.push(inventoryItemsRead(addrId),'), true)

const app = read('App.tsx')
check('the company switch is its own read, unread is yes, and it survives the saved profile', [
  has(app, ".select('crew_log_laundry').eq('id', tenantId).maybeSingle()"),
  has(app, "_crewLogLaundry: logLaundryErr ? true : (logLaundry as any)?.crew_log_laundry !== false,"),
  has(app, "_crewLogLaundry: p._crewLogLaundry !== false,"),
  has(app, "_laundryBonus: 0, _crewLogLaundry: true,"),
], [true, true, true, true])
check('the main company read does not name the new column (it would fail before the migration)',
  /\.select\('crew_can_contact_client[^']*crew_log_laundry/.test(app), false)

// ── Strings ──────────────────────────────────────────────────────────────────
const i18n = read('src/lib/i18n.ts')
check('the no-bonus hint in English, Spanish and Portuguese', [
  has(i18n, "laundry_card_hint_nobonus: 'Where did the laundry go? Log bags per destination.'"),
  has(i18n, "laundry_card_hint_nobonus: '¿A dónde fue la ropa? Registra las bolsas por destino.'"),
  has(i18n, "laundry_card_hint_nobonus: 'Para onde foi a roupa? Registre as sacolas por destino.'"),
], [true, true, true])

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
