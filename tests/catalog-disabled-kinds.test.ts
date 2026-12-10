/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from "vitest"

const state = vi.hoisted(() => ({
  apiCalls: [] as string[],
  entry: { _id: "p1", type: "xtream", disabledKinds: ["vod", "series"] } as any,
}))

vi.mock("@/scripts/lib/creds.js", () => {
  const creds = { host: "http://p.test", port: "80", user: "u", pass: "p", liveContainer: "m3u8" }
  return {
    isTauri: false,
    getEntries: async () => [state.entry],
    getEntryById: async () => state.entry,
    getActiveEntry: async () => state.entry,
    getMergedEntries: async () => [state.entry],
    entryToCreds: () => creds,
    isLikelyM3USource: () => false,
    isLocalM3UHost: () => false,
    isCustomHost: () => false,
    readLocalM3UContent: async () => "",
    getEntryDnsOverride: () => null,
  }
})

vi.mock("@/scripts/lib/xtream-api.js", () => ({
  xtreamApiFetch: async (action: string) => {
    state.apiCalls.push(action)
    if (action.endsWith("_categories")) return { ok: true, status: 200, json: async () => [] }
    const body = new TextEncoder().encode("[]").buffer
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

import { ensureLive, ensureVod, ensureSeries, warmupActive, refreshCatalogKind } from "@/scripts/lib/catalog.js"

const creds = { host: "http://p.test", port: "80", user: "u", pass: "p" }

beforeEach(() => {
  state.apiCalls = []
  state.entry = { _id: "p1", type: "xtream", disabledKinds: ["vod", "series"] }
})

describe("disabled kinds in the catalog loaders", () => {
  it("ensureVod and ensureSeries return nothing and never hit the provider", async () => {
    expect(await ensureVod(creds, "p1")).toEqual([])
    expect(await ensureSeries(creds, "p1", { force: true })).toEqual([])
    expect(state.apiCalls).toEqual([])
  })

  it("ensureLive still loads when only vod and series are off", async () => {
    await ensureLive(creds, "p1", { force: true })
    expect(state.apiCalls).toEqual(["get_live_categories", "get_live_streams"])
  })

  it("ensureLive returns nothing when live is off", async () => {
    state.entry = { _id: "p1", type: "xtream", disabledKinds: ["live"] }
    expect(await ensureLive(creds, "p1", { force: true })).toEqual([])
    expect(state.apiCalls).toEqual([])
  })

  it("warmupActive downloads only the enabled kinds", async () => {
    const startKinds: string[][] = []
    document.addEventListener("xt:catalog-warming-start", (event) => startKinds.push((event as CustomEvent).detail.kinds))
    await warmupActive("p1", { force: true })
    expect(state.apiCalls.every((action) => action.includes("live"))).toBe(true)
    expect(state.apiCalls.length).toBeGreaterThan(0)
    expect(startKinds).toEqual([["live"]])
  })

  it("refreshCatalogKind refuses a disabled kind without fetching", async () => {
    const result = await refreshCatalogKind("p1", "vod", { silent: true })
    expect(result.ok).toBe(false)
    expect(result.error).toBe("kind disabled")
    expect(state.apiCalls).toEqual([])
  })
})
