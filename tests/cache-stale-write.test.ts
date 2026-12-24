/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from "vitest"

vi.mock("@/scripts/lib/log.js", () => ({
  log: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
  redactUrl: (value: string) => value,
}))

import { cachedFetch, setCached, setCachedIfNotNewer, getCached, CACHE_REVALIDATED_EVENT } from "@/scripts/lib/cache.js"

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("stale write guard", () => {
  it("drops a background revalidate that started before a newer write and does not announce it", async () => {
    setCached("e1", "live", ["seed"], 1)
    await pause(5)
    const events: unknown[] = []
    document.addEventListener(CACHE_REVALIDATED_EVENT, (event) => events.push((event as CustomEvent).detail))

    let releaseSlow: (rows: string[]) => void = () => {}
    const slowFetcher = () => new Promise<string[]>((resolve) => (releaseSlow = resolve))
    await cachedFetch("e1", "live", 60_000, slowFetcher)
    await pause(30)

    const forced = await cachedFetch("e1", "live", 60_000, async () => ["new"], { force: true })
    expect(forced.data).toEqual(["new"])

    releaseSlow(["old"])
    await pause(50)

    expect(getCached("e1", "live")?.data).toEqual(["new"])
    expect(events).toEqual([])
  })

  it("lets a later fetch overwrite an earlier record", async () => {
    setCached("e2", "live", ["seed"], 60_000)
    await pause(5)
    await cachedFetch("e2", "live", 60_000, async () => ["fresh"], { force: true })
    expect(getCached("e2", "live")?.data).toEqual(["fresh"])
  })

  it("does not treat a record stamped in the future as newer", () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date("2030-01-01T00:00:00Z"))
      setCached("e3", "live", ["future"], 60_000)
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
      const startedAt = Date.now()
      expect(setCachedIfNotNewer("e3", "live", ["now"], 60_000, startedAt)).toBe(true)
      expect(getCached("e3", "live")?.data).toEqual(["now"])
    } finally {
      vi.useRealTimers()
    }
  })
})
