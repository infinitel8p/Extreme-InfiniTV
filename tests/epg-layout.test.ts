import { describe, it, expect } from "vitest"
import {
  channelColumnWidth,
  isCompactChannelColumn,
  guideRowHeight,
} from "../src/scripts/lib/epg-layout"

describe("channelColumnWidth", () => {
  it("scales with common phone widths", () => {
    expect(channelColumnWidth(360)).toBe(122)
    expect(channelColumnWidth(393)).toBe(134)
    expect(channelColumnWidth(412)).toBe(140)
  })

  it("never drops below 116px", () => {
    expect(channelColumnWidth(320)).toBe(116)
    expect(channelColumnWidth(0)).toBe(116)
  })

  it("caps at 240px from 706px up", () => {
    expect(channelColumnWidth(704)).toBe(239)
    expect(channelColumnWidth(706)).toBe(240)
    expect(channelColumnWidth(1920)).toBe(240)
  })
})

describe("isCompactChannelColumn", () => {
  it("is compact only below 200px", () => {
    expect(isCompactChannelColumn(199)).toBe(true)
    expect(isCompactChannelColumn(200)).toBe(false)
    expect(isCompactChannelColumn(240)).toBe(false)
  })
})

describe("guideRowHeight", () => {
  it("follows the density presets with a 44px floor", () => {
    expect(guideRowHeight(0.75, false)).toBe(48)
    expect(guideRowHeight(1, false)).toBe(64)
    expect(guideRowHeight(1.3, false)).toBe(83)
    expect(guideRowHeight(0.5, false)).toBe(44)
  })

  it("caps rows at 52px on a landscape phone", () => {
    expect(guideRowHeight(0.75, true)).toBe(48)
    expect(guideRowHeight(1, true)).toBe(52)
    expect(guideRowHeight(1.3, true)).toBe(52)
    expect(guideRowHeight(0.5, true)).toBe(44)
  })
})
