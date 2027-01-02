/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from "vitest"

const state = vi.hoisted(() => ({
  refreshed: [] as string[],
  failFor: new Set<string>(),
  release: null as null | (() => void),
}))

vi.mock("@/scripts/lib/creds.js", () => {
  const entries = [
    { _id: "a", type: "xtream", title: "A" },
    { _id: "b", type: "xtream", title: "B" },
    { _id: "f", type: "local-m3u", title: "File" },
  ]
  return {
    getEntries: async () => entries,
    getMergedEntries: async () => entries,
    getActiveEntry: async () => entries[1],
  }
})
vi.mock("@/scripts/lib/custom-playlist.ts", () => ({ loadCustomDoc: async () => ({}), collectSourceEntryIds: () => [] }))
vi.mock("@/scripts/lib/i18n.js", () => ({ t: (key: string) => key }))
vi.mock("@/scripts/lib/toast.ts", () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }))
vi.mock("@/scripts/lib/log.js", () => ({ log: { warn: () => {} } }))
vi.mock("@/scripts/lib/yield-main.ts", () => ({ yieldToMainThread: async () => {} }))
vi.mock("@/scripts/lib/catalog.js", () => ({
  refreshCatalogKind: async (playlistId: string) => {
    state.refreshed.push(playlistId)
    if (state.release === null && playlistId === "b") await new Promise<void>((resolve) => (state.release = resolve))
    return state.failFor.has(playlistId)
      ? { ok: false, count: 0, error: "boom", httpStatus: 403 }
      : { ok: true, count: 10, error: null }
  },
}))

import { refreshLiveForView, getCatalogRefreshState, CATALOG_REFRESH_EVENT } from "@/scripts/lib/catalog-refresh.ts"

beforeEach(() => {
  state.refreshed = []
  state.failFor = new Set()
  state.release = null
})

describe("refreshLiveForView", () => {
  it("refreshes the active playlist first, skips local files and ignores a second press", async () => {
    const progress: number[] = []
    document.addEventListener(CATALOG_REFRESH_EVENT, (event) => {
      const detail = (event as CustomEvent).detail
      if (detail.running) progress.push(detail.current)
    })

    const first = refreshLiveForView()
    const second = await refreshLiveForView()
    expect(second).toBeNull()
    expect(getCatalogRefreshState().running).toBe(true)

    await vi.waitFor(() => expect(state.release).not.toBeNull())
    state.release!()
    const outcome = await first

    expect(state.refreshed).toEqual(["b", "a"])
    expect(outcome).toMatchObject({ total: 2, rowCount: 20, failed: [] })
    expect(progress).toContain(2)
    expect(getCatalogRefreshState().running).toBe(false)
  })

  it("collects failures per playlist while the rest still refresh", async () => {
    state.release = () => {}
    state.failFor = new Set(["a"])
    const outcome = await refreshLiveForView()
    expect(outcome?.rowCount).toBe(10)
    expect(outcome?.failed).toEqual([{ playlistId: "a", title: "A", error: "boom", httpStatus: 403 }])
  })
})
