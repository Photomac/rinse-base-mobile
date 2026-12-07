#!/usr/bin/env node
// What's in a set (Todd, 2026-12-07): "I just don't want the packer to miss a
// sheet - and not find out until the cleaner is making the bed."
//
// The office lists a linen type's pieces (web migration
// 20261207201329_linen_set_contents, linen_item_types.contents), and the crew
// app shows them under the set wherever linen is packed or carried: the
// driver's drops on Home, the prep card's "Linens to bring", the clean's
// Linens on the Supplies screen.
//
// Runs the REAL src/lib/linenSets.ts and src/lib/driverStops.ts under Node's
// type stripping (both are pure) and checks:
//   • the line → type match: the line's own link, then the one active type of
//     the same name (case and spacing aside), then without a final "s";
//     archived types and two matches give none;
//   • the pieces as stored, anything the database wouldn't hold dropped;
//   • the text, counted out for the sets and in the crew's language;
//   • a failed or empty types read shows no pieces;
//   • the driver's lines keep their linen type;
//   • the same answers as the web's src/lib/linenSetContents.ts (when the web
//     repo is found: RINSEBASE_WEB_REPO, or ../rinsebase-app);
// and, in the source, that the types are read through one builder that fails
// alone, the linen reads carry the type link, the day pack saves the types,
// and the three screens show the pieces.
//
// Usage: node scripts/test-linen-sets.mjs
//   From a worktree: RINSEBASE_WEB_REPO=/path/to/rinsebase-app node scripts/test-linen-sets.mjs
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = p => readFileSync(join(repo, p), 'utf8')
let pass = 0, fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  ok ? pass++ : fail++
  console.log(`${ok ? '✓' : '✗'}  ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`)
}
/** The text between `from` and the next `to` after it ('' when `from` isn't there). */
function between(src, from, to) {
  const i = src.indexOf(from)
  if (i < 0) return ''
  const j = src.indexOf(to, i + from.length)
  return src.slice(i, j < 0 ? undefined : j)
}

const sets = await import(join(repo, 'src/lib/linenSets.ts'))
const { matchLinenType, partsOf, partsText, partNames, setPartsLookup } = sets
const { linenFor } = await import(join(repo, 'src/lib/driverStops.ts'))

const KING = [{ name: 'King fitted sheet', qty: 1 }, { name: 'King flat sheet', qty: 1 }, { name: 'King pillowcase', qty: 2 }]
const types = [
  { id: 'king', name: 'King sheet set', archived_at: null, contents: KING },
  { id: 'queen', name: 'Queen  Sheet Set', archived_at: null, contents: [{ name: 'Queen fitted sheet', qty: 1 }, { name: 'Queen flat sheet', qty: 1 }, { name: 'Queen pillowcase', qty: 2 }] },
  { id: 'towel', name: 'Bath towels', archived_at: null, contents: null },
  { id: 'old', name: 'Twin sheet set', archived_at: '2026-11-01T00:00:00Z', contents: [{ name: 'Twin fitted sheet', qty: 1 }] },
  { id: 'mira', name: 'Mira Mar set', archived_at: null, contents: [{ name: 'King fitted sheet', qty: 1 }, { name: 'King flat sheet', qty: 1 }, { name: 'King pillowcase', qty: 4 }] },
  { id: 'hand1', name: 'Hand towel', archived_at: null, contents: null },
  { id: 'hand2', name: 'hand towel', archived_at: null, contents: null },
]

console.log('1. Which type a line is')
check('its own link first, whatever its name', matchLinenType({ item_name: 'Master bed', linen_item_type_id: 'mira' }, types), 'mira')
check('then the same name, case and spacing aside', matchLinenType({ item_name: ' queen sheet  set ' }, types), 'queen')
check('then without a final "s"', matchLinenType({ item_name: 'Bath towel' }, types), 'towel')
check('an archived type is no match', matchLinenType({ item_name: 'Twin sheet set' }, types), null)
check('two matches: none', matchLinenType({ item_name: 'Hand towel' }, types), null)
check('no match: none', matchLinenType({ item_name: 'Beach towel' }, types), null)

console.log('2. The pieces as stored')
check('a list as saved', partsOf(KING), KING)
check('null, an object, a string: none', [partsOf(null), partsOf({ name: 'x', qty: 1 }), partsOf('[]')], [[], [], []])
check('names trimmed; no name, a half, 0, 100, a string count dropped',
  partsOf([{ name: ' Duvet cover ', qty: 1 }, { name: '', qty: 1 }, { name: 'A', qty: 1.5 }, { name: 'B', qty: 0 }, { name: 'C', qty: 100 }, { name: 'D', qty: '2' }, null]),
  [{ name: 'Duvet cover', qty: 1 }])
check('twelve at most', partsOf(Array.from({ length: 14 }, (_, i) => ({ name: `P${i}`, qty: 1 }))).length, 12)

console.log('3. Counted out')
check('2 King sets', partsText(KING, 2), '2 × King fitted sheet · 2 × King flat sheet · 4 × King pillowcase')
check('one set', partsText(KING, 1), '1 × King fitted sheet · 1 × King flat sheet · 2 × King pillowcase')
check('no sets, or no pieces: nothing', [partsText(KING, 0), partsText([], 3)], ['', ''])
const es = { 'King fitted sheet': 'Sábana bajera King', 'King flat sheet': 'Sábana encimera King', 'King pillowcase': 'Funda de almohada King' }
check('in the crew\'s language', partsText(KING, 1, s => es[s] ?? s), '1 × Sábana bajera King · 1 × Sábana encimera King · 2 × Funda de almohada King')
check('every piece name once, to translate in one call', partNames(types).sort(),
  ['King fitted sheet', 'King flat sheet', 'King pillowcase', 'Queen fitted sheet', 'Queen flat sheet', 'Queen pillowcase', 'Twin fitted sheet'])

console.log('4. The lookup a screen uses')
const parts = setPartsLookup(types)
check('a set line', parts({ item_name: 'King sheet set' }, 3), '3 × King fitted sheet · 3 × King flat sheet · 6 × King pillowcase')
check('Mira Mar\'s four pillowcases, by its link', parts({ item_name: 'King sheet set', linen_item_type_id: 'mira' }, 1), '1 × King fitted sheet · 1 × King flat sheet · 4 × King pillowcase')
check('a type with no list: nothing', parts({ item_name: 'Bath towels' }, 6), '')
check('no type: nothing', parts({ item_name: 'Beach towel' }, 2), '')
check('a failed or empty types read: nothing', [setPartsLookup(null)({ item_name: 'King sheet set' }, 2), setPartsLookup([])({ item_name: 'King sheet set' }, 2)], ['', ''])
check('labels go through the crew\'s language', setPartsLookup(types, s => es[s] ?? s)({ item_name: 'King sheet set' }, 1), '1 × Sábana bajera King · 1 × Sábana encimera King · 2 × Funda de almohada King')

console.log('5. The driver\'s lines keep their type')
const linen = [
  { id: 'a', address_id: 'A', item_name: 'Master bed', par_level: 1, sort_order: 1, linen_item_type_id: 'mira' },
  { id: 'b', address_id: 'A', item_name: 'King sheet set', par_level: 2, sort_order: 2, linen_item_type_id: null },
]
const items = linenFor({ id: 'j1', client_addresses: { id: 'A' } }, linen, [{ job_id: 'j1', inventory_id: 'b', extra_qty: 1 }])
check('lines with their link', items, [{ name: 'Master bed', qty: 1, linen_item_type_id: 'mira' }, { name: 'King sheet set', qty: 3 }])
check('and their pieces', items.map(i => parts({ item_name: i.name, linen_item_type_id: i.linen_item_type_id }, i.qty)),
  ['1 × King fitted sheet · 1 × King flat sheet · 4 × King pillowcase', '3 × King fitted sheet · 3 × King flat sheet · 6 × King pillowcase'])

console.log('6. The same answers as the web')
const web = process.env.RINSEBASE_WEB_REPO || join(repo, '../rinsebase-app')
const webLib = join(web, 'src/lib/linenSetContents.ts')
if (existsSync(webLib)) {
  const w = await import(webLib)
  const lines = [
    { item_name: 'King sheet set' }, { item_name: 'Master bed', linen_item_type_id: 'mira' }, { item_name: ' queen sheet  set ' },
    { item_name: 'Bath towel' }, { item_name: 'Twin sheet set' }, { item_name: 'Hand towel' }, { item_name: 'Beach towel' },
  ]
  const webParts = w.setPartsLookup(types)
  check('every line, 1 and 3 sets', lines.flatMap(l => [parts(l, 1), parts(l, 3)]), lines.flatMap(l => [webParts(l, 1), webParts(l, 3)]))
  const odd = [{ name: ' Duvet cover ', qty: 1 }, { name: '', qty: 1 }, { name: 'A', qty: 1.5 }, { name: 'B', qty: 0 }, { name: 'C', qty: 100 }, { name: 'D', qty: '2' }, null, 'x']
  check('what is dropped from a stored list', partsOf(odd), w.partsOf(odd))
} else console.log('-  web repo not found: skipped the comparison with its linenSetContents.ts')

console.log('7. The reads')
const reads = read('src/lib/jobReads.ts')
const typesRead = between(reads, 'export const linenTypesRead', '\n})')
check('one types read, per company, the pieces named', [
  /key: `linentypes:\$\{tenantId\}`/.test(typesRead),
  /supabase\.from\('linen_item_types'\)\.select\('id, name, archived_at, contents'\)\.eq\('tenant_id', tenantId\)/.test(typesRead),
], [true, true])
check('the driver\'s and the prep card\'s linen reads carry the type link',
  (reads.match(/\.select\('id, address_id, item_name, par_level, sort_order, linen_item_type_id'\)\.in\('address_id', addrIds\)\s*\.eq\('category', 'Linens'\)/g) ?? []).length, 2)
check('…and so does the Supplies screen\'s', /key: `inv:items:\$\{addrId\}`[\s\S]{0,200}\.select\('id, item_name, category, par_level, unit, room_id, linen_item_type_id'\)/.test(reads), true)
check('the driver and the prep card read the types through the builder', [
  /driver:extras[\s\S]{0,400}types: linenTypesRead\(user\.tenant_id\),/.test(reads),
  /types: linenTypesRead\(user\.tenant_id\),\s*extras: \{\s*key: `prep:extras/.test(reads),
], [true, true])
check('the day pack saves them with a stop\'s Supplies, and with the prep card\'s linen', [
  /reads\.push\(linenTypesRead\(user\.tenant_id\)\)/.test(between(reads, 'export function jobPackReads', '\n}\n')),
  /linen\.push\(p\.linen, p\.extras, p\.types\)/.test(read('src/lib/offlinePrefetch.ts')),
], [true, true])

console.log('8. The screens')
const driver = read('src/components/DriverStopsCard.tsx')
check('drops: the types read fails alone, its piece names translated with the linen', [
  /cachedRead\(reads\.types\)\.catch\(\(\) => \(\{ data: null, error: true \}\)\)/.test(driver),
  /const typeRows = ty\.error \? \[\] :/.test(driver),
  /translateTexts\(lang, \[\.\.\.new Set\(\[\.\.\.linenRows\.map\(r => r\.item_name\), \.\.\.partNames\(typeRows\)\]\)\]\)/.test(driver),
], [true, true, true])
check('drops: each set on its own line, its pieces under it', [
  /const setParts = setPartsLookup\(types, linenName\)/.test(driver),
  /setParts\(\{ item_name: i\.name, linen_item_type_id: i\.linen_item_type_id \}, i\.qty\)/.test(driver),
  /\{!!pieces\[k\] && <Text style=\{styles\.pieces\}>\{pieces\[k\]\}<\/Text>\}/.test(driver),
], [true, true, true])
const prep = read('src/components/PrepCard.tsx')
check('prep card: the types read fails alone; each linen total gets its pieces', [
  /cachedRead\(reads\.types\)\.catch\(\(\) => \(\{ data: null, error: true \}\)\)/.test(prep),
  /const lx = await mtx\(\[\.\.\.Object\.keys\(totals\), \.\.\.partNames\(types\)\]\)/.test(prep),
  /detail: setParts\(\{ item_name: name, linen_item_type_id: v\.type \}, v\.qty\) \|\| undefined/.test(prep),
  /\{!!l\.detail && <Text style=\{styles\.detail\}>\{l\.detail\}<\/Text>\}/.test(prep),
], [true, true, true, true])
const card = read('src/lib/suppliesCard.ts')
check('Supplies: the types read through its card, a failed one gives none', [
  /readSoon\(linenTypesRead\(tenantId\), wait\)/.test(card),
  /linenTypes: types\?\.error \? \[\] : list\(types\?\.data\)/.test(card),
], [true, true])
const inv = read('src/screens/JobInventoryScreen.tsx')
check('Supplies: a linen line shows what its sets hold for this clean\'s target', [
  /setLinenTypes\(v\.linenTypes as LinenTypeRow\[\]\)/.test(inv),
  /const pieces = target > 0 \? setParts\(item, target\) : ''/.test(inv),
  /\{!!pieces && <Text style=\{styles\.itemPieces\}>\{pieces\}<\/Text>\}/.test(inv),
], [true, true, true])

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
