export const RECENT_DWELL_MS = 30_000

export interface DwellTimers {
  setTimer: (callback: () => void, delayMs: number) => unknown
  clearTimer: (handle: unknown) => void
  now: () => number
}

const DEFAULT_TIMERS: DwellTimers = {
  setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
}

export interface DwellScheduler<Value> {
  schedule: (value: Value) => void
  settle: () => void
  cancel: () => void
}

/** Commits a value once it has been scheduled for the dwell; settle() ends playback, cancel() drops. */
export function createDwellScheduler<Value>(
  commit: (value: Value) => void,
  keyOf: (value: Value) => string,
  delayMs: number = RECENT_DWELL_MS,
  timers: DwellTimers = DEFAULT_TIMERS
): DwellScheduler<Value> {
  let pending: { value: Value; key: string; startedAt: number; handle: unknown } | null = null

  const clearPending = () => {
    if (!pending) return
    timers.clearTimer(pending.handle)
    pending = null
  }
  const metDwell = () => !!pending && timers.now() - pending.startedAt >= delayMs

  const settle = () => {
    if (!pending) return
    const settled = pending
    const elapsed = metDwell()
    clearPending()
    if (elapsed) commit(settled.value)
  }
  const cancel = () => clearPending()
  const schedule = (value: Value) => {
    const key = keyOf(value)
    if (pending && pending.key === key) return
    settle()
    const entry = { value, key, startedAt: timers.now(), handle: null as unknown }
    entry.handle = timers.setTimer(() => {
      if (pending !== entry) return
      pending = null
      commit(value)
    }, delayMs)
    pending = entry
  }
  return { schedule, settle, cancel }
}
