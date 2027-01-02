import { describe, it, expect } from "vitest"
import {
  CONTENT_KINDS,
  isKindEnabled,
  enabledKindsOf,
  sanitizeDisabledKinds,
  nextDisabledKinds,
  isKindOffEverywhere,
  isKindReadyFor,
} from "@/scripts/lib/entry-kinds.ts"

describe("isKindEnabled", () => {
  it("treats a missing list as all on", () => {
    expect(isKindEnabled({ type: "xtream" }, "vod")).toBe(true)
    expect(isKindEnabled(null, "live")).toBe(true)
  })

  it("honours the list for Xtream entries", () => {
    const entry = { type: "xtream", disabledKinds: ["vod", "series"] }
    expect(isKindEnabled(entry, "live")).toBe(true)
    expect(isKindEnabled(entry, "vod")).toBe(false)
    expect(enabledKindsOf(entry)).toEqual(["live"])
  })

  it("ignores the list on non-Xtream entries", () => {
    expect(isKindEnabled({ type: "m3u", disabledKinds: ["live"] }, "live")).toBe(true)
    expect(isKindEnabled({ type: "custom", disabledKinds: ["live"] }, "live")).toBe(true)
  })
})

describe("sanitizeDisabledKinds", () => {
  it("drops unknown values and duplicates", () => {
    expect(sanitizeDisabledKinds(["vod", "bogus", "vod", 3], "xtream")).toEqual(["vod"])
  })

  it("never keeps all three kinds off", () => {
    expect(sanitizeDisabledKinds([...CONTENT_KINDS], "xtream")).toEqual([])
  })

  it("returns nothing for non-Xtream types and non-arrays", () => {
    expect(sanitizeDisabledKinds(["vod"], "m3u")).toEqual([])
    expect(sanitizeDisabledKinds("vod", "xtream")).toEqual([])
    expect(sanitizeDisabledKinds(undefined, "xtream")).toEqual([])
  })
})

describe("nextDisabledKinds", () => {
  it("adds and removes a kind", () => {
    const entry = { type: "xtream", disabledKinds: ["vod"] }
    expect(nextDisabledKinds(entry, "series", false)).toEqual(["vod", "series"])
    expect(nextDisabledKinds(entry, "vod", true)).toEqual([])
  })

  it("refuses to disable the last enabled kind", () => {
    const entry = { type: "xtream", disabledKinds: ["vod", "series"] }
    expect(nextDisabledKinds(entry, "live", false)).toBeNull()
  })
})

describe("isKindOffEverywhere", () => {
  const live = { type: "xtream", disabledKinds: ["vod"] }
  const other = { type: "xtream" }
  const m3u = { type: "m3u" }

  it("is true only when every entry has the kind off", () => {
    expect(isKindOffEverywhere([live], "vod")).toBe(true)
    expect(isKindOffEverywhere([live, other], "vod")).toBe(false)
    expect(isKindOffEverywhere([live, m3u], "vod")).toBe(false)
  })

  it("hides nothing for an empty set", () => {
    expect(isKindOffEverywhere([], "vod")).toBe(false)
  })
})

describe("isKindReadyFor", () => {
  it("counts a disabled kind as ready", () => {
    expect(isKindReadyFor(false, false)).toBe(true)
    expect(isKindReadyFor(true, false)).toBe(false)
    expect(isKindReadyFor(true, true)).toBe(true)
  })
})
