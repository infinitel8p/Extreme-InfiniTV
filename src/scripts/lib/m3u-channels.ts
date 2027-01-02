// Pure M3U text -> normalized live channel rows, shared by the main thread and the ingest worker.
import { parseM3U, isHlsStreamManifest, type M3UEntry } from "@/scripts/lib/m3u-parser.ts"
import { normalize } from "@/scripts/lib/text.js"

export interface M3UChannelLabels {
  uncategorized: string
  directStream: string
}

export interface M3USourceHints {
  sourceUrl?: string
  streamHeaders?: { userAgent?: string | null; referer?: string | null } | null
  logo?: string | null
  manifestType?: string | null
  drmScheme?: string | null
  licenseKey?: string | null
}

export function channelsFromEntries(entries: M3UEntry[], uncategorized: string) {
  const rows = []
  let idSeq = 1
  for (const entry of entries) {
    if (!entry.url || !entry.name) continue
    const category = entry.category || uncategorized
    const categories = entry.categories && entry.categories.length ? entry.categories : [category]
    rows.push({
      id: idSeq++,
      name: entry.name,
      category,
      categories,
      logo: entry.logo,
      tvgId: entry.tvgId || undefined,
      chno: entry.chno ?? undefined,
      tvgShift: entry.tvgShift ?? null,
      norm: normalize(entry.name),
      url: entry.url,
      isRadio: !!entry.isRadio,
      catchup: entry.catchup ?? null,
      catchupDays: entry.catchupDays ?? null,
      catchupSource: entry.catchupSource ?? null,
      catchupCorrection: entry.catchupCorrection ?? null,
      userAgent: entry.userAgent ?? null,
      referer: entry.referer ?? null,
      manifestType: entry.manifestType ?? null,
      drmScheme: entry.drmScheme ?? null,
      licenseKey: entry.licenseKey ?? null,
    })
  }
  return rows
}

export function buildM3UChannelList(
  text: string,
  hints: M3USourceHints,
  labels: M3UChannelLabels,
  preParsedEntries?: M3UEntry[]
) {
  const { sourceUrl, streamHeaders, logo, manifestType, drmScheme, licenseKey } = hints
  const isDirectStream = typeof sourceUrl === "string" && /^https?:\/\//i.test(sourceUrl)
  const isDashSource = isDirectStream && manifestType === "mpd"
  if (isDirectStream && (isHlsStreamManifest(text) || isDashSource)) {
    return [
      {
        id: 1,
        name: labels.directStream,
        category: labels.uncategorized,
        categories: [labels.uncategorized],
        logo: logo || null,
        tvgId: undefined,
        chno: undefined,
        tvgShift: null,
        norm: normalize(labels.directStream),
        url: sourceUrl,
        isRadio: false,
        catchup: null,
        catchupDays: null,
        catchupSource: null,
        catchupCorrection: null,
        userAgent: streamHeaders?.userAgent || null,
        referer: streamHeaders?.referer || null,
        manifestType: isDashSource ? "mpd" : null,
        drmScheme: drmScheme || null,
        licenseKey: licenseKey || null,
      },
    ]
  }
  const entries = preParsedEntries || parseM3U(text).entries
  return channelsFromEntries(entries, labels.uncategorized)
}

/** Parses once; a parse failure only drops the EPG urls, as the old inline code did. */
export function buildM3UPlaylist(text: string, hints: M3USourceHints, labels: M3UChannelLabels) {
  let parsed: ReturnType<typeof parseM3U> | undefined
  try {
    parsed = parseM3U(text)
  } catch {}
  return { rows: buildM3UChannelList(text, hints, labels, parsed?.entries), epgUrls: parsed?.epgUrls ?? [] }
}
