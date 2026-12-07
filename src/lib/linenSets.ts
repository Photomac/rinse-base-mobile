// What's in a set (Todd, 2026-12-07): "I just don't want the packer to miss a
// sheet - and not find out until the cleaner is making the bed."
//
// The office can list a linen type's pieces in Settings → Linen types (web
// migration 20261207201329_linen_set_contents, linen_item_types.contents):
// King sheet set = 1 King fitted sheet, 1 King flat sheet, 2 King pillowcases.
// Wherever the crew app shows linen to pack or carry (the driver's drops on
// Home, the prep card's "Linens to bring", the clean's Linens), the pieces show
// under the set, counted out for the home: 2 King sheet sets →
// "2 × King fitted sheet · 2 × King flat sheet · 4 × King pillowcase". The set
// is still packed and ticked as one line: this is shown only.
//
// The same rules as the web's src/lib/linenSetContents.ts, and the same line →
// type match as its src/lib/linenTypeMatch.ts (and the database's
// save_linen_pack): the line's own link (address_inventory.linen_item_type_id),
// then the one active type with the same name (case and spacing aside), then
// the one that matches without a final "s".
//
// Pure and import-free: scripts/test-linen-sets.mjs runs it under Node.

/** One piece of a set, as stored: its name and how many one set holds. */
export type SetPart = { name: string; qty: number }
/** A linen type as read (lib/jobReads linenTypesRead). */
export type LinenTypeRow = { id: string; name: string; archived_at?: string | null; contents?: unknown }
/** A linen line: its name, and its type when the office linked one. */
export type LinenLineRef = { item_name: string; linen_item_type_id?: string | null }

const MAX_PARTS = 12
const MAX_PART_QTY = 99

const nameKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase()
const withoutFinalS = (key: string) => key.replace(/s$/, '')

/** The linen type a line is, or null when there isn't exactly one. */
export function matchLinenType(line: LinenLineRef, types: readonly LinenTypeRow[]): string | null {
  if (line.linen_item_type_id) return line.linen_item_type_id
  const live = types.filter(t => !t.archived_at)
  const key = nameKey(line.item_name)
  const exact = live.filter(t => nameKey(t.name) === key)
  if (exact.length === 1) return exact[0].id
  const loose = live.filter(t => withoutFinalS(nameKey(t.name)) === withoutFinalS(key))
  return loose.length === 1 ? loose[0].id : null
}

/** The pieces as stored, or [] when there are none. Anything the database
 *  wouldn't hold is dropped rather than shown wrong. */
export function partsOf(raw: unknown): SetPart[] {
  if (!Array.isArray(raw)) return []
  const out: SetPart[] = []
  for (const p of raw) {
    if (!p || typeof p !== 'object') continue
    const name = typeof (p as any).name === 'string' ? String((p as any).name).trim() : ''
    const qty = (p as any).qty
    if (!name || typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > MAX_PART_QTY) continue
    out.push({ name, qty })
  }
  return out.slice(0, MAX_PARTS)
}

/** The pieces for `sets` of them, each name passed through `label` (the
 *  crew's language): "2 × King fitted sheet · 2 × King flat sheet · 4 × King
 *  pillowcase". '' when there are none. */
export function partsText(parts: readonly SetPart[], sets: number, label: (s: string) => string = s => s): string {
  if (!parts.length || !(sets > 0)) return ''
  return parts.map(p => `${p.qty * sets} × ${label(p.name)}`).join(' · ')
}

/** Every piece name the types list, to translate in one call. */
export function partNames(types: readonly LinenTypeRow[]): string[] {
  return [...new Set(types.flatMap(t => partsOf(t.contents).map(p => p.name)))]
}

/** A lookup from a line to the text under it ('' for a line with no pieces),
 *  built once per list of types. A failed or empty types read gives ''. */
export function setPartsLookup(types: readonly LinenTypeRow[] | null | undefined, label?: (s: string) => string) {
  const list = types ?? []
  const parts = new Map<string, SetPart[]>()
  for (const t of list) { const p = partsOf(t.contents); if (p.length) parts.set(t.id, p) }
  return (line: LinenLineRef, sets: number): string => {
    if (!parts.size) return ''
    const id = matchLinenType(line, list)
    return id ? partsText(parts.get(id) ?? [], sets, label) : ''
  }
}
