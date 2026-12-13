// Mileage trip save scenario test. Run with: node scripts/test-mileage-save.mjs
//
// The REAL src/lib/mileageSave.ts on the REAL src/lib/outbox.ts, with the
// outbox's imports rewritten to outbox.mocks.ts by the runner. A trip is the
// crew member's reimbursement: a lost trip and a trip logged twice are the two
// failure modes. Five Star, 2026-12-13: a GPS trip saved with no signal was
// lost, because the odometer was cleared before the insert failed.
import { saveMileageTrip, mileageTripWrite } from '../mileageSave'
import { flushOutbox, pendingOpCount, overlayPending } from '../outbox'
import { net } from './outbox.mocks'

let failures = 0
const ok = (name: string, cond: boolean) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`)
  if (!cond) failures++
}
const settle = () => new Promise(r => setTimeout(r, 10))

const user = { id: 'U1', tenant_id: 'T1' }
const trip = (miles: number) => ({
  started_at: '2026-12-13T14:00:00.000Z', origin_label: 'GPS tracked', dest_label: 'GPS tracked',
  distance_miles: miles, reimbursement_amt: Math.round(miles * 0.67 * 100) / 100,
  purpose: 'job_travel', notes: 'Auto-tracked via GPS',
})
const mileageWrites = () => net.applied.filter(a => a.table === 'mileage_logs')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

;(async () => {
  // ── The write itself ────────────────────────────────────────────────────
  const w = mileageTripWrite(user, { ...trip(5), user_id: 'SOMEONE_ELSE', tenant_id: 'OTHER', flagged: true, id: 'x' })
  const v = w.values as Record<string, any>
  ok('an upsert on id that does nothing on a conflict (a resend never logs twice)',
    w.table === 'mileage_logs' && w.op === 'upsert' && w.onConflict === 'id' && w.ignoreDuplicates === true)
  ok('the id is made on the phone (a v4 uuid)', UUID.test(v.id))
  ok("the trip can't name another person, company or flag",
    v.user_id === 'U1' && v.tenant_id === 'T1' && v.flagged === false)
  ok('the trip itself is kept as given', v.distance_miles === 5 && v.purpose === 'job_travel' && v.started_at === '2026-12-13T14:00:00.000Z')
  const idOf = (x: ReturnType<typeof mileageTripWrite>) => (x.values as Record<string, any>).id
  ok('two trips get two ids', idOf(mileageTripWrite(user, trip(1))) !== idOf(mileageTripWrite(user, trip(1))))

  // ── Signal: saved at once ───────────────────────────────────────────────
  net.online = true
  let r = await saveMileageTrip(user, trip(13.68))
  ok('with signal the trip is saved now', r === 'saved' && mileageWrites().length === 1 && (await pendingOpCount()) === 0)
  ok('…sent as the upsert-or-nothing', mileageWrites()[0].opts?.onConflict === 'id' && mileageWrites()[0].opts?.ignoreDuplicates === true)

  // ── Dead zone at Stop and save: kept, then sent ─────────────────────────
  net.online = false
  r = await saveMileageTrip(user, trip(20.91))
  ok('no signal: the trip is kept on the phone, not refused', r === 'queued' && (await pendingOpCount()) === 1)
  ok('…and nothing reached the server', mileageWrites().length === 1)
  const shown = await overlayPending('mileage_logs', [], x => x.user_id === 'U1' && x.tenant_id === 'T1')
  ok('the waiting trip shows in the list (overlayPending)', shown.length === 1 && shown[0].distance_miles === 20.91)
  await settle()
  await flushOutbox()
  ok('still no signal: still kept, nothing dropped', (await pendingOpCount()) === 1)
  net.online = true
  await flushOutbox()
  ok('signal back: it is sent once and leaves the phone',
    (await pendingOpCount()) === 0 && mileageWrites().length === 2 && mileageWrites()[1].values.distance_miles === 20.91)

  // ── The row landed but the answer was lost: resent, never doubled ───────
  net.loseAcks = 1
  r = await saveMileageTrip(user, trip(4.04))
  ok('answer lost: kept to resend', r === 'queued' && (await pendingOpCount()) === 1)
  await settle()
  await flushOutbox()
  const sent = mileageWrites().filter(a => a.values.distance_miles === 4.04)
  ok('the resend carries the SAME id with do-nothing-on-conflict (the database ignores it)',
    sent.length === 2 && sent[0].values.id === sent[1].values.id && sent[1].opts?.ignoreDuplicates === true)
  ok('…and the phone is clear', (await pendingOpCount()) === 0)

  // ── A link that stopped answering (one bar): kept at once, no wait ──────
  net.answering = false
  const triesBefore = net.tries
  r = await saveMileageTrip(user, trip(2.3))
  ok('one bar: kept at once, with no live try', r === 'queued' && net.tries === triesBefore)
  await settle()
  net.answering = true
  await flushOutbox()
  ok('…and sent once the link answers', (await pendingOpCount()) === 0 && mileageWrites().some(a => a.values.distance_miles === 2.3))

  // ── A real refusal from the server is the caller's to show ──────────────
  net.rejectTables.add('mileage_logs')
  r = await saveMileageTrip(user, trip(7))
  ok("a server refusal is 'failed', not kept (the screen moves the miles to the form)",
    r === 'failed' && (await pendingOpCount()) === 0)
  net.rejectTables.delete('mileage_logs')

  if (failures) { console.error(`\n${failures} assertion(s) failed`); process.exit(1) }
  console.log('\nMileage trips are kept with no signal and never logged twice.')
})()
