import { describe, it, expect } from "vitest"
import { artworkKinds, buildArtworkIndex, downloadPosterUrl, resolveRecoveredArtwork, type ArtworkDownload } from "../src/scripts/lib/recovery-artwork"

const poster = "https://example.invalid/poster.jpg"
const other = "https://example.invalid/other.jpg"
function item(name: string): ArtworkDownload {
  return { status: "done", source: null, recovery: { uri: "content://media/1", name, bytes: 100 } }
}

describe("Restored catalog artwork", () => {
  it("matches sanitized movie titles exactly, preserving language/version tags", () => {
    const vod = buildArtworkIndex([
      { id: 1, name: "IT: Film", logo: poster },
      { id: 2, name: "EN: Film", logo: other },
    ])
    expect(resolveRecoveredArtwork(item("IT_ Film.mp4"), "p", { vod })).toBe(poster)
    expect(resolveRecoveredArtwork(item("Film.mp4"), "p", { vod })).toBeNull()
  })
  it("does not guess between ambiguous catalog titles", () => {
    const vod = buildArtworkIndex([{ id: 1, name: "Film", logo: poster }, { id: 2, name: "Film", logo: other }])
    expect(resolveRecoveredArtwork(item("Film.mp4"), "p", { vod })).toBeNull()
  })
  it("uses the series cover for a downloaded episode, including padded season numbers", () => {
    const recovered = item("IT Show - S01E03 - Episode.mp4")
    const series = buildArtworkIndex([{ id: 1, name: "IT Show", logo: poster }, { id: 2, name: "EN Show", logo: other }])
    expect(artworkKinds(recovered)).toEqual(["vod", "series"])
    expect(resolveRecoveredArtwork(recovered, "p", { series })).toBe(poster)
  })
  it("matches a linked catalog ID even when the display name changed, but not another account", () => {
    const recovered = { ...item("Old Film.mp4"), source: { kind: "vod", playlistId: "p", id: 1 } }
    const vod = buildArtworkIndex([{ id: 1, name: "New Film", logo: poster }])
    expect(resolveRecoveredArtwork(recovered, "p", { vod })).toBe(poster)
    expect(resolveRecoveredArtwork(recovered, "other", { vod })).toBeNull()
  })
  it("does not accept a non-HTTP artwork URL or non-completed file", () => {
    const vod = buildArtworkIndex([{ id: 1, name: "Film", logo: "javascript:bad" }])
    expect(resolveRecoveredArtwork(item("Film.mp4"), "p", { vod })).toBeNull()
    expect(artworkKinds({ ...item("Film.mp4"), status: "paused" })).toEqual([])
  })
  it("prefers the ordinary source poster and falls back to the restored cover", () => {
    expect(downloadPosterUrl({ source: { logo: poster }, recoveryPoster: other })).toBe(poster)
    expect(downloadPosterUrl({ source: null, recoveryPoster: other })).toBe(other)
  })
})
