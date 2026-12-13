// When a clean shows the Laundry card (JobDetailScreen TakeHomeLaundryCard):
// where the home's bags went, per destination (laundry_runs.bags_*).
//
// It used to show only when the company pays a laundry bonus. The Linen
// board's dirty shelf (web 20261203172235_linen_dirty_shelf) is fed by the
// card's "Bags dropped at office", so a company that runs its linen but pays
// no bonus got an empty dirty shelf. Now it also shows at a home whose linen
// the company does: one with a Linens item stocked (category 'Linens',
// par_level > 0), the same rule that puts a home on the Pull sheet (web
// pull_sheet_day). Read from the Supplies list's own saved read
// (jobReads inventoryItemsRead), so it shows with no signal too.
//
// A company can turn the linen-home card off (web Settings → Company, "Crew
// log laundry bags on the phone"; tenants.crew_log_laundry, web
// 20261213120000_linen_shelves; CKS, 2026-12-12): its Linen board's bag
// shelves make each clean's bags on their own, so the crew have nothing to
// log. Then the card shows only where a bonus is paid, as it used to.
//
// Import-free, so scripts/test-laundry-card.mjs loads it under Node directly.

/** The home has a Linens item stocked: the company does its linen. */
export function isLinenHome(items: unknown): boolean {
  if (!Array.isArray(items)) return false
  return items.some((i: any) => i?.category === 'Linens' && Number(i?.par_level) > 0)
}

/** The company pays a bonus for at least one destination (App.tsx
 *  _laundryBonus), or the home is a linen home and the company has the crew
 *  log laundry there (App.tsx _crewLogLaundry; anything but false is yes). */
export function showsLaundryCard(laundryBonus: unknown, linenHome: boolean, crewLogLaundry: unknown = true): boolean {
  return Number(laundryBonus) > 0 || (linenHome === true && crewLogLaundry !== false)
}
