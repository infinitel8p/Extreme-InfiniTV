import { getCached } from "@/scripts/lib/cache.js"
import { getEntryByIdSync } from "@/scripts/lib/creds.js"
import { hasCachedLiveChannels } from "@/scripts/lib/live-catalog.ts"
import { isKindEnabled, isKindReadyFor, type ContentKind } from "@/scripts/lib/entry-kinds.ts"

/** Sync; an unknown playlist counts as enabled. */
export function isKindEnabledFor(playlistId: string, kind: ContentKind): boolean {
  return isKindEnabled(getEntryByIdSync(playlistId), kind)
}

/** A kind that is switched off never needs a catalog, so it is always ready. */
export function isKindReady(playlistId: string, kind: ContentKind): boolean {
  const cached = kind === "live" ? hasCachedLiveChannels(playlistId) : !!getCached(playlistId, kind)
  return isKindReadyFor(isKindEnabledFor(playlistId, kind), cached)
}
