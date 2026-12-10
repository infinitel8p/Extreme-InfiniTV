/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from "vitest"

const state = vi.hoisted(() => ({
  liveStatus: 200,
  liveRows: [] as any[],
  streamCalls: [] as string[],
}))

vi.mock("@/scripts/lib/creds.js", () => {
  const creds = { host: "http://p.test", port: "80", user: "u", pass: "p", liveContainer: "m3u8" }
  return {
    isTauri: false,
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

vi.mock("@/scripts/lib/xtream-api.js", () => ({
  xtreamApiFetch: async (action: string) => {
    state.streamCalls.push(action)
    if (action === "get_live_categories") {
      return { ok: true, status: 200, json: async () => [{ category_id: "1", category_name: "News" }] }
    }
    const body = new TextEncoder().encode(JSON.stringify(state.liveRows)).buffer
    return { ok: state.liveStatus === 200, status: state.liveStatus, arrayBuffer: async () => body }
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

import { refreshCatalogKind } from "@/scripts/lib/catalog.js"
import { setCached, getCached, CACHE_REVALIDATED_EVENT } from "@/scripts/lib/cache.js"

const oldRows = [{ id: 1, name: "Old One", category: "News" }]

function liveRow(streamId: number, name: string) {
  return { stream_id: streamId, name, category_id: "1", num: streamId }
}

beforeEach(() => {
  state.liveStatus = 200
  state.liveRows = []
  state.streamCalls = []
  setCached("p1", "live", oldRows, 1000)
})

describe("refreshCatalogKind", () => {
  it("overwrites the cached record on success and announces it", async () => {
    state.liveRows = [liveRow(1, "New One"), liveRow(2, "New Two")]
    const revalidated: any[] = []
    document.addEventListener(CACHE_REVALIDATED_EVENT, (event) => revalidated.push((event as CustomEvent).detail))

    const result = await refreshCatalogKind("p1", "live", { silent: true })

    expect(result).toEqual({ ok: true, count: 2, error: null })
    expect(getCached("p1", "live")?.data.map((row: any) => row.name)).toEqual(["New One", "New Two"])
    expect(revalidated).toContainEqual({ entryId: "p1", kind: "live" })
  })

  it("keeps the old record when the provider fails", async () => {
    state.liveStatus = 403
    const revalidated: any[] = []
    document.addEventListener(CACHE_REVALIDATED_EVENT, (event) => revalidated.push((event as CustomEvent).detail))

    const result = await refreshCatalogKind("p1", "live", { silent: true })

    expect(result.ok).toBe(false)
    expect(result.httpStatus).toBe(403)
    expect(getCached("p1", "live")?.data).toEqual(oldRows)
    expect(revalidated).toEqual([])
  })

  it("only requests the live endpoints", async () => {
    state.liveRows = [liveRow(1, "New One")]
    await refreshCatalogKind("p1", "live", { silent: true })
    expect(state.streamCalls.sort()).toEqual(["get_live_categories", "get_live_streams"])
  })

  it("shares one download between concurrent callers of the same playlist and kind", async () => {
    state.liveRows = [liveRow(1, "New One")]
    const [first, second] = await Promise.all([refreshCatalogKind("p1", "live"), refreshCatalogKind("p1", "live")])
    expect(first).toEqual(second)
    expect(state.streamCalls.filter((action) => action === "get_live_streams")).toHaveLength(1)
  })

  it("rejects an unknown kind without throwing", async () => {
    // @ts-expect-error deliberately invalid
    const result = await refreshCatalogKind("p1", "epg", { silent: true })
    expect(result.ok).toBe(false)
  })
})
