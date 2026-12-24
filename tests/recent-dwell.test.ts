import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { createDwellScheduler, RECENT_DWELL_MS, type DwellTimers } from "@/scripts/lib/recent-dwell.ts"

describe("createDwellScheduler", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const keyOf = (value: string) => value

  it("commits after the dwell", () => {
    const commit = vi.fn()
    createDwellScheduler<string>(commit, keyOf).schedule("a")
    vi.advanceTimersByTime(RECENT_DWELL_MS - 1)
    expect(commit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(commit).toHaveBeenCalledWith("a")
  })

  it("a different key before the dwell supersedes the pending value", () => {
    const commit = vi.fn()
    const scheduler = createDwellScheduler<string>(commit, keyOf)
    scheduler.schedule("a")
    vi.advanceTimersByTime(20_000)
    scheduler.schedule("b")
    vi.advanceTimersByTime(20_000)
    expect(commit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(10_000)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith("b")
  })

  it("the same key keeps the existing timer", () => {
    const commit = vi.fn()
    const scheduler = createDwellScheduler<string>(commit, keyOf)
    scheduler.schedule("a")
    vi.advanceTimersByTime(20_000)
    scheduler.schedule("a")
    vi.advanceTimersByTime(10_000)
    expect(commit).toHaveBeenCalledTimes(1)
  })

  it("commits a starved pending value when superseded", () => {
    let nowMs = 0
    const timers: DwellTimers = { setTimer: () => 1, clearTimer: () => {}, now: () => nowMs }
    const commit = vi.fn()
    const scheduler = createDwellScheduler<string>(commit, keyOf, RECENT_DWELL_MS, timers)
    scheduler.schedule("a")
    nowMs = RECENT_DWELL_MS + 5
    scheduler.schedule("b")
    expect(commit).toHaveBeenCalledWith("a")
  })

  it("settle commits after the dwell and drops before it", () => {
    let nowMs = 0
    const timers: DwellTimers = { setTimer: () => 1, clearTimer: () => {}, now: () => nowMs }
    const commit = vi.fn()
    const scheduler = createDwellScheduler<string>(commit, keyOf, RECENT_DWELL_MS, timers)
    scheduler.schedule("a")
    nowMs = RECENT_DWELL_MS - 1
    scheduler.settle()
    expect(commit).not.toHaveBeenCalled()
    scheduler.schedule("b")
    nowMs += RECENT_DWELL_MS
    scheduler.settle()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith("b")
  })

  it("cancel drops unconditionally", () => {
    const commit = vi.fn()
    const scheduler = createDwellScheduler<string>(commit, keyOf)
    scheduler.schedule("a")
    vi.advanceTimersByTime(RECENT_DWELL_MS - 1)
    scheduler.cancel()
    vi.advanceTimersByTime(RECENT_DWELL_MS * 2)
    expect(commit).not.toHaveBeenCalled()
  })
})
