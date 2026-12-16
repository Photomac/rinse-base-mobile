// The phone's own small copy of a job photo. lib/photoQueue makes one right
// after a photo uploads and stores it beside the photo (lib/thumbUrl,
// thumbStorageName), so a room's previews load it instead of asking Storage to
// resize the photo, which Supabase bills per distinct photo per billing cycle
// ($100 for Nov 10 – Dec 10 2026, almost all of it these previews).
//
// expo-image-manipulator is a native module. A build without it (1.1.7 and
// older) gets null from make(): no copy is made and the previews fall back to
// Storage's resizing, as before. It is required only once the native module is
// known to be there, so this file never breaks a build an update reaches.
//
// Handed to the queue by App.tsx (setThumbnailMaker) rather than imported by
// it: the queue's Node tests bundle it without Expo's native code.
import { requireOptionalNativeModule } from 'expo'
import * as FileSystem from 'expo-file-system/legacy'
import type { ThumbnailMaker } from './photoQueue'

/** The copy's short side in pixels: the largest preview is 76 pt
 *  (ArrivalPrepCard) on a 3x screen. About 15 KB as a JPEG. */
export const THUMB_SHORT_SIDE = 240
const QUALITY = 0.7

type Releasable = { release(): void } | null

export const photoThumbnails: ThumbnailMaker = {
  /** A small JPEG of the photo at localUri, in the cache folder; null when
   *  this build has no resizer or the photo can't be read. Never throws. */
  async make(localUri: string): Promise<string | null> {
    if (!requireOptionalNativeModule('ExpoImageManipulator')) return null
    const held: Releasable[] = []
    try {
      const { ImageManipulator, SaveFormat } = require('expo-image-manipulator') as typeof import('expo-image-manipulator')
      const read = ImageManipulator.manipulate(localUri)
      held.push(read)
      const full = await read.renderAsync()
      held.push(full)
      // The short side sets the size: the previews are squares cut from the
      // middle (resizeMode cover). A photo already that small is only re-saved.
      const shrink = ImageManipulator.manipulate(full)
      held.push(shrink)
      if (Math.min(full.width, full.height) > THUMB_SHORT_SIDE) {
        shrink.resize(full.height >= full.width ? { width: THUMB_SHORT_SIDE } : { height: THUMB_SHORT_SIDE })
      }
      const small = await shrink.renderAsync()
      held.push(small)
      const saved = await small.saveAsync({ compress: QUALITY, format: SaveFormat.JPEG })
      return saved.uri
    } catch {
      return null
    } finally {
      // The full-size image is a large native bitmap: let it go now rather
      // than when the JS garbage collector gets to it.
      for (const o of held.reverse()) { try { o?.release() } catch { /* already gone */ } }
    }
  },

  async discard(uri: string): Promise<void> {
    try { await FileSystem.deleteAsync(uri, { idempotent: true }) } catch { /* ignore */ }
  },
}
