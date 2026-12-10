/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from "vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { handleIngestRequest, chunkIngestResponse } from "../src/scripts/lib/catalog-ingest-worker"
import { ingestM3UText } from "../src/scripts/lib/catalog-ingest-client"
import { parseM3U, isHlsStreamManifest } from "../src/scripts/lib/m3u-parser"
import { normalize } from "../src/scripts/lib/text.js"

const fixtureDir = join(__dirname, "fixtures/m3u")
const labels = { uncategorized: "Uncategorized", directStream: "Live stream" }

// The mapping as it ran on the main thread before the worker existed.
function referenceRows(text: string, sourceUrl: string) {
  if (/^https?:\/\//i.test(sourceUrl) && isHlsStreamManifest(text)) {
    return [
      {
        id: 1, name: labels.directStream, category: labels.uncategorized, categories: [labels.uncategorized], logo: null,
        tvgId: undefined, chno: undefined, tvgShift: null, norm: normalize(labels.directStream), url: sourceUrl, isRadio: false,
        catchup: null, catchupDays: null, catchupSource: null, catchupCorrection: null, userAgent: null, referer: null,
        manifestType: null, drmScheme: null, licenseKey: null,
      },
    ]
  }
  const rows = []
  let idSeq = 1
  for (const entry of parseM3U(text).entries) {
    if (!entry.url || !entry.name) continue
    const category = entry.category || labels.uncategorized
    rows.push({
      id: idSeq++, name: entry.name, category,
      categories: entry.categories && entry.categories.length ? entry.categories : [category],
      logo: entry.logo, tvgId: entry.tvgId || undefined, chno: entry.chno ?? undefined, tvgShift: entry.tvgShift ?? null,
      norm: normalize(entry.name), url: entry.url, isRadio: !!entry.isRadio, catchup: entry.catchup ?? null,
      catchupDays: entry.catchupDays ?? null, catchupSource: entry.catchupSource ?? null,
      catchupCorrection: entry.catchupCorrection ?? null, userAgent: entry.userAgent ?? null, referer: entry.referer ?? null,
      manifestType: entry.manifestType ?? null, drmScheme: entry.drmScheme ?? null, licenseKey: entry.licenseKey ?? null,
    })
  }
  return rows
}

describe("M3U ingest worker path", () => {
  for (const fileName of readdirSync(fixtureDir)) {
    const text = readFileSync(join(fixtureDir, fileName), "utf8")
    const sourceUrl = "https://provider.test/list.m3u"

    it(`matches the main-thread mapping for ${fileName}`, async () => {
      const response = handleIngestRequest({ type: "m3u", requestId: 1, text, hints: { sourceUrl }, labels })
      expect(response.error).toBeUndefined()
      expect(response.rows).toEqual(referenceRows(text, sourceUrl))
      expect(response.epgUrls).toEqual(parseM3U(text).epgUrls)
    })

    it(`survives chunking and the no-Worker client for ${fileName}`, async () => {
      const response = handleIngestRequest({ type: "m3u", requestId: 2, text, hints: { sourceUrl }, labels })
      const chunked = chunkIngestResponse(response, 3)
      expect(chunked.flatMap((message) => message.rows ?? [])).toEqual(response.rows)
      expect(chunked.at(-1)?.epgUrls).toEqual(response.epgUrls)
      const viaClient = await ingestM3UText(text, { sourceUrl }, labels)
      expect(viaClient.rows).toEqual(response.rows)
      expect(viaClient.epgUrls).toEqual(response.epgUrls)
    })
  }
})
