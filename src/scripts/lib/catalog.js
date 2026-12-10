// Shared catalog fetch + parse + cache

import {
  cachedFetch,
  getCached,
  hydrate as hydrateCache,
  invalidateCustomDependents,
  notifyCatalogRefreshed,
} from "@/scripts/lib/cache.js"
import {
  isLikelyM3USource,
  isLocalM3UHost,
  isCustomHost,
  readLocalM3UContent,
  getEntries,
  getEntryById,
  getActiveEntry,
  getMergedEntries,
  entryToCreds,
  isTauri,
  getEntryDnsOverride,
} from "@/scripts/lib/creds.js"
import {
  parseCategoriesToMap,
  rowsNeedTmdbBackfill,
  rowsNeedGenreBackfill,
} from "@/scripts/lib/catalog-mappers.js"
import { triggerTmdbBackfillOnce } from "@/scripts/lib/tmdb-backfill.ts"
import { providerFetch, streamingText, streamingBytes } from "@/scripts/lib/provider-fetch.js"
import { ingestXtreamBytes, ingestM3UText } from "@/scripts/lib/catalog-ingest-client.ts"
import { buildM3UChannelList, channelsFromEntries } from "@/scripts/lib/m3u-channels.ts"
import { xtreamApiFetch } from "@/scripts/lib/xtream-api.js"
import { memoryConservative } from "@/scripts/tv/motion.ts"
import { ensureUserInfo } from "@/scripts/lib/account-info.js"
import {
  loadCustomDoc,
  resolveCustomChannels,
  collectSourceEntryIds,
} from "@/scripts/lib/custom-playlist.ts"
import { buildLiveStreamUrl } from "@/scripts/lib/stream-urls.ts"
import { t } from "@/scripts/lib/i18n.js"
import { retryWithBackoff, HttpRetryError } from "@/scripts/lib/retry.ts"
import { applyLiveOverrides } from "@/scripts/lib/live-catalog.ts"
import { log } from "@/scripts/lib/log.js"
import { yieldToMainThread } from "@/scripts/lib/yield-main.ts"
import { CHANNELS_TTL_MS, VOD_TTL_MS, SERIES_TTL_MS } from "@/scripts/lib/catalog-ttl.ts"
import { isKindEnabled } from "@/scripts/lib/entry-kinds.ts"

export { CHANNELS_TTL_MS, VOD_TTL_MS, SERIES_TTL_MS }

const EVT_WARMED = "xt:catalog-warmed"
const EVT_WARMING_START = "xt:catalog-warming-start"
const EVT_WARMING_PROGRESS = "xt:catalog-warming-progress"
const EVT_WARMING_BYTES = "xt:catalog-warming-bytes"

function dispatch(name, detail) {
  try {
    document.dispatchEvent(new CustomEvent(name, { detail }))
  } catch {}
}

/** Build an onProgress callback that throttles to ~one event per animation
 *  frame and dispatches xt:catalog-warming-bytes for the warming indicator. */
function makeBytesEmitter(playlistId, kind) {
  let raf = 0
  let lastBytes = 0
  let lastTotal = 0
  let pending = false
  return (received, total) => {
    lastBytes = received
    lastTotal = total
    if (pending) return
    pending = true
    raf = requestAnimationFrame(() => {
      pending = false
      raf = 0
      dispatch(EVT_WARMING_BYTES, {
        playlistId,
        kind,
        bytes: lastBytes,
        total: lastTotal,
      })
    })
  }
}

// ---------------------------------------------------------------------------
// Live (Xtream + M3U)
// ---------------------------------------------------------------------------
async function fetchLiveCategoryMap(playlistId, dns) {
  const r = await xtreamApiFetch("get_live_categories", {}, { entryId: playlistId, dns })
  if (!r.ok) throw new HttpRetryError(r.status, `live_categories ${r.status}`)
  const data = await r.json().catch((err) => {
    log.warn("[xt:catalog] live categories parse failed:", err?.message || err)
    return []
  })
  return parseCategoriesToMap(data)
}

/** Builds the channel list from already-parsed M3U entries, for callers that parsed once upstream. */
export function channelListFromEntries(entries) {
  return channelsFromEntries(entries, t("stream.uncategorized") || "Uncategorized")
}

function m3uLabels() {
  return {
    uncategorized: t("stream.uncategorized") || "Uncategorized",
    directStream: t("stream.directStream") || "Live stream",
  }
}

/** @param {import("@/scripts/lib/m3u-parser.ts").M3UEntry[]} [preParsedEntries] skips the internal parseM3U call when the caller already parsed `text`. */
export function m3uToChannelList(text, sourceUrl, streamHeaders, logo, manifestType, drmScheme, licenseKey, preParsedEntries) {
  return buildM3UChannelList(
    text,
    { sourceUrl, streamHeaders, logo, manifestType, drmScheme, licenseKey },
    m3uLabels(),
    preParsedEntries
  )
}

/** Parses + maps an M3U body off the main thread; also stores the header-derived EPG urls. */
export async function ingestM3UPlaylist(playlistId, text, entryForPlaylist, sourceUrl) {
  const { rows, epgUrls } = await ingestM3UText(
    text,
    {
      sourceUrl,
      streamHeaders: entryForPlaylist?.streamHeaders,
      logo: entryForPlaylist?.logo,
      manifestType: entryForPlaylist?.manifestType,
      drmScheme: entryForPlaylist?.drmScheme,
      licenseKey: entryForPlaylist?.licenseKey,
    },
    m3uLabels()
  )
  // Comma-joined; epg-data.js splits it back apart on read.
  try {
    if (epgUrls.length) localStorage.setItem(`xt_m3u_epg:${playlistId}`, epgUrls.join(","))
  } catch {}
  return rows
}

/** Build the source pools a custom playlist's channels resolve against, hydrating each referenced entry's own live catalog through the normal cached path. */
export async function buildCustomSourcePools(doc, opts = {}) {
  const sourceEntryIds = collectSourceEntryIds(doc)
  const entries = await getEntries()
  const pools = new Map()
  await Promise.all(
    sourceEntryIds.map(async (sourceEntryId) => {
      const sourceEntry = entries.find((entry) => entry._id === sourceEntryId)
      // Custom sources would recurse into ensureLive and deadlock on cachedFetch's in-flight dedup.
      if (!sourceEntry || sourceEntry.type === "custom") return
      let channels
      try {
        // includeHidden: hiding a channel in its provider playlist must not orphan
        // a custom playlist that curated it.
        channels = await ensureLive(entryToCreds(sourceEntry), sourceEntryId, {
          ...opts,
          includeHidden: true,
          dns: getEntryDnsOverride(sourceEntry),
        })
      } catch (err) {
        log.warn("[xt:catalog] custom playlist source hydration failed:", sourceEntryId, err?.message || err)
        return
      }
      if (sourceEntry.type === "xtream") {
        pools.set(sourceEntryId, {
          kind: "xtream",
          channels,
          // Re-derived per call so a mirror failover is reflected in the stream URL.
          buildUrl: (streamId) => {
            const sourceCreds = entryToCreds(sourceEntry)
            return buildLiveStreamUrl(sourceCreds, streamId, sourceCreds.liveContainer)
          },
        })
      } else {
        pools.set(sourceEntryId, { kind: "m3u", channels })
      }
    })
  )
  return pools
}

/** Adds sourceEntryId/sourceStreamId to xtream custom channels for mirror failover. */
export function stampCustomSourceIdentity(resolvedChannels, doc) {
  const docChannelsById = new Map((doc?.channels || []).map((channel) => [channel.id, channel]))
  return resolvedChannels.map((channel) => {
    const source = docChannelsById.get(channel.id)?.sources?.[0]
    if (source?.kind !== "xtream") return channel
    return { ...channel, sourceEntryId: source.entryId, sourceStreamId: source.streamId }
  })
}

async function fetchCustomLiveChannels(playlistId, opts = {}) {
  const doc = await loadCustomDoc(playlistId)
  const pools = await buildCustomSourcePools(doc, opts)
  return stampCustomSourceIdentity(resolveCustomChannels(doc, pools), doc)
}

export async function ensureLive(creds, playlistId, opts = {}) {
  const ensureStartedAt = performance.now()
  const entryForPlaylist = (await getEntries()).find((entry) => entry._id === playlistId)
  if (!isKindEnabled(entryForPlaylist, "live")) return []
  const isM3U = isLikelyM3USource(creds.host, creds.user, creds.pass)
  const kind = isM3U ? "m3u" : "live"
  if (isTauri) {
    try {
      const { awaitNativeKind } = await import("@/scripts/lib/warmup-native.ts")
      await awaitNativeKind(playlistId, kind)
    } catch (err) {
      log.warn("[xt:catalog] await native kind failed:", err?.message || err)
    }
  }
  const dns = opts.dns !== undefined ? opts.dns : getEntryDnsOverride(entryForPlaylist)
  const onBytes = makeBytesEmitter(playlistId, "live")
  let liveCategoryCount = null
  const { data, fromCache, stale } = await cachedFetch(playlistId, kind, CHANNELS_TTL_MS, () => retryWithBackoff(async () => {
    if (isM3U) {
      if (isCustomHost(creds.host)) {
        return fetchCustomLiveChannels(playlistId, opts)
      }
      let text
      if (isLocalM3UHost(creds.host)) {
        text = await readLocalM3UContent(creds.host)
        try { onBytes(text.length, text.length) } catch {}
      } else {
        const r = await providerFetch(creds.host, { logKind: "playlist", dns })
        if (!r.ok) throw new HttpRetryError(r.status, `M3U ${r.status}`)
        text = await streamingText(r, onBytes)
      }
      return ingestM3UPlaylist(playlistId, text, entryForPlaylist, creds.host)
    }
    const catMap = await fetchLiveCategoryMap(playlistId, dns)
    liveCategoryCount = catMap.size
    const r = await xtreamApiFetch("get_live_streams", {}, { entryId: playlistId, dns })
    const bytes = await streamingBytes(r, onBytes)
    if (!r.ok) throw new HttpRetryError(r.status, `live_streams ${r.status}`)
    return ingestXtreamBytes("live", bytes, Array.from(catMap), t("stream.uncategorized") || "Uncategorized")
  }), { force: !!opts.force })
  if (opts.force) await yieldToMainThread()
  const result = applyLiveOverrides(data || [], playlistId, isM3U, opts)
  log.debug("[xt:catalog] ensureLive done", `id=${playlistId} source=${fromCache ? (stale ? "idb-cache-stale" : "idb-cache") : "network"} items=${result.length} categories=${liveCategoryCount ?? "n/a"} ms=${Math.round(performance.now() - ensureStartedAt)}`)
  return result
}

// ---------------------------------------------------------------------------
// VOD
// ---------------------------------------------------------------------------
async function fetchVodCategoryMap(playlistId, dns) {
  const r = await xtreamApiFetch("get_vod_categories", {}, { entryId: playlistId, dns })
  if (!r.ok) throw new HttpRetryError(r.status, `vod_categories ${r.status}`)
  const data = await r.json().catch((err) => {
    log.warn("[xt:catalog] vod categories parse failed:", err?.message || err)
    return []
  })
  return parseCategoriesToMap(data)
}

export async function ensureVod(creds, playlistId, opts = {}) {
  if (!creds?.user || !creds?.pass) return []
  const ensureStartedAt = performance.now()
  const entryForPlaylist = (await getEntries()).find((entry) => entry._id === playlistId)
  if (!isKindEnabled(entryForPlaylist, "vod")) return []
  if (isTauri) {
    try {
      const { awaitNativeKind } = await import("@/scripts/lib/warmup-native.ts")
      await awaitNativeKind(playlistId, "vod")
    } catch (err) {
      log.warn("[xt:catalog] await native kind failed:", err?.message || err)
    }
  }
  const dns = opts.dns !== undefined ? opts.dns : getEntryDnsOverride(entryForPlaylist)
  const onBytes = makeBytesEmitter(playlistId, "vod")
  let vodCategoryCount = null
  const fetcher = () => retryWithBackoff(async () => {
    const catMap = await fetchVodCategoryMap(playlistId, dns)
    vodCategoryCount = catMap.size
    const r = await xtreamApiFetch("get_vod_streams", {}, { entryId: playlistId, dns })
    const bytes = await streamingBytes(r, onBytes)
    if (!r.ok) throw new HttpRetryError(r.status, `vod_streams ${r.status}`)
    return ingestXtreamBytes("vod", bytes, Array.from(catMap), t("stream.uncategorized") || "Uncategorized")
  })
  const { data, fromCache, stale } = await cachedFetch(playlistId, "vod", VOD_TTL_MS, fetcher, { force: !!opts.force })
  if (!opts.force && rowsNeedTmdbBackfill(data)) {
    triggerTmdbBackfillOnce(playlistId, "vod", VOD_TTL_MS, fetcher)
  }
  const result = data || []
  log.debug("[xt:catalog] ensureVod done", `id=${playlistId} source=${fromCache ? (stale ? "idb-cache-stale" : "idb-cache") : "network"} items=${result.length} categories=${vodCategoryCount ?? "n/a"} ms=${Math.round(performance.now() - ensureStartedAt)}`)
  return result
}

// ---------------------------------------------------------------------------
// Series
// ---------------------------------------------------------------------------
async function fetchSeriesCategoryMap(playlistId, dns) {
  const r = await xtreamApiFetch("get_series_categories", {}, { entryId: playlistId, dns })
  if (!r.ok) throw new HttpRetryError(r.status, `series_categories ${r.status}`)
  const data = await r.json().catch((err) => {
    log.warn("[xt:catalog] series categories parse failed:", err?.message || err)
    return []
  })
  return parseCategoriesToMap(data)
}

export async function ensureSeries(creds, playlistId, opts = {}) {
  if (!creds?.user || !creds?.pass) return []
  const ensureStartedAt = performance.now()
  const entryForPlaylist = (await getEntries()).find((entry) => entry._id === playlistId)
  if (!isKindEnabled(entryForPlaylist, "series")) return []
  if (isTauri) {
    try {
      const { awaitNativeKind } = await import("@/scripts/lib/warmup-native.ts")
      await awaitNativeKind(playlistId, "series")
    } catch (err) {
      log.warn("[xt:catalog] await native kind failed:", err?.message || err)
    }
  }
  const dns = opts.dns !== undefined ? opts.dns : getEntryDnsOverride(entryForPlaylist)
  const onBytes = makeBytesEmitter(playlistId, "series")
  let seriesCategoryCount = null
  const fetcher = () => retryWithBackoff(async () => {
    const catMap = await fetchSeriesCategoryMap(playlistId, dns)
    seriesCategoryCount = catMap.size
    const r = await xtreamApiFetch("get_series", {}, { entryId: playlistId, dns })
    const bytes = await streamingBytes(r, onBytes)
    if (!r.ok) throw new HttpRetryError(r.status, `series ${r.status}`)
    return ingestXtreamBytes("series", bytes, Array.from(catMap), t("stream.uncategorized") || "Uncategorized")
  })
  const { data, fromCache, stale } = await cachedFetch(playlistId, "series", SERIES_TTL_MS, fetcher, { force: !!opts.force })
  if (!opts.force && (rowsNeedTmdbBackfill(data) || rowsNeedGenreBackfill(data))) {
    triggerTmdbBackfillOnce(playlistId, "series", SERIES_TTL_MS, fetcher)
  }
  const result = data || []
  log.debug("[xt:catalog] ensureSeries done", `id=${playlistId} source=${fromCache ? (stale ? "idb-cache-stale" : "idb-cache") : "network"} items=${result.length} categories=${seriesCategoryCount ?? "n/a"} ms=${Math.round(performance.now() - ensureStartedAt)}`)
  return result
}

const inflight = new Map()

export async function warmupActive(playlistId, opts = {}) {
  let creds
  let warmupEntry = null
  let pid = playlistId
  try {
    if (!pid) pid = (await getActiveEntry())?._id
    const entry = pid ? await getEntryById(pid) : null
    creds = entry ? entryToCreds(entry) : null
    warmupEntry = entry
  } catch (err) {
    log.warn("[xt:catalog] warmup loadCreds failed:", err?.message || err)
    return { live: [], vod: [], series: [], errors: { creds: "no creds" } }
  }
  if (!creds?.host) {
    return { live: [], vod: [], series: [], errors: { creds: "no creds" } }
  }
  if (!pid) {
    return { live: [], vod: [], series: [], errors: { playlist: "no active" } }
  }

  // Don't dedupe forced refreshes; the user just hit "refresh" expecting
  // a fresh round-trip even if a background warmup is mid-flight.
  if (!opts.force && inflight.has(pid)) return inflight.get(pid)

  const run = (async () => {
    const warmupStartedAt = performance.now()
    const liveOn = isKindEnabled(warmupEntry, "live")
    const vodOn = isKindEnabled(warmupEntry, "vod")
    const seriesOn = isKindEnabled(warmupEntry, "series")
    const activeKinds = [liveOn && "live", vodOn && "vod", seriesOn && "series"].filter(Boolean)
    log.debug("[xt:catalog] warmup start", `id=${pid} kinds=${activeKinds.join(",")} path=${isTauri ? "native" : "js"}`)
    if (isTauri) {
      try {
        const { warmupActiveNative } = await import("@/scripts/lib/warmup-native.ts")
        const nativeResult = await warmupActiveNative(pid, { force: !!opts.force })
        if (nativeResult) return nativeResult
      } catch (err) {
        log.warn("[xt:catalog] native warmup failed, using JS path:", err?.message || err)
      }
    }
    const errors = {}
    const force = !!opts.force
    const isM3U = isLikelyM3USource(creds.host, creds.user, creds.pass)
    const liveKey = isM3U ? "m3u" : "live"

    await Promise.all([
      liveOn && hydrateCache(pid, liveKey),
      vodOn && hydrateCache(pid, "vod"),
      seriesOn && hydrateCache(pid, "series"),
    ])
    const allHot =
      !force &&
      (!liveOn || !!getCached(pid, liveKey)) &&
      (!vodOn || !!getCached(pid, "vod")) &&
      (!seriesOn || !!getCached(pid, "series"))

    if (!allHot) {
      dispatch(EVT_WARMING_START, { playlistId: pid, kinds: activeKinds })
    }
    const wrap = (kind, fn) =>
      fn()
        .then((data) => {
          if (!allHot) {
            dispatch(EVT_WARMING_PROGRESS, {
              playlistId: pid,
              kind,
              status: "done",
              count: Array.isArray(data) ? data.length : 0,
            })
          }
          return data
        })
        .catch((e) => {
          errors[kind] = String(e?.message || e)
          log.warn(`[xt:catalog] ${kind} warmup failed:`, errors[kind])
          if (!allHot) {
            dispatch(EVT_WARMING_PROGRESS, {
              playlistId: pid,
              kind,
              status: "error",
              error: errors[kind],
            })
          }
          return []
        })
    // user_info comes alongside the catalog so download-concurrency caps and the
    // expiration banner are populated without waiting for /settings. Kicked off
    // first, awaited last; failure is ignored - M3U sources have no player_api.
    const userInfoPromise = ensureUserInfo(creds, pid, { force }).catch(() => null)

    const skipped = async () => []
    const runLive = () => (liveOn ? wrap("live", () => ensureLive(creds, pid, { force })) : skipped())
    const runVod = () => (vodOn ? wrap("vod", () => ensureVod(creds, pid, { force })) : skipped())
    const runSeries = () => (seriesOn ? wrap("series", () => ensureSeries(creds, pid, { force })) : skipped())
    let live, vod, series
    if (memoryConservative()) {
      // One kind's worker ingest at a time on a low-memory device instead of three
      // JSON.parse + map passes racing for the same limited heap.
      live = await runLive()
      vod = await runVod()
      series = await runSeries()
    } else {
      ;[live, vod, series] = await Promise.all([runLive(), runVod(), runSeries()])
    }
    await userInfoPromise
    if (force) await invalidateCustomDependents(pid)
    dispatch(EVT_WARMED, { playlistId: pid, errors })
    log.debug("[xt:catalog] warmup done", `id=${pid} totalMs=${Math.round(performance.now() - warmupStartedAt)} live=${live.length} vod=${vod.length} series=${series.length} failed=${Object.keys(errors).join(",") || "none"}`)
    return { live, vod, series, errors }
  })()
    .finally(() => {
      // Hold the in-flight result for a beat so back-to-back callers reuse it.
      setTimeout(() => inflight.delete(pid), 1500)
    })

  inflight.set(pid, run)
  return run
}

export async function warmupMerged(opts = {}) {
  const results = new Map()
  try {
    const entries = await getMergedEntries()
    const activeId = (await getActiveEntry())?._id
    const ordered = [
      ...entries.filter((entry) => entry._id === activeId),
      ...entries.filter((entry) => entry._id !== activeId),
    ]
    for (const entry of ordered) {
      try {
        results.set(entry._id, await warmupActive(entry._id, opts))
      } catch (err) {
        log.warn("[xt:catalog] merged warmup failed:", err?.message || err)
      }
    }
  } catch (err) {
    log.warn("[xt:catalog] merged warmup failed:", err?.message || err)
  }
  return results
}

export const CATALOG_WARMED_EVENT = EVT_WARMED
export const CATALOG_WARMING_START_EVENT = EVT_WARMING_START
export const CATALOG_WARMING_PROGRESS_EVENT = EVT_WARMING_PROGRESS
export const CATALOG_WARMING_BYTES_EVENT = EVT_WARMING_BYTES

const ENSURE_BY_KIND = {
  live: ensureLive,
  vod: ensureVod,
  series: ensureSeries,
}

async function resolveKindCreds(playlistId) {
  let pid = playlistId
  try {
    if (!pid) pid = (await getActiveEntry())?._id
    const entry = pid ? await getEntryById(pid) : null
    const creds = entry ? entryToCreds(entry) : null
    return creds?.host && pid ? { pid, creds, entry } : null
  } catch (err) {
    log.warn("[xt:catalog] refresh loadCreds failed:", err?.message || err)
    return null
  }
}

const inflightRefreshes = new Map()

/**
 * Force a re-fetch of one kind without invalidating first: success overwrites
 * the cached record, failure leaves the old one in place. Never throws.
 * @param {string} playlistId
 * @param {"live" | "vod" | "series"} kind
 * @param {{ silent?: boolean }} [opts] silent skips the warming indicator events
 * @returns {Promise<{ ok: boolean, count: number, error: string | null, httpStatus?: number, skipped?: boolean }>}
 */
export async function refreshCatalogKind(playlistId, kind, opts = {}) {
  if (!ENSURE_BY_KIND[kind]) return { ok: false, count: 0, error: "unsupported kind" }
  const resolved = await resolveKindCreds(playlistId)
  if (!resolved) return { ok: false, count: 0, error: "no creds" }
  if (!isKindEnabled(resolved.entry, kind)) return { ok: false, count: 0, error: "kind disabled", skipped: true }
  const flightKey = `${resolved.pid}:${kind}`
  const existing = inflightRefreshes.get(flightKey)
  if (existing) return existing
  const run = runKindRefresh(resolved.pid, resolved.creds, kind, opts).finally(() => inflightRefreshes.delete(flightKey))
  inflightRefreshes.set(flightKey, run)
  return run
}

async function runKindRefresh(pid, creds, kind, opts) {
  const cacheKind = kind === "live" && isLikelyM3USource(creds.host, creds.user, creds.pass) ? "m3u" : kind

  if (isTauri) {
    try {
      const nativeWarmup = await import("@/scripts/lib/warmup-native.ts")
      const conflict = await nativeWarmup.nativeWarmupConflict(pid, kind)
      if (conflict === "same-kind") {
        const joinStartedAt = Date.now()
        await nativeWarmup.awaitNativeKind(pid, cacheKind)
        const joined = getCached(pid, cacheKind)
        if (Array.isArray(joined?.data) && joined.fetchedAt >= joinStartedAt) {
          await notifyCatalogRefreshed(pid, cacheKind)
          return { ok: true, count: joined.data.length, error: null }
        }
      }
      // A forced native start would cancel a running job, so only start one on a free slot.
      if (conflict === "none") {
        const nativeResult = await nativeWarmup.refreshKindNative(pid, kind, { silent: !!opts.silent })
        if (nativeResult) {
          if (nativeResult.ok) await notifyCatalogRefreshed(pid, cacheKind)
          return nativeResult
        }
      }
    } catch (err) {
      log.warn("[xt:catalog] native refresh failed, using JS path:", err?.message || err)
    }
  }
  if (!opts.silent) dispatch(EVT_WARMING_PROGRESS, { playlistId: pid, kind, status: "pending" })
  try {
    const data = await ENSURE_BY_KIND[kind](creds, pid, { force: true })
    const count = Array.isArray(data) ? data.length : 0
    await notifyCatalogRefreshed(pid, cacheKind)
    if (!opts.silent) dispatch(EVT_WARMING_PROGRESS, { playlistId: pid, kind, status: "done", count })
    return { ok: true, count, error: null }
  } catch (err) {
    const message = String(err?.message || err)
    log.warn(`[xt:catalog] refresh ${kind} failed:`, message)
    if (!opts.silent) dispatch(EVT_WARMING_PROGRESS, { playlistId: pid, kind, status: "error", error: message })
    const httpStatus = Number.isFinite(err?.status) ? err.status : undefined
    return { ok: false, count: 0, error: message, httpStatus }
  }
}

/** Force a re-fetch of one kind. Used by the warming indicator's retry chip. */
export async function retryWarmupKind(playlistId, kind) {
  return refreshCatalogKind(playlistId, kind)
}
