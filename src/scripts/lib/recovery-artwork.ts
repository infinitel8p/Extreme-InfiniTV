import { sanitizeFilename } from "@/scripts/lib/format.ts"
import { recoveryFileValid, recoveryTitle, type RecoveryFile } from "@/scripts/lib/media-recovery"

export type ArtworkKind = "vod" | "series"
type ArtworkRow = { id?: string | number; name?: string; logo?: string | null }
export type ArtworkDownload = {
  status: string
  recovery?: RecoveryFile
  recoveryPoster?: string | null
  source?: { kind?: string; playlistId?: string; id?: string | number; seriesId?: string | number | null; seriesName?: string | null; logo?: string | null } | null
}
type Index = { names: Map<string, ArtworkRow | null>; ids: Map<string, ArtworkRow | null> }

function key(name: string): string { return sanitizeFilename(name).normalize("NFC").toLowerCase() }
function safePoster(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 4096) return null
  try {
    const parsed = new URL(value)
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? value : null
  } catch { return null }
}

/** Use original catalog artwork when known, otherwise the recovered file's matched artwork. */
export function downloadPosterUrl(item: Pick<ArtworkDownload, "source" | "recoveryPoster">): string | null {
  return item.source?.logo || item.recoveryPoster || null
}

function episodeShow(file: RecoveryFile): string | null {
  // Match the exact generated show prefix; optional episode-title suffix is ignored.
  const match = /^(.+?) - S\d+E\d+(?: - .*)?$/i.exec(recoveryTitle(file.name))
  return match?.[1] || null
}
export function artworkKinds(item: ArtworkDownload): ArtworkKind[] {
  if (!item.recovery || item.status !== "done" || !recoveryFileValid(item.recovery)) return []
  const kind = item.source?.kind
  if (kind === "vod") return ["vod"]
  if (kind === "episode") return ["series"]
  // A filename resembling an episode may also be a literal movie title.
  return episodeShow(item.recovery) ? ["vod", "series"] : ["vod"]
}

function insert(map: Map<string, ArtworkRow | null>, k: string, row: ArtworkRow): void {
  if (!k) return
  if (!map.has(k)) { map.set(k, row); return }
  const prior = map.get(k)
  // Exact duplicate rows are fine; don't guess between distinct catalog entries.
  if (prior && String(prior.id) === String(row.id) && prior.logo === row.logo) return
  map.set(k, null)
}

export function buildArtworkIndex(rows: ArtworkRow[]): Index {
  const names = new Map<string, ArtworkRow | null>()
  const ids = new Map<string, ArtworkRow | null>()
  for (const row of rows) {
    if (!row || typeof row.name !== "string" || !row.name) continue
    insert(names, key(row.name), row)
    if (row.id != null) insert(ids, String(row.id), row)
  }
  return { names, ids }
}

/** Match only a unique exact title (including language/version tags), or a linked catalog ID. */
export function resolveRecoveredArtwork(item: ArtworkDownload, playlistId: string, indices: Partial<Record<ArtworkKind, Index>>): string | null {
  const file = item.recovery
  if (!file || !recoveryFileValid(file) || item.status !== "done") return null
  const source = item.source
  if (source?.playlistId && source.playlistId !== playlistId) return null
  const kinds = artworkKinds(item)
  const candidates: Array<ArtworkRow | null> = []
  for (const kind of kinds) {
    const index = indices[kind]
    if (!index) continue
    const linkedId = source?.playlistId === playlistId
      ? (kind === "vod" ? source.id : source.seriesId)
      : null
    if (linkedId != null && index.ids.has(String(linkedId))) {
      candidates.push(index.ids.get(String(linkedId)) ?? null)
      continue
    }
    const title = kind === "vod" ? recoveryTitle(file.name) : (source?.seriesName || episodeShow(file))
    if (!title) continue
    const name = key(title)
    if (index.names.has(name)) candidates.push(index.names.get(name) ?? null)
  }
  return candidates.length === 1 ? safePoster(candidates[0]?.logo) : null
}
