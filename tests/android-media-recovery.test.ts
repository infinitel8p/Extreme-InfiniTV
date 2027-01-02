import { describe, expect, it } from "vitest"
import { fileMatchesCatalog, recoveryFileKey, recoveryFileValid, uniqueRecoveryMatch, type RecoveryFile, type CatalogDownload } from "../src/scripts/lib/media-recovery"

const video: RecoveryFile = { uri: "content://media/123", name: "Example IT.mp4", bytes: 100, folder: "Download/Extreme InfiniTV/" }
const movie: CatalogDownload = { url: "http://example.test/movie/123.mp4", title: "Example IT", ext: "mp4", source: { kind: "vod", id: 123 } }
describe("Android download recovery", () => {
  it("requires a readable-looking video with positive size and an exact name", () => {
    expect(recoveryFileValid(video)).toBe(true)
    expect(recoveryFileValid({ ...video, bytes: 0 })).toBe(false)
    expect(fileMatchesCatalog(video, movie)).toBe(true)
    expect(fileMatchesCatalog(video, { ...movie, title: "Example EN" })).toBe(false)
  })
  it("does not restore ambiguous matches", () => {
    const item = { status: "done", recovery: video }
    expect(uniqueRecoveryMatch([item, { ...item }], movie)).toBeNull()
    expect(uniqueRecoveryMatch([item], movie)).toBe(item)
  })
  it("matches an episode number without matching a different episode", () => {
    const episode: CatalogDownload = { ...movie, title: "Show - S1E1 - Pilot", source: { kind: "episode", seriesName: "Show", season: 1, episode: 1 } }
    expect(fileMatchesCatalog({ ...video, name: "Show - S1E1.mp4" }, episode)).toBe(true)
    expect(fileMatchesCatalog({ ...video, name: "Show - S1E10.mp4" }, episode)).toBe(false)
  })
  it("deduplicates MediaStore and the granted SAF folder", () => {
    expect(recoveryFileKey(video)).toEqual(recoveryFileKey({ ...video, uri: "content://documents/123", folder: "primary:Download/Extreme InfiniTV" }))
  })
})
