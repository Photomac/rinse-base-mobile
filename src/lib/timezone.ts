// src/lib/timezone.ts
// Tenant-aware date/time formatting for the crew app.
//
// WHY THIS EXISTS: every screen used to call
//   new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
// with no `timeZone`, so a job rendered in the PHONE's timezone while the web
// app rendered the same row in the TENANT's timezone (src/lib/timezone.ts in
// the web repo). Same clean, two answers: an owner in Chicago read "11:00 AM"
// while the crew's phone in Lisbon read "5:00 PM". Verified on the Isiscare
// tenant 2026-09-04. It bites any owner and crew in different zones, not just
// non-US ones — a US owner with a crew member travelling is enough.
//
// RULE: anything that is a business wall-clock time — when a clean starts, when
// someone clocked in, which calendar day a job belongs to — goes through here.
// Things that are genuinely about the reader's own moment (chat timestamps) do
// not, and are deliberately left on device-local.

// The tenant's IANA zone, set once from the profile load in App.tsx and reused
// by every screen. Null until the tenant row lands (first paint, or a cold
// start with no signal and no cached profile).
let _tenantTz: string | null = null

/** The phone's own zone. This is what every call site used before, so it is
 *  the fallback whenever the tenant zone is unknown or unusable — the change
 *  can then never render worse than what shipped. */
export function deviceTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

// Hermes is built with Intl on both platforms, but the `timeZone` option is the
// part that depends on the ICU data actually being linked in — and a build that
// lacks it does not fail loudly, it either throws RangeError or silently ignores
// the zone. Probe once with an instant whose answer we know: 2021-01-01T00:00Z
// is 19:00 the previous day in New York. If the runtime can't do that, every
// helper here quietly falls back to device-local, i.e. today's behaviour.
let _ianaOk: boolean | null = null
export function supportsIanaZones(): boolean {
  if (_ianaOk !== null) return _ianaOk
  try {
    const probe = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23',
    }).format(new Date('2021-01-01T00:00:00Z'))
    _ianaOk = probe.indexOf('19') !== -1
  } catch {
    _ianaOk = false
  }
  return _ianaOk
}

/** Set the tenant zone. Called from App.tsx on profile load — including the
 *  cached-profile path, so an offline crew member still gets tenant time. */
export function setCurrentTz(tz: string | null | undefined) {
  _tenantTz = tz && tz.trim() ? tz.trim() : null
}

/** The zone every helper renders in. */
export function getCurrentTz(): string {
  if (_tenantTz && supportsIanaZones()) return _tenantTz
  return deviceTz()
}

// A clean's own clock. A company with tenants.multi_market_enabled on times each
// clean on its property's zone (server: _shared/property-clock.ts, web:
// src/lib/timezone.ts). With it off there is one clock, and every helper below
// answers exactly what it always did, with no zone name.
//
// Pass the job's client_addresses row, and select `timezone` in that embed: a row
// without it (a copy saved before this shipped, say) reads as the company clock.
type HasClock = { timezone?: string | null } | null | undefined

let _multiMarket = false

/** Set whether this company's properties keep their own clocks. Called beside setCurrentTz. */
export function setMultiMarket(on: boolean | null | undefined) {
  _multiMarket = on === true
  if (!_multiMarket) _dayClocks.clear()
}

/** The zone for a property's cleans: its own with the switch on, else the company's. */
export function clockOf(address: HasClock): string {
  const own = address?.timezone?.trim()
  if (!_multiMarket || !own || !supportsIanaZones()) return getCurrentTz()
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: own })
    return own
  } catch {
    return getCurrentTz()
  }
}

// When a time names its zone. A crew member who crosses a zone line reads two
// clocks in one day, and a bare "10:00 AM" beside "10:30 AM EST" leaves them to
// guess that the first is Central (Five Star, 2026-11-02). So with the switch on,
// a time names its zone when its clock reads differently, at that moment, from
// any of: the company's, the phone's, or another clean that day. One clock all
// round reads as it always has.

/** Do two zones read the same time at this moment? By the wall clock, not the
 *  name: America/Detroit and America/New_York always do; America/Phoenix and
 *  America/Denver do in winter. An unknown zone matches nothing. */
export function sameClock(a: string, b: string, at: Date): boolean {
  if (a === b) return true
  try {
    return tzOffsetMs(at, a) === tzOffsetMs(at, b)
  } catch {
    return false
  }
}

/** Each day's clocks, by company day: what a list passes to name its times. */
export type DayClocks = Map<string, string[]>
type CleanRow = { scheduled_start?: string | null; status?: string | null; client_addresses?: HasClock }

/** The clocks of these cleans, day by day. A cancelled one isn't happening. */
export function dayClocksOf(rows: CleanRow[] | null | undefined): DayClocks {
  const days: DayClocks = new Map()
  if (!_multiMarket) return days
  for (const row of rows ?? []) {
    if (row.status === 'cancelled') continue
    const day = dayKey(row.scheduled_start)
    if (!day) continue
    const clock = clockOf(row.client_addresses)
    const clocks = days.get(day)
    if (!clocks) days.set(day, [clock])
    else if (!clocks.includes(clock)) clocks.push(clock)
  }
  return days
}

// This person's days, as Home, Schedule and My Week last read them, so a job's own
// screen and an alert name a clean the way its list did without being handed
// the list. Its days fill as those screens load; a day not read yet has only the
// company's and the phone's clocks to go on.
const _dayClocks: DayClocks = new Map()

/** Remember the clocks of the days these cleans fall on. */
export function noteDayCleans(rows: CleanRow[] | null | undefined) {
  dayClocksOf(rows).forEach((clocks, day) => _dayClocks.set(day, clocks))
}

/** The zone's short name ('EST') when this time should say which clock it's on,
 *  else ''. Pass `days` for a list that isn't this person's own day, like a board. */
export function zoneTag(address: HasClock, at: Date | string | null | undefined, days?: DayClocks): string {
  const d = toDate(at)
  if (!d || !_multiMarket) return ''
  const clock = clockOf(address)
  const differs = (other: string) => !sameClock(clock, other, d)
  if (!differs(getCurrentTz()) && !differs(deviceTz())) {
    const day = dayKey(d)
    if (!_dayClocks.get(day)?.some(differs) && !days?.get(day)?.some(differs)) return ''
  }
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: clock, timeZoneName: 'short' })
      .formatToParts(d).find(p => p.type === 'timeZoneName')?.value ?? ''
  } catch {
    return ''
  }
}

/** A time at this property, with no zone name, for a range or a sentence that names it once. */
function timeOnClock(d: Date, clock: string, locale: string): string {
  try {
    return d.toLocaleTimeString(locale, { timeZone: clock, hour: 'numeric', minute: '2-digit' })
  } catch {
    return d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  }
}

/** A clean's time with no zone name, for a cell too narrow to hold both: pair it with zoneTag. */
export function fmtClockAt(input: Date | string | null | undefined, address: HasClock, locale = 'en-US'): string {
  const d = toDate(input)
  return d ? timeOnClock(d, clockOf(address), locale) : ''
}

/** A clean's time on its property's clock: '11:00 AM', or '11:00 AM EST' when zoneTag says to name it. */
export function fmtTimeAt(input: Date | string | null | undefined, address: HasClock, locale = 'en-US', days?: DayClocks): string {
  const d = toDate(input)
  if (!d) return ''
  const time = timeOnClock(d, clockOf(address), locale)
  const tag = zoneTag(address, d, days)
  return tag ? `${time} ${tag}` : time
}

/**
 * A guest's checkout or check-in on a clean's screen: '10:00 AM' when it is on
 * the clean's own day, 'Sun, Dec 27 · 10:00 AM' when it isn't. A clean moved to
 * the day after checkout read "Guest checkout: 10:00 AM", as if the guest were
 * leaving that morning, so crew waited on an empty home (Busy Bees, 2026-12-26).
 */
export function fmtStayTimeAt(
  input: Date | string | null | undefined,
  cleanStart: Date | string | null | undefined,
  address: HasClock,
  locale = 'en-US',
): string {
  const time = fmtTimeAt(input, address, locale)
  const clock = clockOf(address)
  const day = dayKey(input, clock)
  const cleanDay = dayKey(cleanStart, clock)
  if (!time || !cleanDay || day === cleanDay) return time
  // `day` is already the property's own date: date-only, so no zone shifts it.
  return `${fmtDate(day, locale, { weekday: 'short' })} · ${time}`
}

/** A clean's start and end on its property's clock, naming the zone once: '11:00 AM – 2:00 PM EST'. */
export function fmtTimeRangeAt(
  start: Date | string | null | undefined,
  end: Date | string | null | undefined,
  address: HasClock,
  locale = 'en-US',
  days?: DayClocks,
): string {
  const s = toDate(start)
  const e = toDate(end)
  const clock = clockOf(address)
  const range = `${s ? timeOnClock(s, clock, locale) : ''} – ${e ? timeOnClock(e, clock, locale) : ''}`
  const tag = zoneTag(address, s, days)
  return tag ? `${range} ${tag}` : range
}

/** True when we are rendering the tenant's zone and it differs from the
 *  phone's — the case worth telling the crew about on a job screen. */
export function isForeignTz(): boolean {
  if (!_tenantTz || !supportsIanaZones()) return false
  return _tenantTz !== deviceTz()
}

function toDate(input: Date | string | null | undefined): Date | null {
  if (!input) return null
  const d = typeof input === 'string' ? new Date(input) : input
  return Number.isNaN(d.getTime()) ? null : d
}

// Postgres `date` columns arrive as 'YYYY-MM-DD'. new Date('2026-05-09') is
// parsed as UTC midnight, which renders as May 8 anywhere west of UTC, so
// calendar dates are formatted from their literal Y/M/D instead of being
// round-tripped through a zone at all.
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** Format a wall-clock time in the tenant's zone, e.g. '11:30 AM'. It names the
 *  zone under the rule at zoneTag: on a crossing day, a company-clock time has to
 *  say so too. */
export function fmtTime(input: Date | string | null | undefined, locale = 'en-US'): string {
  const d = toDate(input)
  if (!d) return ''
  const time = timeOnClock(d, getCurrentTz(), locale)
  const tag = zoneTag(null, d)
  return tag ? `${time} ${tag}` : time
}

/** Format a date in the tenant's zone. Date-only strings render as that
 *  literal calendar date, never shifted. Month and day are always included —
 *  `opts` adds to them ({ weekday: 'short' } reads 'Thu, Oct 22'); for a
 *  single part on its own use fmtDatePart. */
export function fmtDate(
  input: Date | string | null | undefined,
  locale = 'en-US',
  opts?: Intl.DateTimeFormatOptions,
): string {
  return formatCalendarDate(input, locale, { month: 'short', day: 'numeric', ...(opts || {}) })
}

export type DatePart = 'weekday' | 'day' | 'month'
const DATE_PART_OPTS: Record<DatePart, Intl.DateTimeFormatOptions> = {
  weekday: { weekday: 'short' },
  day: { day: 'numeric' },
  month: { month: 'short' },
}

/** One part of a date in the tenant's zone — 'Thu', '22' or 'Oct' ('jue' /
 *  'oct' in es-MX, 'qui.' / 'out.' in pt-BR) — for a date tile that stacks
 *  them. fmtDate can't do this: its month/day defaults turned each line of the
 *  Open jobs tile into the whole date. */
export function fmtDatePart(
  input: Date | string | null | undefined,
  part: DatePart,
  locale = 'en-US',
): string {
  return formatCalendarDate(input, locale, DATE_PART_OPTS[part])
}

function formatCalendarDate(
  input: Date | string | null | undefined,
  locale: string,
  fmtOpts: Intl.DateTimeFormatOptions,
): string {
  if (!input) return ''
  if (typeof input === 'string') {
    const m = DATE_ONLY_RE.exec(input)
    if (m) {
      // Noon UTC is safe in every zone — no DST jump flips the calendar day at
      // noon — so formatting it in UTC always yields the intended Y/M/D.
      const noonUtc = new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00Z`)
      try {
        return noonUtc.toLocaleDateString(locale, { timeZone: 'UTC', ...fmtOpts })
      } catch {
        return noonUtc.toLocaleDateString(locale, fmtOpts)
      }
    }
  }
  const d = toDate(input)
  if (!d) return ''
  try {
    return d.toLocaleDateString(locale, { timeZone: getCurrentTz(), ...fmtOpts })
  } catch {
    return d.toLocaleDateString(locale, fmtOpts)
  }
}

/** Format a full datetime in the tenant's zone. */
export function fmtDateTime(input: Date | string | null | undefined, locale = 'en-US'): string {
  if (typeof input === 'string' && DATE_ONLY_RE.test(input)) return fmtDate(input, locale)
  const d = toDate(input)
  if (!d) return ''
  const tag = zoneTag(null, d)
  const when = (() => {
    try {
      return d.toLocaleString(locale, {
        timeZone: getCurrentTz(),
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      })
    } catch {
      return d.toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    }
  })()
  return tag ? `${when} ${tag}` : when
}

// ── Day bucketing ────────────────────────────────────────────────────────────
// Which day a job belongs to has to agree with the time printed on it. If the
// time is tenant-zone but the bucket is phone-zone, an 11 PM clean renders on
// the wrong day of the calendar — a different wrong answer, not a fix.

// Building an Intl.DateTimeFormat is far more expensive than using one, and
// dayKey() runs once per job per calendar cell — a month grid with a busy book
// is thousands of calls per render. One formatter per zone, kept.
const _partsFmt = new Map<string, Intl.DateTimeFormat>()
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = _partsFmt.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    })
    _partsFmt.set(tz, f)
  }
  return f
}

/** Y/M/D parts of an instant in a given zone. */
function partsInTz(d: Date, tz: string) {
  const p = partsFormatter(tz).formatToParts(d)
  const get = (type: string) => Number(p.find(x => x.type === type)?.value ?? '0')
  return {
    y: get('year'), m: get('month'), d: get('day'),
    // ICU has historically returned 24 for midnight under h23; normalise it.
    h: get('hour') % 24, mi: get('minute'), s: get('second'),
  }
}

const pad = (n: number) => (n < 10 ? `0${n}` : String(n))

/** 'YYYY-MM-DD' for an instant, in the tenant's zone. The key both sides of a
 *  day comparison must be built with. */
export function dayKey(input: Date | string | null | undefined, tz: string = getCurrentTz()): string {
  const d = toDate(input)
  if (!d) return ''
  try {
    const { y, m, d: day } = partsInTz(d, tz)
    return `${y}-${pad(m)}-${pad(day)}`
  } catch {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
}

/** 'YYYY-MM-DD' for a Date built as a local calendar day (new Date(y, m, i) —
 *  a grid cell, a picker selection). Its literal Y/M/D is what the user sees,
 *  so it is read directly rather than converted through any zone. */
export function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Today's 'YYYY-MM-DD' in the tenant's zone. */
export function todayKey(): string {
  return dayKey(new Date())
}

/** Offset in ms between UTC and `tz` at a given instant (positive east). */
function tzOffsetMs(d: Date, tz: string): number {
  const { y, m, d: day, h, mi, s } = partsInTz(d, tz)
  const asUtc = Date.UTC(y, m - 1, day, h, mi, s, d.getUTCMilliseconds())
  return asUtc - d.getTime()
}

/** Midnight at the start of `date`'s day in the tenant's zone, as a real
 *  instant — for the `gte`/`lte` bounds of a "today" query. */
export function startOfDayInTz(date: Date): Date {
  const tz = getCurrentTz()
  try {
    const { y, m, d } = partsInTz(date, tz)
    // Guess the instant assuming the zone's offset at `date`, then correct once
    // in case midnight sits on the far side of a DST transition.
    const naive = Date.UTC(y, m - 1, d, 0, 0, 0, 0)
    const guess = new Date(naive - tzOffsetMs(date, tz))
    return new Date(naive - tzOffsetMs(guess, tz))
  } catch {
    const r = new Date(date)
    r.setHours(0, 0, 0, 0)
    return r
  }
}

/** The instant that reads `h`:`mi` on calendar day `ymd` ('YYYY-MM-DD') on the
 *  tenant's clock — what an owner means by "she clocked in at 8:21". Invalid
 *  Date for an unreadable day. */
export function wallTimeInTz(ymd: string, h: number, mi: number, tz: string = getCurrentTz()): Date {
  const m = DATE_ONLY_RE.exec(ymd)
  if (!m) return new Date(NaN)
  const naive = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, mi, 0, 0)
  try {
    // As startOfDayInTz: guess with the offset at the naive instant, then
    // correct once for a DST change between the two.
    const guess = new Date(naive - tzOffsetMs(new Date(naive), tz))
    return new Date(naive - tzOffsetMs(guess, tz))
  } catch {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), h, mi)
  }
}

/** Hour (0-23) and minute of an instant on the tenant's clock. */
export function clockInTz(input: Date | string, tz: string = getCurrentTz()): { h: number; mi: number } {
  const d = toDate(input) ?? new Date(NaN)
  try {
    const { h, mi } = partsInTz(d, tz)
    return { h, mi }
  } catch {
    return { h: d.getHours(), mi: d.getMinutes() }
  }
}

/** The last millisecond of `date`'s day in the tenant's zone. */
export function endOfDayInTz(date: Date): Date {
  const start = startOfDayInTz(date)
  // Step forward 26h to land safely inside the next day across any DST jump,
  // then take that day's start and back off a millisecond.
  const nextish = new Date(start.getTime() + 26 * 3600_000)
  return new Date(startOfDayInTz(nextish).getTime() - 1)
}

/** The last millisecond of the day AFTER `date`'s, in the tenant's zone — the
 *  upper bound of Home's read, which carries tomorrow so the copy saved
 *  tonight still holds the morning's jobs offline. */
export function endOfTomorrowInTz(date: Date): Date {
  // Noon tomorrow is inside tomorrow whatever DST does around midnight.
  return endOfDayInTz(new Date(endOfDayInTz(date).getTime() + 12 * 3600_000))
}

/** Tomorrow's 'YYYY-MM-DD' in the tenant's zone. */
export function tomorrowKey(): string {
  return dayKey(new Date(endOfDayInTz(new Date()).getTime() + 12 * 3600_000))
}

/** Midnight on the 1st of `date`'s month, in the tenant's zone — the lower
 *  bound of the "this month" stats, which have to agree with the owner's. */
export function startOfMonthInTz(date: Date): Date {
  const start = startOfDayInTz(date)
  const dayOfMonth = Number(dayKey(start).slice(8, 10)) || 1
  // Step back to the 1st, then re-anchor: a DST shift in between would
  // otherwise leave the result an hour off midnight.
  return startOfDayInTz(new Date(start.getTime() - (dayOfMonth - 1) * 86400_000))
}

/** A LOCAL Date whose calendar Y/M/D is the tenant's today. Calendar grids are
 *  built from local Dates (new Date(y, m, i)) and their literal Y/M/D is what
 *  the cell shows — this is the anchor to build them around, so the grid opens
 *  on the tenant's day rather than the phone's. */
export function todayAsLocalDate(): Date {
  const [y, m, d] = todayKey().split('-').map(Number)
  if (!y || !m || !d) return new Date()
  return new Date(y, m - 1, d)
}
