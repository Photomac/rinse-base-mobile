import React, { useEffect, useState } from 'react'
import { Text, type StyleProp, type TextStyle } from 'react-native'
import { jobClockMs, jobClockRuns, fmtJobClock } from '../lib/jobTimer'

// Often enough that the minute shown is never more than 15 s behind.
const TICK_MS = 15_000

/**
 * "⏱ 1h 12m" on a job in progress (see lib/jobTimer). Renders nothing when no
 * clock runs (including a paused clean: pass its unfinished_at), so a caller
 * can place it unconditionally. Pass paused_seconds (readPausedSeconds) so a
 * clean picked back up leaves out the time it sat paused.
 */
export function JobClock({ job, prefix = '', style }: {
  job: { status?: string | null; started_at?: string | null; unfinished_at?: string | null; paused_seconds?: number | null } | null | undefined
  prefix?: string
  style?: StyleProp<TextStyle>
}) {
  const [now, setNow] = useState(() => Date.now())
  const running = jobClockRuns(job)
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(id)
  }, [running, job?.started_at])
  const ms = jobClockMs(job, now)
  if (ms == null) return null
  return <Text style={style}>{prefix}{fmtJobClock(ms)}</Text>
}
