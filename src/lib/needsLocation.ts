// "Location required to clock in" on the phone (tenants.clock_in_needs_location,
// rinse-base-app 20261202203448; True Shine 2026-12-02). What decides is
// lib/clockInNeedsLocation, the same file as the crew web's; this reads the
// switch and the phone, and holds the full-screen block
// (components/LocationRequiredScreen, mounted once in App.tsx).
//
// Clock in, Resume and Start my day call passNeedsLocation() first. False =
// stopped, nothing written, and the block is up: it explains why, lets the
// phone ask when it still can, otherwise sends them to Settings, and checks
// again when the app comes back to the front. Once location is on, the tap
// that was stopped runs again by itself, but only within RETRY_WINDOW_MS, so a
// block left on screen never clocks anyone in hours later.
//
// Never stopped: the switch off, owners/admins/managers, the office recording
// someone else's hours, no answer from the server within READ_WAIT_MS (the
// saved copy is not enough to stop a punch), and anything the phone can't
// tell. A phone with location on but no GPS fix goes through: that is
// lib/clockInGate's 'no_fix', not a setting.
import { useEffect, useState } from 'react'
import { readSoon } from './dataCache'
import { clockInNeedsLocationRead } from './jobReads'
import { readLocationAccess } from './permissions'
import { locationAccessOk, needsLocationChecks, needsLocationDecision, type NeedsLocationFix, type NeedsLocationWhy } from './clockInNeedsLocation'

const READ_WAIT_MS = 2_500
/** After this long, location coming on closes the block without punching: they tap again. */
export const RETRY_WINDOW_MS = 10 * 60 * 1000

export interface LocationBlock {
  why: NeedsLocationWhy
  fix: NeedsLocationFix
  /** The tap that was stopped. */
  retry: () => void | Promise<void>
  /** When it was stopped. */
  at: number
  /** Checked again and still off: the block says so. */
  stillOff: boolean
  officePhone: string | null
}

let block: LocationBlock | null = null
const listeners = new Set<(b: LocationBlock | null) => void>()
function setBlock(b: LocationBlock | null) {
  block = b
  for (const l of listeners) l(b)
}

/** The block on screen now, or null. For components/LocationRequiredScreen. */
export function useLocationBlock(): LocationBlock | null {
  const [b, setB] = useState<LocationBlock | null>(block)
  useEffect(() => {
    listeners.add(setB)
    setB(block)
    return () => { listeners.delete(setB) }
  }, [])
  return b
}

/** Cancel, Android's back button. Nothing runs. */
export function closeLocationBlock() { setBlock(null) }

/**
 * True = go ahead. False = stopped and the block is up. Never throws: anything
 * that goes wrong lets the punch through, as before the switch.
 * `proxy`: desk staff recording someone else's hours.
 */
export async function passNeedsLocation(user: any, retry: () => void | Promise<void>, opts?: { proxy?: boolean }): Promise<boolean> {
  try {
    const base = { role: user?.role, proxy: !!opts?.proxy }
    // The office and proxy punches read nothing.
    if (!needsLocationChecks({ ...base, switchOn: true, online: true })) return true
    if (!user?.tenant_id) return true
    const r = await readSoon<any>(clockInNeedsLocationRead(user.tenant_id), READ_WAIT_MS)
    const switchOn = !r.error && r.data?.clock_in_needs_location === true
    // Only a live answer counts as online: the saved copy means a weak or no signal.
    const args = { ...base, switchOn, online: !r.error && !r.fromCache }
    if (!needsLocationChecks(args)) return true
    const d = needsLocationDecision({ ...args, access: await readLocationAccess() })
    if (!d.block) return true
    setBlock({ why: d.why, fix: d.fix, retry, at: Date.now(), stillOff: false, officePhone: user?._contact?.dispatchPhone ?? null })
    return false
  } catch {
    return true
  }
}

/**
 * Look at the phone again (back from Settings, after its prompt): on, or can't
 * tell, closes the block and runs the stopped tap again (within
 * RETRY_WINDOW_MS); still off says so, with the fix for what is off now.
 * Calls run one after another, so a foreground and a button never race.
 */
let chain: Promise<void> = Promise.resolve()
export function recheckLocationBlock(): Promise<void> {
  chain = chain.then(recheckOnce, recheckOnce)
  return chain
}

async function recheckOnce(): Promise<void> {
  const b = block
  if (!b) return
  try {
    const access = await readLocationAccess()
    if (block !== b) return
    if (!access || locationAccessOk(access)) {
      setBlock(null)
      if (Date.now() - b.at <= RETRY_WINDOW_MS) setTimeout(() => { void b.retry() }, 0)
      return
    }
    // The switch, role and signal were settled at the tap.
    const d = needsLocationDecision({ switchOn: true, role: null, online: true, access })
    if (d.block) setBlock({ ...b, why: d.why, fix: d.fix, stillOff: true })
    else setBlock(null)
  } catch { /* keep the block; the next check may answer */ }
}
