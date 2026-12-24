import { entryToCreds, fmtBase, getEntryDnsOverride, readLocalM3UContent } from "@/scripts/lib/creds.js"
import { providerFetch } from "@/scripts/lib/provider-fetch.js"

const RAW_FETCH_TIMEOUT_MS = 15 * 60 * 1000

export function rawPlaylistUrlFor(entry: any): string | null {
  if (!entry) return null
  if (entry.type === "m3u") return entry.url || null
  if (entry.type !== "xtream") return null
  const creds = entryToCreds(entry)
  const base = fmtBase(creds.host, creds.port)
  if (!base) return null
  const query = `username=${encodeURIComponent(creds.user)}&password=${encodeURIComponent(creds.pass)}&type=m3u_plus&output=ts`
  return `${base}/get.php?${query}`
}

export function supportsRawPlaylist(entry: any): boolean {
  return entry?.type === "local-m3u" || rawPlaylistUrlFor(entry) !== null
}

export class RawPlaylistHttpError extends Error {
  status: number
  constructor(status: number) {
    super(`HTTP ${status}`)
    this.name = "RawPlaylistHttpError"
    this.status = status
  }
}

/** Raw text exactly as the provider serves it. */
export async function fetchRawPlaylistText(entry: any): Promise<string> {
  if (entry?.type === "local-m3u") {
    return readLocalM3UContent(entryToCreds(entry).host)
  }
  const url = rawPlaylistUrlFor(entry)
  if (!url) throw new Error("Raw playlist unavailable for this entry")
  const response = await providerFetch(url, {
    logKind: "playlist",
    dns: getEntryDnsOverride(entry),
    signal: AbortSignal.timeout(RAW_FETCH_TIMEOUT_MS),
  })
  if (!response.ok) throw new RawPlaylistHttpError(response.status)
  return response.text()
}
