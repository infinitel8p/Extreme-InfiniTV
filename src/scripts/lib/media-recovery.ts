import { sanitizeFilename } from "@/scripts/lib/format.ts"

const VIDEO_EXTENSIONS = new Set(["mp4", "mkv", "avi", "mov", "m4v", "webm", "ts", "m2ts", "mpg", "mpeg", "wmv", "flv", "3gp"])
export type RecoverySource = { kind: "vod" | "episode"; id?: string | number; seriesId?: string | number; season?: string | number; episode?: string | number; seriesName?: string; playlistId?: string }
export type RecoveryFile = { uri: string; name: string; bytes: number; modified?: number; folder?: string }
export type CatalogDownload = { url: string; title: string; ext?: string; source: RecoverySource }

function canonical(value: string): string { return value.normalize("NFC").toLowerCase() }
function stem(name: string): string { return name.replace(/\.[^.]+$/, "") }
function extension(name: string): string { return name.split(".").pop()?.toLowerCase() || "" }
function digits(value: unknown): string { return /^\d{1,24}$/.test(String(value ?? "")) ? String(value).replace(/^0+(?=\d)/, "") : "" }
export function recoveryFileValid(file: RecoveryFile): boolean {
  return !!file && typeof file.uri === "string" && file.uri.startsWith("content://") &&
    typeof file.name === "string" && !/[\/\\]/.test(file.name) &&
    VIDEO_EXTENSIONS.has(extension(file.name)) && Number.isSafeInteger(file.bytes) && file.bytes > 0
}

export function fileMatchesCatalog(file: RecoveryFile, catalog: CatalogDownload): boolean {
  if (!recoveryFileValid(file)) return false
  const source = catalog.source
  const videoExt = extension(file.name)
  if (catalog.ext && videoExt !== catalog.ext.toLowerCase()) return false
  const clean = canonical(stem(file.name))
  if (clean === canonical(sanitizeFilename(catalog.title))) return true
  // Old phone and TV builds differed in the optional episode-title suffix.
  // Match the exact show name and S/E number, not a fuzzy series or stripped language tag.
  if (source.kind !== "episode" || !source.seriesName || !digits(source.season) || !digits(source.episode)) return false
  const show = canonical(sanitizeFilename(source.seriesName)) + " - s"
  if (!clean.startsWith(show)) return false
  const match = /^(\d+)e(\d+)(?: - |$)/.exec(clean.slice(show.length))
  return !!match && digits(match[1]) === digits(source.season) && digits(match[2]) === digits(source.episode)
}

export function uniqueRecoveryMatch<T extends { recovery?: RecoveryFile; source?: unknown; status: string }>(
  items: T[], catalog: CatalogDownload
): T | null {
  const matches = items.filter((item) => item.status === "done" && !item.source &&
    item.recovery && fileMatchesCatalog(item.recovery, catalog))
  return matches.length === 1 ? matches[0] : null
}

// The default MediaStore folder and the corresponding primary-storage SAF tree
// can expose the same physical file through different content URIs.
export function recoveryFileKey(file: RecoveryFile): string {
  const folder = file.folder || ""
  const primary = folder.startsWith("primary:") ? folder.slice(8) : folder.startsWith("Download/") ? folder : ""
  return primary ? canonical(primary.replace(/\/+$/, "") + "/" + file.name) : file.uri
}

export function recoveryTitle(name: string): string { return stem(name) }
