// Photo-queue scenario test. Run with: node scripts/test-photo-queue.mjs
//
// Exercises the REAL src/lib/photoQueue.ts (imports rewritten to
// photoQueue.mocks.ts by the runner) the way the crew app now uses it: photos
// are queued and the flush is kicked WITHOUT being awaited, while the crew
// keeps shooting or picks a batch from the library. The two failure modes that
// matter are a lost photo and a photo saved twice.
import { createHash, randomBytes } from 'node:crypto'
import {
  enqueuePhoto, flushQueue, pendingStatus, queuedJobPhotos, onPhotoQueueChange, photoQueueActive, setThumbnailMaker,
} from '../photoQueue'
import { thumbStorageName, storedThumbUrl, thumbSources } from '../thumbUrl'
import {
  net, files, fileBytes, bytesOf, unreadable, fsReads, rawQueue, setRawQueue, reported, release, MockFormData, fetchMock,
} from './photoQueue.mocks'

;(globalThis as any).FormData = MockFormData
;(globalThis as any).fetch = fetchMock

let failures = 0
// A step awaiting something that never settles would otherwise end the run
// quietly, with exit code 0, before the failures are counted.
let finished = false
process.on('beforeExit', () => {
  if (!finished) { console.error('\nA step never finished: the scenario stalled'); process.exit(1) }
})
const ok = (name: string, cond: boolean) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`)
  if (!cond) failures++
}
const settle = (ms = 20) => new Promise(r => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('until: timed out')
    await settle(2)
  }
}

const DIR = 'file:///app/NEW/Documents/pending_photos/'
const base = { tenant_id: 'T', job_id: 'J1', user_id: 'U', photo_type: 'after', caption: null, visible_to_client: true }
let n = 0
function shot(): string {
  const uri = `file:///app/NEW/Library/Caches/ImagePicker/${++n}.jpg`
  files.add(uri)
  fileBytes.set(uri, new Uint8Array(randomBytes(2000 + n)))
  return uri
}
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
// The app closed and opened again: a fresh copy of the queue module. What
// survives is the stored queue, the phone's files and the server.
function reopenApp(): typeof import('../photoQueue') {
  delete require.cache[require.resolve('../photoQueue')]
  return require('../photoQueue')
}
function reset() {
  setRawQueue([])
  net.offline = false; net.hold = false; net.held = []; net.slow.clear()
  net.attempts = []; net.uploads = []; net.readFrom = []; net.rows = []; net.attaches = []
  net.attachResult = 'ok'; net.inserts = []; net.noTakenAtColumn = false; net.noSha256Column = false; net.noCheckFirstColumn = false
  net.token = 'A'; net.storage.clear(); net.loseAnswer.clear(); net.refuseNew = false; net.heads = []; net.headFails = false
  net.loseInsertAnswer = false; net.holdInsert = false; net.selectFails = false; net.selects = []
  unreadable.clear(); fsReads.length = 0; reported.length = 0
}

;(async () => {
  const events: { uploadedJobId?: string }[] = []
  onPhotoQueueChange(e => events.push(e))

  // ── Keep shooting while a photo uploads ──────────────────────────────────
  reset()
  net.hold = true
  await enqueuePhoto({ ...base, uri: shot() })
  const first = flushQueue()
  await until(() => net.held.length === 1)
  ok('a pass is running while the first upload is in flight', photoQueueActive())
  ok('the in-flight photo is listed as uploading', (await queuedJobPhotos('J1'))[0]?.uploading === true)

  await enqueuePhoto({ ...base, uri: shot() })
  const second = flushQueue()
  ok('a flush during a pass joins it instead of starting a second one', second === first)
  ok('the photo taken mid-pass is listed as waiting, not uploading',
    (await queuedJobPhotos('J1')).filter(p => p.uploading).length === 1)

  release()
  const r1 = await first
  ok('the mid-pass photo goes in the same flush (re-run), not at the next trigger', r1.uploaded === 2 && r1.remaining === 0)
  ok('each photo uploaded exactly once', net.uploads.length === 2 && new Set(net.uploads).size === 2 && net.rows.length === 2)
  ok('a photo stored on this try writes its row without looking for one first', net.selects.length === 0)
  ok('no pass left running', !photoQueueActive())
  ok('local copies deleted once uploaded', ![...files].some(f => f.startsWith(DIR)))
  ok('an "uploaded" event per photo for its job', events.filter(e => e.uploadedJobId === 'J1').length === 2)

  // ── A library batch: many photos queued at once ──────────────────────────
  reset()
  await Promise.all(Array.from({ length: 20 }, () => enqueuePhoto({ ...base, uri: shot() })))
  ok('20 photos queued at once: all 20 kept (writers take turns)', rawQueue().length === 20)
  ok('20 distinct storage names (no photo overwrites another)', new Set(rawQueue().map(e => e.fileName)).size === 20)
  const kicks = Array.from({ length: 20 }, () => flushQueue())
  ok('20 kicks share one run', kicks.every(k => k === kicks[0]))
  const rBatch = await kicks[0]
  ok('the batch uploads, once each', rBatch.uploaded === 20 && net.uploads.length === 20 && new Set(net.uploads).size === 20)

  // ── App closed mid-pass: what landed must not be sent again ──────────────
  reset()
  net.hold = true
  await enqueuePhoto({ ...base, uri: shot() })
  await enqueuePhoto({ ...base, uri: shot() })
  const [a, b] = rawQueue()
  const closing = flushQueue()
  await until(() => net.held.length === 1)
  net.held.shift()!()                 // the first upload finishes…
  await until(() => net.held.length === 1 && net.uploads.length === 1)
  const stored = rawQueue()
  ok('…and is out of the stored queue before the next upload ends', stored.length === 1 && stored[0].id === b.id && !stored.some(e => e.id === a.id))
  release()
  await closing

  // ── No signal: the pass stops, nothing spins, nothing is lost ────────────
  reset()
  net.offline = true
  await enqueuePhoto({ ...base, uri: shot() })
  await enqueuePhoto({ ...base, uri: shot() })
  const off1 = flushQueue()
  flushQueue()                         // a second kick while offline
  const rOff = await off1
  ok('offline: both stay queued', rOff.uploaded === 0 && rOff.remaining === 2)
  const [o1, o2] = rawQueue()
  ok('offline: the pass stopped at the first miss (one attempt, no re-run loop)', o1.attempts === 1 && o2.attempts === undefined)
  ok('offline: "waiting", not "failing"', (await pendingStatus()).serverRejected === 0)
  net.offline = false
  const rBack = await flushQueue()
  ok('signal back: both upload', rBack.uploaded === 2 && rawQueue().length === 0)

  // ── A queue entry whose file is gone can't block the photos behind it ────
  reset()
  setRawQueue([{
    id: 'ghost', localUri: `${DIR}ghost.jpg`, fileName: 'T/J1/ghost.jpg', tenant_id: 'T', job_id: 'J1',
    user_id: 'U', photo_type: 'after', caption: null, visible_to_client: true, created_at: 1,
  }])
  await enqueuePhoto({ ...base, uri: shot() })
  const rGhost = await flushQueue()
  ok('missing-file entry dropped and reported', !rawQueue().some(e => e.id === 'ghost') && reported.some(m => m.includes('no longer on the phone')))
  ok('…and the photo behind it uploads', rGhost.uploaded === 1 && rawQueue().length === 0)

  // ── iOS moved the app folder (app update): the photo is still found ──────
  reset()
  files.add(`${DIR}moved.jpg`)
  setRawQueue([{
    id: 'moved', localUri: 'file:///app/OLD/Documents/pending_photos/moved.jpg', fileName: 'T/J1/moved.jpg',
    tenant_id: 'T', job_id: 'J1', user_id: 'U', photo_type: 'after', caption: null, visible_to_client: true, created_at: 1,
  }])
  ok('listed from today\'s folder', (await queuedJobPhotos('J1'))[0]?.localUri === `${DIR}moved.jpg`)
  const rMoved = await flushQueue()
  ok('uploaded from today\'s folder, not dropped', rMoved.uploaded === 1 && net.readFrom[0] === `${DIR}moved.jpg`)

  // ── A photo that keeps timing out goes to the back ───────────────────────
  reset()
  await enqueuePhoto({ ...base, uri: shot() })
  await enqueuePhoto({ ...base, uri: shot() })
  const [big, small] = rawQueue()
  net.slow.add(big.fileName)
  await flushQueue()
  ok('timeout: counted, and the pass stopped (reads as no signal)', rawQueue().find(e => e.id === big.id)?.timeouts === 1 && net.uploads.length === 0)
  await flushQueue()
  ok('next pass: the other photo goes first and lands', net.uploads[0] === small.fileName && !rawQueue().some(e => e.id === small.id))
  ok('…the slow one is still queued, not lost', rawQueue().length === 1 && rawQueue()[0].id === big.id)

  // ── Damage photo flagged for a report that is still in the outbox ────────
  reset()
  net.attachResult = 'no_report'
  await enqueuePhoto({ ...base, uri: shot(), photo_type: 'issue', incident_report_id: 'R1' })
  await flushQueue()
  const [flagged] = rawQueue()
  ok('flagged: saved as a job photo now', net.rows.length === 1 && net.rows[0].photo_type === 'issue')
  ok('flagged: attach waits, row_saved kept', !!flagged && flagged.row_saved === true && flagged.stored === true)
  ok('flagged: not shown twice (server list has it) and not counted as pending',
    (await queuedJobPhotos('J1')).length === 0 && (await pendingStatus('J1')).count === 0)
  net.attachResult = 'ok'
  await flushQueue({ force: true })
  ok('report lands: attached, and no second job_photos row', net.attaches.length === 2 && net.rows.length === 1 && rawQueue().length === 0)

  // ── When it was taken (job_photos.taken_at, 2026-10-12) ──────────────────
  reset()
  const shotAt = Date.parse('2026-10-12T15:04:30Z')
  await enqueuePhoto({ ...base, uri: shot(), taken_at: shotAt })
  await enqueuePhoto({ ...base, uri: shot(), taken_at: null })
  await enqueuePhoto({ ...base, uri: shot() })
  await flushQueue()
  ok('taken_at: sent with the row as ISO, after every other field but the fingerprint',
    net.rows[0]?.taken_at === '2026-10-12T15:04:30.000Z' && Object.keys(net.rows[0]).slice(-2).join() === 'taken_at,photo_sha256')
  ok('…unknown (null, or a caller that says nothing): no taken_at sent', net.rows.length === 3 && !('taken_at' in net.rows[1]) && !('taken_at' in net.rows[2]))
  ok('…the queue time (created_at) is never sent', net.rows.every(r => !('created_at' in r)))

  // An entry queued by the bundle before this one has no taken_at at all.
  reset()
  const legacyUri = shot()
  setRawQueue([{ id: 'J1_old', localUri: legacyUri, fileName: 'T/J1/old.jpg', tenant_id: 'T', job_id: 'J1', user_id: 'U', photo_type: 'after', caption: null, visible_to_client: true, created_at: Date.now() - 60_000 }])
  await flushQueue()
  ok('an entry queued by an older bundle uploads as before, with no taken_at', net.rows.length === 1 && !('taken_at' in net.rows[0]) && rawQueue().length === 0)

  // The bundle can reach phones before the migration reaches the database.
  reset()
  net.noTakenAtColumn = true
  await enqueuePhoto({ ...base, uri: shot(), taken_at: shotAt })
  await flushQueue()
  ok('no taken_at column yet: the photo is still saved, without it, on the same pass',
    net.inserts.length === 2 && 'taken_at' in net.inserts[0] && !('taken_at' in net.inserts[1]) && net.rows.length === 1 && rawQueue().length === 0)

  // ── The file's fingerprint (job_photos.photo_sha256, 2026-10-12) ─────────
  reset()
  await enqueuePhoto({ ...base, uri: shot(), taken_at: shotAt })
  await enqueuePhoto({ ...base, uri: shot() })
  const [fp1, fp2] = rawQueue()
  await flushQueue()
  const sent1 = net.storage.get(fp1.fileName)!.bytes
  ok('photo_sha256: the SHA-256 of the very bytes the upload sent (node:crypto)',
    net.rows[0]?.photo_sha256 === sha256(sent1) && net.rows[1]?.photo_sha256 === sha256(net.storage.get(fp2.fileName)!.bytes))
  ok('…read from the same local file the upload sent, once each', fsReads.length === 2 && fsReads[0] === net.readFrom[0] && fsReads[1] === net.readFrom[1])
  ok('…64 lowercase hex characters (the column\'s CHECK)', net.rows.every(r => /^[0-9a-f]{64}$/.test(r.photo_sha256)))
  ok('body keys: as before, then taken_at, then photo_sha256 last',
    Object.keys(net.rows[0]).join() === 'tenant_id,job_id,user_id,photo_url,photo_type,caption,checklist_item_id,photo_requirement_id,visible_to_client,taken_at,photo_sha256')
  ok('…photo_sha256 last when taken_at is unknown too', Object.keys(net.rows[1]).pop() === 'photo_sha256' && !('taken_at' in net.rows[1]))
  const { photo_sha256: _fp, ...withoutFp } = net.rows[0]
  const grows = JSON.stringify(net.rows[0]).length - JSON.stringify(withoutFp).length
  ok('the request body grows by exactly 82 bytes (,"photo_sha256":"<64 hex>")', grows === 82)

  // Hashed once: a retry sends the hash it kept.
  reset()
  net.offline = true
  await enqueuePhoto({ ...base, uri: shot() })
  await flushQueue()
  const [kept] = rawQueue()
  ok('offline: the fingerprint is worked out once and kept on the queue entry', /^[0-9a-f]{64}$/.test(kept?.sha256) && fsReads.length === 1)
  await flushQueue()
  ok('…a second offline pass doesn\'t hash it again', fsReads.length === 1)
  net.offline = false
  await flushQueue()
  ok('signal back: saved with the kept hash, no third read', net.rows[0]?.photo_sha256 === kept.sha256 && fsReads.length === 1 && rawQueue().length === 0)
  ok('…and the kept hash is the stored file\'s', kept.sha256 === sha256(net.storage.get(kept.fileName)!.bytes))

  // An entry an older bundle already stored, row still owed: hashed from the
  // local file, which stays on the phone until the row is written.
  reset()
  const oldUri = shot()
  const oldBytes = bytesOf(oldUri)
  net.storage.set('T/J1/stored.jpg', { owner: 'A', bytes: oldBytes })
  setRawQueue([{ id: 'J1_stored', localUri: oldUri, fileName: 'T/J1/stored.jpg', tenant_id: 'T', job_id: 'J1', user_id: 'U', photo_type: 'after', caption: null, visible_to_client: true, created_at: 1, stored: true }])
  await flushQueue()
  ok('stored by an older bundle: no re-upload, row saved with the local file\'s hash',
    net.uploads.length === 0 && net.rows[0]?.photo_sha256 === sha256(oldBytes) && rawQueue().length === 0)
  ok('…after looking for its row first (an older bundle\'s insert may have landed)', net.selects.length === 1 && net.inserts.length === 1)

  // The file can't be read: the photo is saved anyway, without a fingerprint.
  reset()
  await enqueuePhoto({ ...base, uri: shot() })
  unreadable.add(rawQueue()[0].localUri)
  await flushQueue()
  ok('unreadable file: the row is saved without photo_sha256, same pass', net.rows.length === 1 && !('photo_sha256' in net.rows[0]) && rawQueue().length === 0)
  ok('…and it is reported', reported.some(m => m.includes('could not fingerprint')))

  // …and when the row then fails, a retry doesn't try to hash it again.
  reset()
  await enqueuePhoto({ ...base, uri: shot() })
  unreadable.add(rawQueue()[0].localUri)
  net.noTakenAtColumn = true; net.noSha256Column = true
  net.offline = true
  await flushQueue()
  ok('a fingerprint that failed is kept as null, not retried every pass', rawQueue()[0]?.sha256 === null && fsReads.length === 1)
  net.offline = false
  await flushQueue()
  ok('…and the photo still saves without one', net.rows.length === 1 && fsReads.length === 1 && rawQueue().length === 0)

  // A photo taken inside the incident form only joins its report: no hash.
  reset()
  files.add(`${DIR}incident.jpg`)
  setRawQueue([{ id: 'J1_inc', localUri: `${DIR}incident.jpg`, fileName: 'T/J1/incident_1.jpg', tenant_id: 'T', job_id: 'J1', user_id: 'U', photo_type: 'damage', caption: null, visible_to_client: false, incident_report_id: 'R2', created_at: 1 }])
  await flushQueue()
  ok('incident-form photo: attached, no job_photos row, never hashed', net.attaches.length === 1 && net.rows.length === 0 && fsReads.length === 0)

  // ── A database without photo_sha256 (PGRST204) ───────────────────────────
  reset()
  net.noSha256Column = true
  await enqueuePhoto({ ...base, uri: shot(), taken_at: shotAt })
  await flushQueue()
  ok('no photo_sha256 column: saved without it, keeping taken_at, on the same pass',
    net.inserts.length === 2 && 'photo_sha256' in net.inserts[0] && !('photo_sha256' in net.inserts[1]) &&
    net.rows.length === 1 && net.rows[0].taken_at === '2026-10-12T15:04:30.000Z' && rawQueue().length === 0)

  reset()
  net.noSha256Column = true; net.noTakenAtColumn = true
  await enqueuePhoto({ ...base, uri: shot(), taken_at: shotAt })
  await flushQueue()
  ok('neither new column: three tries, one row, the photo saved without both',
    net.inserts.length === 3 && net.rows.length === 1 && !('photo_sha256' in net.rows[0]) && !('taken_at' in net.rows[0]) && rawQueue().length === 0)

  // ── A Check first line's photo (job_photos.check_first_line_id, 2026-10-15) ─
  // Sent only on such a photo: every other row is exactly what it was.
  reset()
  await enqueuePhoto({ ...base, uri: shot(), taken_at: shotAt })
  ok('an ordinary photo: no check_first_line_id in its queue entry', rawQueue().length === 1 && !('check_first_line_id' in rawQueue()[0]))
  await flushQueue()
  ok('…nor in its row: the same columns, in the same order, as before',
    JSON.stringify(Object.keys(net.rows[0])) === JSON.stringify(['tenant_id', 'job_id', 'user_id', 'photo_url', 'photo_type', 'caption',
      'checklist_item_id', 'photo_requirement_id', 'visible_to_client', 'taken_at', 'photo_sha256']))

  reset()
  await enqueuePhoto({ ...base, uri: shot(), taken_at: shotAt, caption: 'Spa photo', check_first_line_id: 'L-spa' })
  ok('a Check first photo is listed with its line while it waits', (await queuedJobPhotos('J1'))[0]?.check_first_line_id === 'L-spa')
  await flushQueue()
  ok('…and its row carries the line, after the columns every row has, the fingerprint still last',
    net.rows.length === 1 && net.rows[0].check_first_line_id === 'L-spa' && net.rows[0].photo_type === 'after' &&
    Object.keys(net.rows[0]).indexOf('check_first_line_id') === Object.keys(net.rows[0]).indexOf('visible_to_client') + 1 &&
    Object.keys(net.rows[0]).pop() === 'photo_sha256' && rawQueue().length === 0)

  for (const how of ['PGRST204', '42703'] as const) {
    reset()
    net.noCheckFirstColumn = how
    await enqueuePhoto({ ...base, uri: shot(), taken_at: shotAt, caption: 'Spa photo', check_first_line_id: 'L-spa' })
    await flushQueue()
    ok(`no check_first_line_id column (${how}): tried once more without it, saved with everything else`,
      net.inserts.length === 2 && 'check_first_line_id' in net.inserts[0] && !('check_first_line_id' in net.inserts[1]) &&
      net.rows.length === 1 && net.rows[0].taken_at === '2026-10-12T15:04:30.000Z' && !!net.rows[0].photo_sha256 && rawQueue().length === 0)
  }

  // ── Shared phone: storage refuses the retry, but the file is there ───────
  // Crew A's upload lands, the answer is lost, A signs out, B signs in. Only
  // the uploader may write over a job photo (rinse-base-app #1391), so B's
  // retry is refused every time.
  reset()
  await enqueuePhoto({ ...base, uri: shot() })
  const [shared] = rawQueue()
  net.loseAnswer.add(shared.fileName)
  await flushQueue()
  ok('A: the file reached storage but the phone never heard back', net.storage.get(shared.fileName)?.owner === 'A' && rawQueue()[0]?.stored === undefined)
  net.token = 'B'
  const rShared = await flushQueue()
  ok('B: refused (4xx), but the file is there: marked stored and the row is written',
    rShared.uploaded === 1 && net.rows.length === 1 && rawQueue().length === 0 && net.heads.length === 1 && net.heads[0] === shared.fileName)
  ok('…A\'s file is untouched, and the row carries its hash', net.storage.get(shared.fileName)?.owner === 'A' &&
    net.rows[0].photo_sha256 === sha256(net.storage.get(shared.fileName)!.bytes))
  ok('…a file already in storage: its row looked for before one is written', net.selects.length === 1 && net.inserts.length === 1)

  // The same crew member's retry after a lost answer may overwrite: no HEAD.
  reset()
  await enqueuePhoto({ ...base, uri: shot() })
  net.loseAnswer.add(rawQueue()[0].fileName)
  await flushQueue()
  await flushQueue()
  ok('same login retrying: the overwrite is allowed, nothing to ask', net.rows.length === 1 && net.heads.length === 0 && rawQueue().length === 0)

  // Refused and NOT there: still a server rejection, backed off, not lost.
  reset()
  net.refuseNew = true
  await enqueuePhoto({ ...base, uri: shot() })
  await flushQueue()
  const [refused] = rawQueue()
  ok('refused and not in storage: kept, failing, backing off, no row',
    refused?.lastErrorKind === 'server' && !refused.stored && (refused.nextAttemptAt ?? 0) > Date.now() && net.rows.length === 0 && net.heads.length === 1)
  ok('…the reason is storage\'s', /row-level security/.test(refused?.lastError ?? '') && (await pendingStatus('J1')).serverRejected === 1)

  // Refused, and the check gets no answer: not assumed stored.
  reset()
  await enqueuePhoto({ ...base, uri: shot() })
  net.loseAnswer.add(rawQueue()[0].fileName)
  await flushQueue()
  net.token = 'B'; net.headFails = true
  await flushQueue()
  const [unsure] = rawQueue()
  ok('refused and the check unanswered: kept as a server rejection, not marked stored', unsure?.lastErrorKind === 'server' && !unsure.stored && net.rows.length === 0)
  net.headFails = false
  await flushQueue({ force: true })
  ok('…the next try finds it and writes the row', net.rows.length === 1 && rawQueue().length === 0)

  // ── Saved once: the row's answer lost ────────────────────────────────────
  // The row lands but the phone never hears back. The next try must neither
  // send the file again (a new storage version, which the web's check reads
  // as "re-sent") nor write a second row (4 photos on prod, 2026-10-12).
  reset()
  await enqueuePhoto({ ...base, uri: shot() })
  const [lost] = rawQueue()
  net.loseInsertAnswer = true
  await flushQueue()
  ok('row answer lost: the row is there, the entry kept as stored', net.rows.length === 1 && rawQueue()[0]?.stored === true)
  const rLost = await flushQueue()
  ok('…the next try finds the row: 1 upload, 1 row, entry gone',
    rLost.uploaded === 1 && net.attempts.length === 1 && net.uploads.length === 1 &&
    net.inserts.length === 1 && net.rows.length === 1 && rawQueue().length === 0)
  ok('…looked up by its job and URL', net.selects.length === 1 && net.selects[0].job_id === 'J1' &&
    net.selects[0].photo_url === `https://cdn.test/job-photos/${lost.fileName}`)
  ok('…and its local copy deleted', !files.has(lost.localUri))

  // ── Saved once: the app closed after the row, before the pass took it out ─
  reset()
  await enqueuePhoto({ ...base, uri: shot() })
  const [killed] = rawQueue()
  net.holdInsert = true
  const closed = flushQueue()
  await until(() => net.held.length === 1)       // the row is written; its answer hangs
  ok('the stored queue says "stored" before the row is written', rawQueue()[0]?.stored === true && net.rows.length === 1)
  const reopened = reopenApp()
  const rReopen = await reopened.flushQueue()
  ok('app reopened: 1 upload, 1 row, entry gone',
    rReopen.uploaded === 1 && net.attempts.length === 1 && net.uploads.length === 1 &&
    net.inserts.length === 1 && net.rows.length === 1 && rawQueue().length === 0)
  ok('…and its local copy deleted', !files.has(killed.localUri))
  // A closed app's pass never comes back; let this one end before going on.
  release()
  await closed

  // The lookup fails: no row is written blind.
  reset()
  await enqueuePhoto({ ...base, uri: shot() })
  net.loseInsertAnswer = true
  await flushQueue()
  net.selectFails = true
  await flushQueue()
  ok('lookup refused: no second row, the photo kept (failing, not lost)',
    net.inserts.length === 1 && net.rows.length === 1 && rawQueue()[0]?.lastErrorKind === 'server' && rawQueue()[0]?.stored === true)
  net.selectFails = false
  await flushQueue({ force: true })
  ok('…the next try finds the row: 1 upload, 1 row', net.attempts.length === 1 && net.rows.length === 1 && rawQueue().length === 0)

  // ── Each photo's small copy goes up beside it, before its row ───────────
  // (lib/photoThumbnail on a phone; a stand-in here that writes a file.)
  const made: string[] = []
  const discarded: string[] = []
  let makeNone = false
  let makeSlowly = false
  setThumbnailMaker({
    async make(localUri) {
      made.push(localUri)
      if (makeNone) return null
      const t = `file:///app/NEW/Library/Caches/ImageManipulator/${made.length}.jpg`
      if (makeSlowly) await settle(400)
      files.add(t)
      fileBytes.set(t, new Uint8Array([0xff, 0xd8, made.length]))
      return t
    },
    async discard(uri) { discarded.push(uri); files.delete(uri) },
  })
  // Rows written when each small copy reached the server.
  let rowsAtCopy: number[] = []
  ;(globalThis as any).fetch = (url: string, init: any) => {
    if (url.includes('/thumbs/') && init?.method !== 'HEAD') rowsAtCopy.push(net.rows.length)
    return fetchMock(url, init)
  }
  const resetCopies = () => { made.length = 0; discarded.length = 0; makeNone = false; makeSlowly = false; rowsAtCopy = [] }

  reset(); resetCopies()
  await enqueuePhoto({ ...base, uri: shot() })
  const [withCopy] = rawQueue()
  const copyName = thumbStorageName(withCopy.fileName)
  const rCopy = await flushQueue()
  ok('the copy is named beside the photo: <tenant>/<job>/thumbs/<file>',
    copyName === `T/J1/thumbs/${withCopy.fileName.split('/')[2]}`)
  ok('…and goes up right after the photo', net.uploads.length === 2 && net.uploads[0] === withCopy.fileName && net.uploads[1] === copyName)
  ok('…made from the photo on the phone', made.length === 1 && made[0] === withCopy.localUri)
  ok('…before the photo\'s row is written (nobody sees the photo before its copy)', rowsAtCopy.length === 1 && rowsAtCopy[0] === 0 && net.rows.length === 1)
  ok('…its file deleted from the phone afterwards', discarded.length === 1 && !files.has(discarded[0]))
  ok('…and the photo counts once: 1 uploaded, 1 row, entry gone, photo file deleted',
    rCopy.uploaded === 1 && net.inserts.length === 1 && rawQueue().length === 0 && !files.has(withCopy.localUri))
  ok('…the row is the photo\'s, not the copy\'s', net.rows[0].photo_url === `https://cdn.test/job-photos/${withCopy.fileName}`)

  // A build without the resizer (or a photo it can't read): just the photo.
  reset(); resetCopies(); makeNone = true
  await enqueuePhoto({ ...base, uri: shot() })
  await flushQueue()
  ok('no copy made: one upload, one row, as before', made.length === 1 && net.uploads.length === 1 && net.rows.length === 1 && rawQueue().length === 0)

  // No signal: no copy is made for a photo that didn't go.
  reset(); resetCopies(); net.offline = true
  await enqueuePhoto({ ...base, uri: shot() })
  await flushQueue()
  ok('no signal: no copy made for a photo still waiting', made.length === 0 && rawQueue().length === 1)
  net.offline = false
  await flushQueue()
  ok('…signal back: photo, then its copy, then the row', made.length === 1 && net.uploads.length === 2 && net.rows.length === 1 && rawQueue().length === 0)

  // The row's answer was lost: the next try doesn't make or send the copy again.
  reset(); resetCopies()
  await enqueuePhoto({ ...base, uri: shot() })
  net.loseInsertAnswer = true
  await flushQueue()
  await flushQueue()
  ok('row answer lost: one copy made and sent, one row', made.length === 1 && net.uploads.length === 2 && net.rows.length === 1 && rawQueue().length === 0)

  // Storage refuses the copy: the photo is saved anyway; told once a run.
  reset(); resetCopies()
  await enqueuePhoto({ ...base, uri: shot() })
  await enqueuePhoto({ ...base, uri: shot() })
  for (const e of rawQueue()) net.storage.set(thumbStorageName(e.fileName)!, { owner: 'B', bytes: new Uint8Array([1]) })
  const rRefused = await flushQueue()
  ok('copy refused: both photos saved, entries gone', rRefused.uploaded === 2 && net.rows.length === 2 && rawQueue().length === 0)
  ok('…the refusal told once, naming the copy', reported.length === 1 && /small copy/.test(reported[0]))
  ok('…and the copies\' files deleted', discarded.length === 2 && discarded.every(u => !files.has(u)))

  // The copy hangs: the photo's row waits only the copy's short limit.
  reset(); resetCopies()
  await enqueuePhoto({ ...base, uri: shot() })
  net.slow.add(thumbStorageName(rawQueue()[0].fileName)!)
  const tHang = Date.now()
  await flushQueue()
  ok('copy hangs: the photo is saved after the copy\'s limit, entry gone',
    net.rows.length === 1 && rawQueue().length === 0 && Date.now() - tHang < 2000)
  ok('…its file deleted', discarded.length === 1 && !files.has(discarded[0]))

  // Making the copy takes too long: the row doesn't wait for it, and the
  // copy that comes late is deleted unsent.
  reset(); resetCopies(); makeSlowly = true
  await enqueuePhoto({ ...base, uri: shot() })
  await flushQueue()
  ok('copy slow to make: the photo saved without waiting for it', net.rows.length === 1 && net.uploads.length === 1 && rawQueue().length === 0)
  await until(() => discarded.length === 1)
  ok('…the late copy deleted, never sent', !files.has(discarded[0]) && net.attempts.every(n => !n.includes('/thumbs/')))

  // Someone else's file already at the photo's name (a shared phone): no copy
  // from this login, which may not write over theirs.
  reset(); resetCopies()
  await enqueuePhoto({ ...base, uri: shot() })
  net.storage.set(rawQueue()[0].fileName, { owner: 'B', bytes: new Uint8Array([1]) })
  await flushQueue()
  ok('photo already there from another login: row written, no copy made', net.rows.length === 1 && made.length === 0 && rawQueue().length === 0)

  setThumbnailMaker(null)
  ;(globalThis as any).fetch = fetchMock

  // ── Previews ask for the stored copy first (lib/thumbUrl) ────────────────
  const pub = 'https://x.supabase.co/storage/v1/object/public/job-photos/'
  ok('a job photo\'s copy is in its job folder\'s thumbs/',
    storedThumbUrl(`${pub}T/J1/1_2.jpg`) === `${pub}T/J1/thumbs/1_2.jpg`)
  ok('…a query string is dropped', storedThumbUrl(`${pub}T/J1/1_2.jpg?t=5`) === `${pub}T/J1/thumbs/1_2.jpg`)
  ok('property, chat, job-rooted and copy names have none', [
    `${pub}T/properties/H/cover.jpg`, `${pub}T/chat/C/a.jpg`, `${pub}J1/a.jpg`, `${pub}T/J1/thumbs/a.jpg`,
    'https://x.supabase.co/storage/v1/object/public/avatars/U/avatar.jpg', 'file:///phone/a.jpg',
  ].every(u => storedThumbUrl(u) === null))
  const order = thumbSources(`${pub}T/J1/1_2.jpg`, null, 34)
  ok('a stored shot tries: its copy, Storage\'s resized copy, the photo', order.length === 3 &&
    order[0] === `${pub}T/J1/thumbs/1_2.jpg` && order[1].includes('/render/image/public/job-photos/T/J1/1_2.jpg?width=102') && order[2] === `${pub}T/J1/1_2.jpg`)
  const onPhone = thumbSources('file:///phone/a.jpg', `${pub}T/J1/1_2.jpg`, 26)
  ok('a shot still on the phone tries the file, then the stored photo\'s copy first',
    onPhone[0] === 'file:///phone/a.jpg' && onPhone[1] === `${pub}T/J1/thumbs/1_2.jpg` && onPhone.length === 4)

  finished = true
  if (failures) { console.error(`\n${failures} assertion(s) failed`); process.exit(1) }
  console.log('\nAll photo-queue invariants hold.')
})().catch(e => { console.error(e); process.exit(1) })
