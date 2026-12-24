import { createDwellScheduler } from "@/scripts/lib/recent-dwell.ts"
import { log } from "@/scripts/lib/log.ts"

export interface LiveRecentEntry {
  playlistId: string
  id: number | string
  name: string
  logo?: string | null
}

const scheduler = createDwellScheduler<LiveRecentEntry>(
  (entry) => {
    void (async () => {
      try {
        const { ensureLoaded, pushRecent } = await import("@/scripts/lib/preferences.js")
        await ensureLoaded()
        pushRecent(entry.playlistId, "live", entry.id as number, entry.name, entry.logo || null)
      } catch (err) {
        log.warn("[xt:live-recent] write failed:", err)
      }
    })()
  },
  (entry) => `${entry.playlistId}\u0000${entry.id}`
)

/** Normalizes a stringified channel id back to the numeric form local playback records. */
export function recentChannelId(id: number | string): number | string {
  const numericId = Number(id)
  return Number.isFinite(numericId) && String(id).trim() !== "" ? numericId : id
}

export function scheduleLiveRecent(entry: LiveRecentEntry): void {
  if (!entry.playlistId || entry.id == null) return
  scheduler.schedule({ ...entry, id: recentChannelId(entry.id) })
}

export function settleLiveRecent(): void {
  scheduler.settle()
}

export function cancelLiveRecent(): void {
  scheduler.cancel()
}
