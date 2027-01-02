import { describe, it, expect, vi } from "vitest"

vi.mock("@/scripts/lib/cache.js", () => ({ invalidateEntry: vi.fn() }))
vi.mock("@/scripts/lib/provider-fetch.js", () => ({ providerFetch: vi.fn() }))

import { rawPlaylistUrlFor, supportsRawPlaylist } from "@/scripts/lib/raw-playlist.ts"

const xtream = (serverUrl: string, username = "user", password = "pass") => ({
  _id: "x1",
  type: "xtream",
  serverUrl,
  username,
  password,
})

describe("rawPlaylistUrlFor", () => {
  it("builds the get.php url for a plain host", () => {
    expect(rawPlaylistUrlFor(xtream("http://example.com"))).toBe(
      "http://example.com/get.php?username=user&password=pass&type=m3u_plus&output=ts",
    )
  })

  it("keeps an explicit port", () => {
    expect(rawPlaylistUrlFor(xtream("http://example.com:8080"))).toBe(
      "http://example.com:8080/get.php?username=user&password=pass&type=m3u_plus&output=ts",
    )
  })

  it("strips trailing slashes", () => {
    expect(rawPlaylistUrlFor(xtream("http://example.com:8080//"))).toBe(
      "http://example.com:8080/get.php?username=user&password=pass&type=m3u_plus&output=ts",
    )
  })

  it("keeps https", () => {
    expect(rawPlaylistUrlFor(xtream("https://example.com"))?.startsWith("https://example.com/get.php?")).toBe(true)
  })

  it("defaults a bare host to http", () => {
    expect(rawPlaylistUrlFor(xtream("example.com:80"))?.startsWith("http://example.com:80/get.php?")).toBe(true)
  })

  it("url-encodes credentials", () => {
    const url = rawPlaylistUrlFor(xtream("http://example.com", "a b&c", "p@ss/w=rd"))
    expect(url).toContain("username=a%20b%26c")
    expect(url).toContain("password=p%40ss%2Fw%3Drd")
  })

  it("passes remote m3u urls through", () => {
    const url = "http://example.com/list.m3u8?token=abc"
    expect(rawPlaylistUrlFor({ _id: "m1", type: "m3u", url })).toBe(url)
  })

  it("returns null for local-m3u, custom and missing entries", () => {
    expect(rawPlaylistUrlFor({ _id: "l1", type: "local-m3u" })).toBeNull()
    expect(rawPlaylistUrlFor({ _id: "c1", type: "custom" })).toBeNull()
    expect(rawPlaylistUrlFor(null)).toBeNull()
  })
})

describe("supportsRawPlaylist", () => {
  it("covers xtream, m3u and local-m3u but not custom", () => {
    expect(supportsRawPlaylist(xtream("http://example.com"))).toBe(true)
    expect(supportsRawPlaylist({ _id: "m1", type: "m3u", url: "http://a/b.m3u" })).toBe(true)
    expect(supportsRawPlaylist({ _id: "l1", type: "local-m3u" })).toBe(true)
    expect(supportsRawPlaylist({ _id: "c1", type: "custom" })).toBe(false)
  })
})
