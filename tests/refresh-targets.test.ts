import { describe, it, expect } from "vitest"
import { planRefreshTargets } from "@/scripts/lib/refresh-targets.ts"

const xtream = (id: string) => ({ _id: id, type: "xtream" })
const m3u = (id: string) => ({ _id: id, type: "m3u" })
const localFile = (id: string) => ({ _id: id, type: "local-m3u" })
const custom = (id: string) => ({ _id: id, type: "custom" })

describe("planRefreshTargets", () => {
  it("puts the active playlist first and keeps stored order after it", () => {
    const entries = [xtream("a"), xtream("b"), m3u("c")]
    expect(planRefreshTargets({ kind: "live", entries, activeId: "b" })).toEqual(["b", "a", "c"])
  })

  it("skips local-file playlists", () => {
    const entries = [localFile("f"), xtream("a")]
    expect(planRefreshTargets({ kind: "live", entries, activeId: "f" })).toEqual(["a"])
  })

  it("maps a custom playlist to its source playlists and de-duplicates", () => {
    const entries = [custom("cust"), xtream("a")]
    const customSourceIds = new Map([["cust", ["a", "b", "a"]]])
    const allEntries = [...entries, xtream("b")]
    expect(planRefreshTargets({ kind: "live", entries, allEntries, activeId: "cust", customSourceIds })).toEqual(["a", "b"])
  })

  it("drops custom sources that are missing, local files or other customs", () => {
    const entries = [custom("cust")]
    const allEntries = [localFile("f"), custom("other"), xtream("a")]
    const customSourceIds = new Map([["cust", ["gone", "f", "other", "a"]]])
    expect(planRefreshTargets({ kind: "live", entries, allEntries, activeId: "cust", customSourceIds })).toEqual(["a"])
  })

  it("only Xtream playlists serve movies and series", () => {
    const entries = [xtream("a"), m3u("b"), custom("cust")]
    const customSourceIds = new Map([["cust", ["a"]]])
    expect(planRefreshTargets({ kind: "vod", entries, activeId: "a", customSourceIds })).toEqual(["a"])
    expect(planRefreshTargets({ kind: "series", entries, activeId: "b", customSourceIds })).toEqual(["a"])
  })

  it("returns nothing for an empty merged set", () => {
    expect(planRefreshTargets({ kind: "live", entries: [], activeId: null })).toEqual([])
  })

  it("skips playlists with the kind switched off", () => {
    const entries = [{ _id: "a", type: "xtream", disabledKinds: ["vod"] }, xtream("b")]
    expect(planRefreshTargets({ kind: "vod", entries, activeId: "a" })).toEqual(["b"])
    expect(planRefreshTargets({ kind: "live", entries, activeId: "a" })).toEqual(["a", "b"])
  })

  it("skips custom sources whose live kind is off", () => {
    const entries = [custom("cust")]
    const allEntries = [{ _id: "a", type: "xtream", disabledKinds: ["live"] }, xtream("b")]
    const customSourceIds = new Map([["cust", ["a", "b"]]])
    expect(planRefreshTargets({ kind: "live", entries, allEntries, activeId: "cust", customSourceIds })).toEqual(["b"])
  })
})
