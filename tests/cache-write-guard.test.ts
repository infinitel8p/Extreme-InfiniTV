/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from "vitest"
import {
  getCached,
  setCached,
  setCachedIfNotNewer,
  blockCacheWrites,
  allowCacheWrites,
  setCacheWriteGate,
  cachedFetch,
} from "@/scripts/lib/cache.js"

describe("cache write guard", () => {
  it("drops writes for a blocked kind and resumes after allow", () => {
    blockCacheWrites("p1", "vod")
    setCached("p1", "vod", [1], 1000)
    expect(setCachedIfNotNewer("p1", "vod", [1], 1000, 0)).toBe(false)
    expect(getCached("p1", "vod")).toBeNull()
    allowCacheWrites("p1", "vod")
    setCached("p1", "vod", [2], 1000)
    expect(getCached("p1", "vod")?.data).toEqual([2])
  })

  it("a fetch resolving after disable does not write and fires no event", async () => {
    const onRevalidated = vi.fn()
    document.addEventListener("xt:cache-revalidated", onRevalidated)
    const noop = () => {}
    let release: (rows: number[]) => void = noop
    const pending = cachedFetch("p2", "series", 1000, () => new Promise<number[]>((resolve) => (release = resolve)), { force: true })
    await vi.waitFor(() => expect(release).not.toBe(noop))
    blockCacheWrites("p2", "series")
    release([9])
    await pending
    expect(getCached("p2", "series")).toBeNull()
    expect(onRevalidated).not.toHaveBeenCalled()
    document.removeEventListener("xt:cache-revalidated", onRevalidated)
  })
})

describe("stored-state write gate", () => {
  it("drops a staged native result for a kind disabled in the stored entry with an empty block set", () => {
    const onRevalidated = vi.fn()
    document.addEventListener("xt:cache-revalidated", onRevalidated)
    setCacheWriteGate((_entryId: string, kind: string) => kind !== "vod")
    expect(setCachedIfNotNewer("p3", "vod", [1], 1000, 0)).toBe(false)
    expect(getCached("p3", "vod")).toBeNull()
    expect(setCachedIfNotNewer("p3", "series", [1], 1000, 0)).toBe(true)
    expect(onRevalidated).not.toHaveBeenCalled()
    setCacheWriteGate(null)
    document.removeEventListener("xt:cache-revalidated", onRevalidated)
  })
})
