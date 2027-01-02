/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from "vitest"

const state = vi.hoisted(() => ({
  entries: {} as Record<string, any>,
  cached: new Set<string>(),
}))

vi.mock("@/scripts/lib/creds.js", () => ({ getEntryByIdSync: (id: string) => state.entries[id] ?? null }))
vi.mock("@/scripts/lib/cache.js", () => ({
  getCached: (id: string, kind: string) => (state.cached.has(`${id}:${kind}`) ? { data: [] } : null),
}))
vi.mock("@/scripts/lib/live-catalog.ts", () => ({
  hasCachedLiveChannels: (id: string) => state.cached.has(`${id}:live`) || state.cached.has(`${id}:m3u`),
}))

import { isKindReady, isKindEnabledFor } from "@/scripts/lib/kind-ready.ts"

beforeEach(() => {
  state.entries = { p1: { _id: "p1", type: "xtream", disabledKinds: ["vod"] } }
  state.cached = new Set()
})

describe("isKindReady", () => {
  it("counts a disabled kind as ready without a cache record", () => {
    expect(isKindReady("p1", "vod")).toBe(true)
    expect(isKindEnabledFor("p1", "vod")).toBe(false)
  })

  it("requires a cache record for an enabled kind", () => {
    expect(isKindReady("p1", "series")).toBe(false)
    state.cached.add("p1:series")
    expect(isKindReady("p1", "series")).toBe(true)
  })

  it("reads live readiness through either backend key", () => {
    expect(isKindReady("p1", "live")).toBe(false)
    state.cached.add("p1:m3u")
    expect(isKindReady("p1", "live")).toBe(true)
  })

  it("treats an unknown playlist as enabled", () => {
    expect(isKindEnabledFor("gone", "vod")).toBe(true)
    expect(isKindReady("gone", "vod")).toBe(false)
  })
})
