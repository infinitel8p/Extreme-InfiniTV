// Parses and maps raw Xtream JSON and M3U text off the main thread.

import {
  mapXtreamLiveRows,
  mapXtreamVodRows,
  mapXtreamSeriesRows,
  unwrapRows,
} from "@/scripts/lib/catalog-mappers.js"
import { buildM3UPlaylist, type M3USourceHints, type M3UChannelLabels } from "@/scripts/lib/m3u-channels.ts"
import { isTrustedWorkerMessage } from "@/scripts/lib/worker-origin.ts"

export type CatalogIngestKind = "live" | "vod" | "series"

export interface XtreamIngestRequest {
  type: "ingest"
  requestId: number
  kind: CatalogIngestKind
  streams: ArrayBuffer
  categories: Array<[string, string]>
  fallbackCategory?: string
}

export interface M3UIngestRequest {
  type: "m3u"
  requestId: number
  text: string
  hints: M3USourceHints
  labels: M3UChannelLabels
}

export type CatalogIngestRequest = XtreamIngestRequest | M3UIngestRequest

export interface CatalogIngestResponse {
  requestId: number
  rows?: unknown[]
  error?: string
  epgUrls?: string[]
  // Set on every chunk except the last.
  partial?: boolean
}

export const INGEST_CHUNK_ROWS = 2000

/** Splits a response into messages of at most `chunkRows` rows. */
export function chunkIngestResponse(response: CatalogIngestResponse, chunkRows = INGEST_CHUNK_ROWS): CatalogIngestResponse[] {
  const rows = response.rows
  if (!rows || rows.length <= chunkRows) return [response]
  const messages: CatalogIngestResponse[] = []
  for (let start = 0; start < rows.length; start += chunkRows) {
    const end = Math.min(start + chunkRows, rows.length)
    const isLast = end >= rows.length
    messages.push({
      requestId: response.requestId,
      rows: rows.slice(start, end),
      ...(isLast ? { epgUrls: response.epgUrls } : { partial: true }),
    })
  }
  return messages
}

const ARRAY_KEY_BY_KIND: Record<CatalogIngestKind, "streams" | "movies" | "series"> = {
  live: "streams",
  vod: "movies",
  series: "series",
}

function mapRows(
  kind: CatalogIngestKind,
  rawRows: unknown[],
  categoryMap: Map<string, string>,
  fallbackCategory?: string
): unknown[] {
  if (kind === "live") return mapXtreamLiveRows(rawRows, categoryMap, fallbackCategory)
  if (kind === "vod") return mapXtreamVodRows(rawRows, categoryMap, fallbackCategory)
  return mapXtreamSeriesRows(rawRows, categoryMap, fallbackCategory)
}

/** Pure request handler, exported so tests can drive the worker's message contract directly. */
export function handleIngestRequest(request: CatalogIngestRequest): CatalogIngestResponse {
  try {
    if (request.type === "m3u") {
      const { rows, epgUrls } = buildM3UPlaylist(request.text, request.hints, request.labels)
      return { requestId: request.requestId, rows, epgUrls }
    }
    const text = new TextDecoder("utf-8").decode(request.streams)
    const parsed = JSON.parse(text)
    const rawRows = unwrapRows(parsed, ARRAY_KEY_BY_KIND[request.kind])
    const categoryMap = new Map(request.categories)
    const rows = mapRows(request.kind, rawRows, categoryMap, request.fallbackCategory)
    return { requestId: request.requestId, rows }
  } catch (error) {
    return { requestId: request.requestId, error: error instanceof Error ? error.message : String(error) }
  }
}

self.addEventListener("message", (event: MessageEvent<CatalogIngestRequest>) => {
  if (!isTrustedWorkerMessage(event)) return
  const request = event.data
  if (!request || (request.type !== "ingest" && request.type !== "m3u")) return
  for (const message of chunkIngestResponse(handleIngestRequest(request))) {
    ;(self as unknown as Worker).postMessage(message)
  }
})
