// A small copy of a stored photo, for a thumbnail. Job photos are full-size
// camera files (~2.3 MB at Celebrity Clean, ~65 a clean): a room's 34 px
// previews loaded every one of them whole, and on a weak bar they sat as gray
// squares ("doesn't load in", 2026-10-23). Storage's image transformation
// endpoint (render/image) sends a few KB instead. Same rule as the web's
// thumbUrl (rinsebase-app src/components/dashboard/ui.tsx).
//
// Cost: Supabase bills each distinct photo it transforms in a billing cycle
// ($5 per 1,000 past the plan's 100), however many times it is asked for. That
// came to $100 for Nov 10 – Dec 10 2026 (19,239 photos, almost all of them
// these previews) and was growing with the photos crews take. So the app now
// makes its own small copy of each job photo right after it uploads
// (lib/photoThumbnail, sent by lib/photoQueue) and stores it beside the photo:
// a preview asks for that copy first and only falls back to Storage's
// transformation for a photo without one (taken before, or on a build without
// the resizer).

/** The folder, beside a job photo, that holds its small copy. */
const THUMBS = 'thumbs'
const PUBLIC_JOB_PHOTOS = '/storage/v1/object/public/job-photos/'

/** The storage name (in job-photos) of a job photo's small copy:
 *  `<tenant>/<job>/<file>.jpg` → `<tenant>/<job>/thumbs/<file>.jpg`. Null for
 *  any other name: property photos (`<tenant>/properties/<home>/…`), chat
 *  photos (`<tenant>/chat/…`), older job-rooted names (`<job>/<file>`) and a
 *  small copy itself have none. */
export function thumbStorageName(fileName: string): string | null {
  const m = /^([^/]+)\/([^/]+)\/([^/]+\.jpg)$/i.exec(fileName)
  return m ? `${m[1]}/${m[2]}/${THUMBS}/${m[3]}` : null
}

/** The public URL of the small copy the crew app stored beside a job photo
 *  (thumbStorageName), or null for any other link. A photo taken before the
 *  copies, or on a build without the resizer, has none: the URL then answers
 *  404 and the preview moves on to the next source (components/ShotThumb). */
export function storedThumbUrl(url: string): string | null {
  const at = url.indexOf(PUBLIC_JOB_PHOTOS)
  if (at < 0) return null
  const start = at + PUBLIC_JOB_PHOTOS.length
  const end = url.slice(start).search(/[?#]/)
  const thumb = thumbStorageName(end < 0 ? url.slice(start) : url.slice(start, start + end))
  return thumb ? url.slice(0, start) + thumb : null
}

/** A `px`-square thumbnail URL for a public storage photo. Anything else (a
 *  file on the phone, another host) comes back unchanged. */
export function thumbUrl(url: string, px: number): string {
  if (!url.includes('/storage/v1/object/public/')) return url
  const size = Math.round(px * 3) // 3x screens
  return url.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/')
    + `${url.includes('?') ? '&' : '?'}width=${size}&height=${size}&resize=cover`
}

/** What a thumbnail tries, in order: the stored small copy, Storage's
 *  resized copy, the photo itself, then the same three for the fallback
 *  (components/ShotThumb). */
export function thumbSources(uri: string, fallback: string | null, px: number): string[] {
  const of = (u: string) => [storedThumbUrl(u), thumbUrl(u, px), u]
  const all = [...of(uri), ...(fallback ? of(fallback) : [])].filter((u): u is string => !!u)
  return all.filter((u, i) => all.indexOf(u) === i)
}
