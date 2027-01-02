/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"

const localStorageStore = new Map<string, string>()
const localStorageMock: Storage = {
  getItem: (key) => (localStorageStore.has(key) ? localStorageStore.get(key)! : null),
  setItem: (key, value) => {
    localStorageStore.set(key, String(value))
  },
  removeItem: (key) => {
    localStorageStore.delete(key)
  },
  clear: () => {
    localStorageStore.clear()
  },
  key: (index) => Array.from(localStorageStore.keys())[index] ?? null,
  get length() {
    return localStorageStore.size
  },
}

const cacheMocks = vi.hoisted(() => ({
  invalidateEntry: vi.fn(),
  invalidate: vi.fn(),
  invalidatePrefix: vi.fn(),
  blockCacheWrites: vi.fn(),
  allowCacheWrites: vi.fn(),
  invalidateCustomDependents: vi.fn(async () => []),
}))
const refreshCatalogKind = vi.hoisted(() => vi.fn(async () => ({ ok: true, count: 1, error: null })))
vi.mock("@/scripts/lib/cache.js", () => cacheMocks)
vi.mock("@/scripts/lib/catalog.js", () => ({ refreshCatalogKind }))

beforeEach(() => {
  vi.stubGlobal("localStorage", localStorageMock)
  localStorageStore.clear()
  for (const mock of Object.values(cacheMocks)) mock.mockClear()
  refreshCatalogKind.mockClear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

import { addEntry, updateEntry, getEntries, restoreState, setEntryKindEnabled, getEntryByIdSync } from "@/scripts/lib/creds.js"

const xtreamPartial = { type: "xtream", serverUrl: "http://a.test", username: "u", password: "p" }

describe("disabledKinds on entries", () => {
  beforeEach(async () => {
    await restoreState({ entries: [], selectedId: "" })
  })

  it("addEntry sanitises the list and drops it for non-Xtream types", async () => {
    const xtream = await addEntry({ ...xtreamPartial, disabledKinds: ["vod", "nope"] })
    const m3u = await addEntry({ type: "m3u", url: "http://a/x.m3u", disabledKinds: ["live"] })
    const allOff = await addEntry({ ...xtreamPartial, disabledKinds: ["live", "vod", "series"] })
    expect(xtream.disabledKinds).toEqual(["vod"])
    expect("disabledKinds" in m3u).toBe(false)
    expect("disabledKinds" in allOff).toBe(false)
  })

  it("updateEntry keeps the list when the patch does not mention it", async () => {
    const entry = await addEntry({ ...xtreamPartial, disabledKinds: ["series"] })
    await updateEntry(entry._id, { title: "Renamed" })
    expect((await getEntries())[0].disabledKinds).toEqual(["series"])
  })
})

describe("setEntryKindEnabled", () => {
  beforeEach(async () => {
    await restoreState({ entries: [], selectedId: "" })
  })

  it("deletes only the toggled kind's cache record and never wipes the entry", async () => {
    const entry = await addEntry(xtreamPartial)
    const result = await setEntryKindEnabled(entry._id, "vod", false)
    expect(result).toEqual({ ok: true, changed: true })
    expect((await getEntries())[0].disabledKinds).toEqual(["vod"])
    await vi.waitFor(() => expect(cacheMocks.invalidate).toHaveBeenCalledWith(entry._id, "vod"))
    expect(cacheMocks.invalidate).toHaveBeenCalledTimes(1)
    expect(cacheMocks.invalidateEntry).not.toHaveBeenCalled()
    expect(cacheMocks.invalidatePrefix).not.toHaveBeenCalled()
    expect(refreshCatalogKind).not.toHaveBeenCalled()
  })

  it("also clears the EPG cache when live goes off", async () => {
    const entry = await addEntry(xtreamPartial)
    await setEntryKindEnabled(entry._id, "live", false)
    await vi.waitFor(() => expect(cacheMocks.invalidatePrefix).toHaveBeenCalledWith(entry._id, "epg_parsed"))
    expect(cacheMocks.invalidate).toHaveBeenCalledWith(entry._id, "live")
  })

  it("downloads just the re-enabled kind", async () => {
    const entry = await addEntry({ ...xtreamPartial, disabledKinds: ["series"] })
    await setEntryKindEnabled(entry._id, "series", true)
    await vi.waitFor(() => expect(refreshCatalogKind).toHaveBeenCalledWith(entry._id, "series"))
    expect(refreshCatalogKind).toHaveBeenCalledTimes(1)
    expect("disabledKinds" in (await getEntries())[0]).toBe(false)
  })

  it("refuses to disable the last enabled kind", async () => {
    const entry = await addEntry({ ...xtreamPartial, disabledKinds: ["vod", "series"] })
    const result = await setEntryKindEnabled(entry._id, "live", false)
    expect(result).toEqual({ ok: false, reason: "last-kind" })
    expect((await getEntries())[0].disabledKinds).toEqual(["vod", "series"])
  })

  it("rejects non-Xtream entries and unknown ids", async () => {
    const m3u = await addEntry({ type: "m3u", url: "http://a/x.m3u" })
    expect((await setEntryKindEnabled(m3u._id, "live", false)).ok).toBe(false)
    expect((await setEntryKindEnabled("missing", "live", false)).ok).toBe(false)
  })

  it("dispatches xt:kinds-changed and exposes the entry synchronously", async () => {
    const entry = await addEntry(xtreamPartial)
    const details: unknown[] = []
    const listener = (event: Event) => details.push((event as CustomEvent).detail)
    document.addEventListener("xt:kinds-changed", listener)
    await setEntryKindEnabled(entry._id, "series", false)
    document.removeEventListener("xt:kinds-changed", listener)
    expect(details).toEqual([{ entryId: entry._id, kind: "series", enabled: false }])
    expect(getEntryByIdSync(entry._id)?.disabledKinds).toEqual(["series"])
  })
})

describe("serialized entry writers", () => {
  beforeEach(async () => {
    await restoreState({ entries: [], selectedId: "" })
  })

  it("lands two overlapping kind toggles on the same entry", async () => {
    const entry = await addEntry(xtreamPartial)
    const results = await Promise.all([
      setEntryKindEnabled(entry._id, "vod", false),
      setEntryKindEnabled(entry._id, "series", false),
    ])
    expect(results.map((result) => result.ok)).toEqual([true, true])
    expect(new Set((await getEntries())[0].disabledKinds)).toEqual(new Set(["vod", "series"]))
  })

  it("refuses the last kind even when requests overlap", async () => {
    const entry = await addEntry(xtreamPartial)
    const results = await Promise.all([
      setEntryKindEnabled(entry._id, "vod", false),
      setEntryKindEnabled(entry._id, "series", false),
      setEntryKindEnabled(entry._id, "live", false),
    ])
    expect(results.map((result) => result.ok)).toEqual([true, true, false])
    expect((await getEntries())[0].disabledKinds).toHaveLength(2)
  })

  it("blocks cache writes on disable and fires side effects only for landed writes", async () => {
    const entry = await addEntry(xtreamPartial)
    await setEntryKindEnabled(entry._id, "vod", false)
    expect(cacheMocks.blockCacheWrites).toHaveBeenCalledWith(entry._id, "vod")
    cacheMocks.invalidate.mockClear()
    await setEntryKindEnabled(entry._id, "vod", false)
    expect(cacheMocks.invalidate).not.toHaveBeenCalled()
  })
})

describe("restoreState kind sanitising", () => {
  it("drops an all-off list and the field on non-Xtream entries", async () => {
    await restoreState({
      entries: [
        { _id: "a", type: "xtream", disabledKinds: ["live", "vod", "series"] },
        { _id: "b", type: "m3u", url: "http://x/y.m3u", disabledKinds: ["live"] },
        { _id: "c", type: "xtream", disabledKinds: ["vod", "bogus"] },
      ],
      selectedId: "a",
    })
    const entries = await getEntries()
    expect("disabledKinds" in entries[0]).toBe(false)
    expect("disabledKinds" in entries[1]).toBe(false)
    expect(entries[2].disabledKinds).toEqual(["vod"])
  })
})
