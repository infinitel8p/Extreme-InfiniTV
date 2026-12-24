/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from "vitest"

const state = vi.hoisted(() => ({
  conflict: "same-kind" as string,
  onJoinWrite: null as null | (() => void),
  streamCalls: [] as string[],
}))

vi.mock("@/scripts/lib/creds.js", () => {
  const creds = { host: "http://p.test", port: "80", user: "u", pass: "p", liveContainer: "m3u8" }
  return {
    isTauri: true,
    getEntries: async () => [{ _id: "p1", type: "xtream" }],
    getEntryById: async () => ({ _id: "p1", type: "xtream" }),
    getActiveEntry: async () => ({ _id: "p1", type: "xtream" }),
    getMergedEntries: async () => [{ _id: "p1", type: "xtream" }],
    entryToCreds: () => creds,
    isLikelyM3USource: () => false,
    isLocalM3UHost: () => false,
    isCustomHost: () => false,
    readLocalM3UContent: async () => "",
    getEntryDnsOverride: () => null,
  }
})

vi.mock("@/scripts/lib/warmup-native.ts", () => ({
  nativeWarmupConflict: async () => state.conflict,
  awaitNativeKind: async () => {
    state.onJoinWrite?.()
  },
  refreshKindNative: async () => null,
}))

vi.mock("@/scripts/lib/xtream-api.js", () => ({
  xtreamApiFetch: async (action: string) => {
    state.streamCalls.push(action)
    if (action === "get_live_categories") {
      return { ok: true, status: 200, json: async () => [{ category_id: "1", category_name: "News" }] }
    }
    const body = new TextEncoder().encode(JSON.stringify([{ stream_id: 7, name: "Fresh", category_id: "1", num: 7 }])).buffer
    return { ok: true, status: 200, arrayBuffer: async () => body }
  },
}))

vi.mock("@/scripts/lib/provider-fetch.js", () => ({
  providerFetch: async () => ({ ok: true, status: 200, text: async () => "" }),
  streamingText: async (response: any) => response.text(),
  streamingBytes: async (response: any) => response.arrayBuffer(),
}))

vi.mock("@/scripts/lib/account-info.js", () => ({ ensureUserInfo: async () => null }))
vi.mock("@/scripts/lib/i18n.js", () => ({ t: (key: string) => key }))
vi.mock("@/scripts/lib/log.js", () => ({
  log: { log: () => {}, warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
  redactUrl: (value: string) => value,
}))
vi.mock("@/scripts/lib/live-catalog.ts", () => ({ applyLiveOverrides: (rows: any[]) => rows }))

import { refreshCatalogKind, retryWarmupKind } from "@/scripts/lib/catalog.js"
import { setCached, getCached } from "@/scripts/lib/cache.js"

const oldRows = [{ id: 1, name: "Old One", category: "News" }]

beforeEach(() => {
  state.conflict = "same-kind"
  state.onJoinWrite = null
  state.streamCalls = []
  setCached("p1", "live", oldRows, 1000)
})

describe("refreshCatalogKind joining a native job", () => {
  it("reports success when the joined job wrote a fresh record", async () => {
    state.onJoinWrite = () => setCached("p1", "live", [{ id: 2, name: "Joined" }, { id: 3, name: "Joined 2" }], 1000)
    const result = await refreshCatalogKind("p1", "live", { silent: true })
    expect(result).toEqual({ ok: true, count: 2, error: null })
    expect(state.streamCalls).toEqual([])
  })

  it("does not report the stale cache as success when the joined job failed", async () => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    const result = await refreshCatalogKind("p1", "live", { silent: true })
    expect(state.streamCalls).toContain("get_live_streams")
    expect(result.ok).toBe(true)
    expect(getCached("p1", "live")?.data.map((row: any) => row.name)).toEqual(["Fresh"])
  })
})

describe("retryWarmupKind", () => {
  it("returns the refresh result so callers can settle their own state", async () => {
    state.conflict = "busy"
    const result = await retryWarmupKind("p1", "live")
    expect(result).toHaveProperty("ok")
    expect(result.ok).toBe(true)
  })
})
