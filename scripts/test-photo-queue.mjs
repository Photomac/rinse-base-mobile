#!/usr/bin/env node
// Runs the photo-queue scenario test (src/lib/__tests__/photoQueue.scenario.ts)
// against the REAL src/lib/photoQueue.ts with its imports (AsyncStorage,
// expo-file-system, supabase, errorReporter) rewritten to the test mocks, and
// the real src/lib/sha256.ts and src/lib/thumbUrl.ts beside it (the
// fingerprint is checked against node:crypto). Same zero-dependency approach
// as scripts/test-outbox.mjs. The 240 s upload timeout is shortened to 50 ms,
// and the small copy's 20 s to 200 ms, so the timeout cases run in real time.
//
// Usage: node scripts/test-photo-queue.mjs
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, cpSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = mkdtempSync(join(tmpdir(), 'photo-queue-test-'))

function rewrite(src, from, to) {
  if (!src.includes(from)) throw new Error(`test-photo-queue: expected to find ${JSON.stringify(from)} in photoQueue.ts`)
  return src.replace(from, to)
}

try {
  let queue = readFileSync(join(repo, 'src/lib/photoQueue.ts'), 'utf8')
  queue = rewrite(queue, `import AsyncStorage from '@react-native-async-storage/async-storage'`, `import { AsyncStorage } from './photoQueue.mocks'`)
  queue = rewrite(queue, `import * as FileSystem from 'expo-file-system/legacy'`, `import { FileSystem } from './photoQueue.mocks'`)
  queue = rewrite(queue, `from './supabase'`, `from './photoQueue.mocks'`)
  queue = rewrite(queue, `from './errorReporter'`, `from './photoQueue.mocks'`)
  queue = rewrite(queue, `const UPLOAD_TIMEOUT_MS = 240_000`, `const UPLOAD_TIMEOUT_MS = 50`)
  queue = rewrite(queue, `const THUMB_TIMEOUT_MS = 20_000`, `const THUMB_TIMEOUT_MS = 200`)
  writeFileSync(join(work, 'photoQueue.ts'), queue)
  cpSync(join(repo, 'src/lib/__tests__/photoQueue.mocks.ts'), join(work, 'photoQueue.mocks.ts'))
  cpSync(join(repo, 'src/lib/sha256.ts'), join(work, 'sha256.ts'))
  // No imports: as is.
  cpSync(join(repo, 'src/lib/photosOnTheWay.ts'), join(work, 'photosOnTheWay.ts'))
  cpSync(join(repo, 'src/lib/thumbUrl.ts'), join(work, 'thumbUrl.ts'))
  const scenario = readFileSync(join(repo, 'src/lib/__tests__/photoQueue.scenario.ts'), 'utf8')
    .replaceAll(`'../photoQueue'`, `'./photoQueue'`)
    .replaceAll(`'../thumbUrl'`, `'./thumbUrl'`)
  writeFileSync(join(work, 'scenario.ts'), scenario)

  execSync('npx --yes esbuild photoQueue.ts photoQueue.mocks.ts sha256.ts photosOnTheWay.ts thumbUrl.ts scenario.ts --format=cjs --platform=node --outdir=out', {
    cwd: work, stdio: ['ignore', 'ignore', 'inherit'],
  })
  execSync('node out/scenario.js', { cwd: work, stdio: 'inherit' })
} finally {
  rmSync(work, { recursive: true, force: true })
}
