import { isKindReady, isKindEnabledFor } from "@/scripts/lib/kind-ready.ts"
import { takeLastOpenedEntry, type TvView, type TvViewContext } from "@/scripts/tv/router"
import { navigate } from "astro:transitions/client"
import { t, LOCALE_EVENT, getActiveLocale } from "@/scripts/lib/i18n"
import { filterRowsByCategoryPrefs, CATEGORY_PREFS_EVENTS } from "@/scripts/lib/category-visibility.ts"
import {
  getActiveEntry,
  getMergedEntries,
  entryToCreds,
  loadCreds,
  isLikelyM3USource,
} from "@/scripts/lib/creds.js"
import { detailHrefFor } from "@/scripts/lib/detail-href.ts"
import { remountOnMergedChange } from "@/scripts/tv/merged-remount"
import {
  ensureLoaded as ensurePrefsLoaded,
  getContinueWatching,
  getMergedContinueWatching,
  getMergedRecents,
  getGlobalFavorites,
  getFavoriteMeta,
  getWatchlist,
  clearProgress,
  getRecents,
} from "@/scripts/lib/preferences.js"
import { getCached, hydrate as hydrateCache } from "@/scripts/lib/cache.js"
import { readCachedLiveChannels, ensureOverridesReady } from "@/scripts/lib/live-catalog.ts"
import {
  getHubStrips,
  HUB_STRIPS_EVENT,
  getLanguageGroupingEnabled,
  LANGUAGE_GROUPING_EVENT,
  CONTENT_LANGUAGE_EVENT,
} from "@/scripts/lib/app-settings.js"
import { kindLabel } from "@/scripts/lib/kinds.ts"
import {
  getSharedGroupingIndex,
  isLanguageGroupingExplicitlyEnabled,
  type CatalogGroupingIndex,
} from "@/scripts/lib/language-groups.ts"
import { buildLanguageChips, setLanguageChipsOffset, LANGUAGE_CHIPS_CLASS } from "@/scripts/lib/entry-card.ts"
import {
  loadProgrammes,
  getProgrammesSync,
  getNowNextForChannel,
  EPG_LOADED_EVENT,
  EPG_OFFSET_EVENT,
} from "@/scripts/lib/epg-data.js"
import {
  tvEpgSource,
  toXtreamCreds,
  tvShortEpgCache,
  shortEpgNowNextSlot,
  TV_EPG_SOURCE_CHANGED_EVENT,
  type TvEpgSource,
} from "@/scripts/tv/epg-source"
import type { XtreamCreds, ShortEpgNowNext } from "@/scripts/lib/short-epg.ts"
import { debounce } from "@/scripts/lib/debounce.ts"
import { formatTimeRange } from "@/scripts/lib/now-next"
import { keepFocusedInView } from "@/scripts/tv/focus"
import { getHubMarqueeEnabled } from "@/scripts/lib/app-settings.js"
import { createHero, HERO_FOCUS_KEY, type HeroItem, type HeroHandle } from "@/scripts/tv/ui/hero"
import { createRail, type RailHandle } from "@/scripts/tv/ui/rail"
import {
  cardFocusKey,
  formatCardMeta,
  nameReturningCard,
  type CardItem,
  type CardKind,
  type PosterCardItem,
  type LiveCardItem,
} from "@/scripts/tv/ui/card"
import { resumeContinueWatchingRow, type ContinueWatchingRow } from "@/scripts/tv/resume-playback.ts"
import { isPlaybackActive } from "@/scripts/tv/playback.ts"
import { neighboursOf, warmImageUrl, warmCachedImageUrl } from "@/scripts/tv/prefetch"
import type { ImgKind } from "@/scripts/lib/img-scale.ts"
import {
  heavyEffectsAllowed,
  memoryConservative,
  epgLoadWindow,
  EPG_NOW_NEXT_REFRESH_MS,
} from "@/scripts/tv/motion"
import { createActionSheet, type ActionSheetHandle, type ActionSheetItem } from "@/scripts/tv/ui/action-sheet.ts"
import { buildCatalogMenuActions } from "@/scripts/tv/rail-card-menu.ts"
import { backdropFromInfoPayload } from "@/scripts/lib/backdrop.ts"
import { peekTitleEnrichment } from "@/scripts/lib/enrichment.ts"
import { interleaveByPlaylist } from "@/scripts/lib/grid-filter.ts"
import { requestVodInfo } from "@/scripts/lib/vod-info.ts"
import { requestSeriesInfo } from "@/scripts/lib/series-seasons.ts"

// Literal so this cache-only page never statically imports catalog.js
const CATALOG_WARMED_EVENT = "xt:catalog-warmed"
const CATALOG_WARMING_START_EVENT = "xt:catalog-warming-start"
const CATALOG_WARMING_PROGRESS_EVENT = "xt:catalog-warming-progress"

const RAIL_ITEM_LIMIT_FULL = 20
const RAIL_ITEM_LIMIT_LITE = 12
const HERO_FOCUS_DEBOUNCE_MS = 80
const HERO_FOCUS_DEBOUNCE_MS_LITE = 350
const VERTICAL_OFFSET_RATIO = 0.4
const CONTINUE_WATCHING_LIVE_CHANNEL_LIMIT = 5
const CONTINUE_WATCHING_LIVE_CHANNEL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const HERO_ROTATION_INTERVAL_MS = 10000
const HERO_BACKDROP_PREFETCH_RADIUS = 1
const RAIL_IMAGE_WARM_COUNT = 4
const RAIL_EAGER_CARD_COUNT = 8
const RAIL_EAGER_FOLD_VIEWPORTS = 1.5

interface HubStrip {
  id: string
  type: string
  kind: string
}

interface CatalogRow {
  id: number | string
  name?: string
  logo?: string | null
  rating?: unknown
  year?: string | number | null
  added?: number
  tmdb?: number | null
}

interface LiveChannelRow {
  id: number | string
  name?: string
  logo?: string | null
  tvgId?: string
  tvgShift?: number
}

interface WatchlistRowMeta {
  ts?: number
  name?: string
  logo?: string | null
}

const RAIL_TITLE_KEY: Record<string, string> = {
  "continue-watching": "hub.strip.continueWatching",
  favorites: "hub.strip.favorites.all",
  "favorites:live": "hub.strip.favorites.live",
  "favorites:vod": "hub.strip.favorites.vod",
  "favorites:series": "hub.strip.favorites.series",
  watchlist: "hub.strip.watchlist.all",
  "watchlist:vod": "hub.strip.watchlist.vod",
  "watchlist:series": "hub.strip.watchlist.series",
  "recently-added": "hub.strip.recentlyAdded.all",
  "recently-added:vod": "hub.strip.recentlyAdded.vod",
  "recently-added:series": "hub.strip.recentlyAdded.series",
}

function metaForCatalogEntry(entry: CatalogRow | undefined): string {
  return entry ? formatCardMeta(entry.year, entry.rating) : ""
}

interface ChipInfoRecord {
  tags: string[]
  variantCount: number
  displayTag: string | null
}

// Lite tier skips the multi-map grouping index unless the user explicitly opted in.
function languageGroupingAllowed(): boolean {
  return memoryConservative() ? isLanguageGroupingExplicitlyEnabled() : getLanguageGroupingEnabled()
}

// The first grouping-index build is the expensive one (~800ms at 176k rows per
// language-groups.ts); on the full tier it's deferred to idle after first paint instead
// of blocking the initial mount, and callers re-decorate once it's ready. Module-level
// (not per mount) since the built index itself is memoized across mounts by catalog identity.
let languageGroupingWarmed = false
let languageGroupingWarmupScheduled = false

function ensureLanguageGroupingWarmupScheduled(onReady: () => void): void {
  if (languageGroupingWarmed || languageGroupingWarmupScheduled) return
  languageGroupingWarmupScheduled = true
  scheduleIdle(() => {
    languageGroupingWarmed = true
    onReady()
  })
}

// One id->row index per catalog array identity, shared by every rail builder in a
// rebuild instead of each one rescanning the same cached catalog array on its own.
// A cache refresh replaces the array reference, so a stale index drops with it.
const rowIndexByCatalog = new WeakMap<object, Map<number, unknown>>()

function rowIndexFor<T extends { id: number | string }>(rows: T[]): Map<number, T> {
  const cached = rowIndexByCatalog.get(rows)
  if (cached) return cached as Map<number, T>
  const index = new Map<number, T>()
  for (const row of rows) {
    const id = Number(row.id)
    if (!index.has(id)) index.set(id, row)
  }
  rowIndexByCatalog.set(rows, index)
  return index
}

/** Picks only the ids a rail needs out of a catalog's id index. */
function pickRowsById<T extends { id: number | string }>(rows: T[], wanted: Set<number>): Map<number, T> {
  const picked = new Map<number, T>()
  if (!wanted.size) return picked
  const index = rowIndexFor(rows)
  for (const id of wanted) {
    const row = index.get(id)
    if (row) picked.set(id, row)
  }
  return picked
}

function chipInfoForEntry(
  entryId: number,
  catalog: CatalogRow[]
): ChipInfoRecord | undefined {
  if (!languageGroupingAllowed() || !catalog.length) return undefined
  // On the full tier the first build is deferred to idle (see ensureLanguageGroupingWarmupScheduled)
  // instead of paying it on the initial mount; the lite tier's rare explicit opt-in stays immediate.
  if (heavyEffectsAllowed() && !languageGroupingWarmed) return undefined
  // The raw cached rows are already GroupableRow-shaped; mapping them made a second full copy
  // of the catalog and a second index, both keyed off that copy.
  const groupingIndex: CatalogGroupingIndex = getSharedGroupingIndex(catalog)
  const groupKey = groupingIndex.keyByEntryId.get(entryId)
  const groupInfo = groupKey ? groupingIndex.groupsByKey.get(groupKey) : null
  if (!groupInfo || groupInfo.entryIds.length < 2) return undefined
  return {
    tags: groupInfo.tags,
    variantCount: groupInfo.entryIds.length,
    displayTag: groupingIndex.tagByEntryId.get(entryId) ?? null,
  }
}

// The home rails render synchronously (no row-windowing), so decorating after setItems is a one-shot pass.
function decorateRailChips(
  rail: RailHandle,
  items: CardItem[],
  chipInfoByFocusKey: Map<string, ChipInfoRecord>
): void {
  if (!chipInfoByFocusKey.size) return
  const cards = rail.el.querySelectorAll<HTMLElement>("[data-focus-key]")
  cards.forEach((card, index) => {
    const item = items[index]
    const info = item && chipInfoByFocusKey.get(cardFocusKey(item.railId, item.kind as CardKind, item.id))
    if (!info) return
    const posterWrap = card.querySelector<HTMLElement>("[data-poster-wrap]")
    if (!posterWrap || posterWrap.querySelector(`.${LANGUAGE_CHIPS_CLASS}`)) return
    const chip = buildLanguageChips(info.tags, info.variantCount, getActiveLocale(), info.displayTag)
    if (!chip) return
    posterWrap.appendChild(chip)
    setLanguageChipsOffset(posterWrap, false)
  })
}

function currentProgrammeFor(
  channel: LiveChannelRow,
  playlistId: string
): { title: string; start: number; stop: number } | null {
  if (liveEpgSourceFor(playlistId) === "short-epg") {
    return shortEpgNowNextSlot(liveNowNextCache.get(liveNowNextCacheKey(playlistId, channel.id)) ?? null, playlistId).current
  }
  const state = getProgrammesSync(playlistId)
  if (!state) return null
  const { current } = getNowNextForChannel(state.programmes, channel, playlistId)
  return current
}

function buildLiveHeroItem(
  railTitle: string,
  item: LiveCardItem,
  channel: LiveChannelRow | undefined,
  playlistId: string
): HeroItem {
  const current = channel ? currentProgrammeFor(channel, playlistId) : null
  if (!current) {
    return {
      eyebrow: railTitle,
      title: item.name,
      meta: kindLabel("live"),
      imageUrl: item.logoUrl,
      imageKind: "logo",
      onActivate: item.onActivate,
    }
  }
  const percent =
    current.stop > current.start
      ? Math.max(0, Math.min(100, ((Date.now() - current.start) / (current.stop - current.start)) * 100))
      : 0
  return {
    eyebrow: railTitle,
    title: item.name,
    meta: t("tv.home.liveNow", { title: current.title, range: formatTimeRange(current.start, current.stop) }),
    progressPercent: percent,
    imageUrl: item.logoUrl,
    imageKind: "logo",
    onActivate: item.onActivate,
  }
}

function resumeHeroMeta(percent: number): string {
  return percent < 1 ? t("hub.strip.continueWatching") : t("tv.home.resumeAt", { percent: Math.round(percent) })
}

// Tracked so a mounted home view can tell a progress tick for the row it just resumed
// apart from an unrelated one, while a playback session elsewhere is still active.
let lastResumeTarget: { playlistId: string; kind: "vod" | "episode"; id: string | number } | null = null

function resumeOrNavigate(playlistId: string, row: ContinueWatchingRow, href: string): void {
  lastResumeTarget = { playlistId, kind: row.kind, id: row.id }
  void resumeContinueWatchingRow(playlistId, row).then((started) => {
    if (!started) void navigate(href)
  })
}

function continueWatchingMenuActions(
  playlistId: string,
  progressKind: "vod" | "episode",
  progressId: string | number,
  resumeRow: ContinueWatchingRow,
  href: string
): ActionSheetItem[] {
  // "Open" should not autoplay, unlike the row's own tap-to-resume href.
  const openHref = href.replace(/[?&]autoplay=1\b/, "")
  return [
    { label: t("detail.action.continue"), onSelect: () => resumeOrNavigate(playlistId, resumeRow, href) },
    { label: t("list.menu.open"), onSelect: () => { void navigate(openHref) } },
    {
      label: t("list.menu.removeContinueWatching"),
      onSelect: () => clearProgress(playlistId, progressKind, progressId),
    },
  ]
}

type BackdropKind = "vod" | "series"
type BackdropRef = { kind: BackdropKind; id: string | number; playlistId?: string }

function backdropCacheKind(kind: BackdropKind, id: string | number): string {
  return kind === "vod" ? `vod_info_${id}` : `series_info_${id}`
}

function cachedBackdropUrl(playlistId: string, kind: BackdropKind, id: string | number): string | null {
  const hit = getCached(playlistId, backdropCacheKind(kind, id))
  return hit ? backdropFromInfoPayload(hit.data) : null
}

function requestBackdropInfo(
  playlistId: string,
  kind: BackdropKind,
  id: string | number,
  signal?: AbortSignal
): Promise<any> {
  // requestSeriesInfo has no abort parameter yet - series hero fetches aren't cancellable.
  return kind === "vod" ? requestVodInfo(playlistId, id, signal) : requestSeriesInfo(playlistId, id)
}

// One AbortController per hero "generation" (a focusKey becoming the hero's current
// backdrop target); a later generation aborts whichever info fetch the previous one
// started instead of letting a stale response race a since-moved-on hero.
let heroGenerationFocusKey: string | null = null
let heroGenerationController: AbortController | null = null

function heroSignalFor(focusKey: string): AbortSignal | undefined {
  if (typeof AbortController === "undefined") return undefined
  if (heroGenerationFocusKey !== focusKey || !heroGenerationController) {
    heroGenerationController?.abort()
    heroGenerationController = new AbortController()
    heroGenerationFocusKey = focusKey
  }
  return heroGenerationController.signal
}

// Cache-only (peekTitleEnrichment never fetches), keyed across the view's lifetime so
// a card revisited later reads the already-resolved banner synchronously.
const bannerUrlByKey = new Map<string, string | null>()

function bannerCacheKey(playlistId: string, kind: BackdropKind, id: string | number): string {
  return `${playlistId}:${kind}:${id}`
}

function ensureBannerLookup(
  playlistId: string,
  kind: BackdropKind,
  id: string | number,
  focusKey: string,
  onResolved: (focusKey: string) => void
): void {
  const key = bannerCacheKey(playlistId, kind, id)
  if (bannerUrlByKey.has(key)) return
  bannerUrlByKey.set(key, null)
  void peekTitleEnrichment(kind === "vod" ? "movie" : "series", playlistId, String(id)).then((enrichment) => {
    const bannerUrl = enrichment?.bannerUrl ?? null
    if (!bannerUrl) return
    bannerUrlByKey.set(key, bannerUrl)
    onResolved(focusKey)
  })
}

/**
 * Cache-first hero image: a TVDB banner first, a real backdrop when the vod_info/
 * series_info entry is already cached, poster otherwise. On a cache miss this also
 * kicks off a lazy, throttled info fetch and calls onResolved(focusKey) once it
 * lands so the caller can re-show the hero - guarded by comparing focusKey against
 * whatever the hero is showing at that moment, so a stale resolve after the hero
 * moved on is a no-op.
 */
function heroBackdropImage(
  playlistId: string,
  kind: BackdropKind,
  id: string | number,
  posterUrl: string | null,
  focusKey: string,
  onResolved: (focusKey: string) => void
): { imageUrl: string | null; imageKind: "banner" | "backdrop" | "poster" } {
  ensureBannerLookup(playlistId, kind, id, focusKey, onResolved)
  const bannerUrl = bannerUrlByKey.get(bannerCacheKey(playlistId, kind, id))
  if (bannerUrl) return { imageUrl: bannerUrl, imageKind: "banner" }
  const cachedUrl = cachedBackdropUrl(playlistId, kind, id)
  if (cachedUrl) return { imageUrl: cachedUrl, imageKind: "backdrop" }
  void requestBackdropInfo(playlistId, kind, id, heroSignalFor(focusKey)).then((data) => {
    if (data && backdropFromInfoPayload(data)) onResolved(focusKey)
  })
  return { imageUrl: posterUrl, imageKind: "poster" }
}

interface LiveRecentEntry {
  id: number
  name?: string
  logo?: string | null
  ts?: number
  playlistId?: string
}

type MergedContinueWatchingRow =
  | { source: "progress"; row: any; ts: number }
  | { source: "live"; row: LiveRecentEntry; ts: number }

/**
 * Continue-watching rows (`updatedAt`) and live recents (`ts`) both carry a real
 * epoch-ms timestamp, so the merge is a plain recency sort across all three kinds.
 * Live channels get their own tighter retention (last 5, max 7 days old) before
 * merging in - movies/episodes keep whatever the progress-retention setting allows.
 */
function mergeContinueWatchingRows(progressRows: any[], liveRecents: LiveRecentEntry[]): MergedContinueWatchingRow[] {
  const cutoffMs = Date.now() - CONTINUE_WATCHING_LIVE_CHANNEL_MAX_AGE_MS
  const recentLiveChannels = liveRecents
    .filter((row) => (row.ts || 0) >= cutoffMs)
    .slice(0, CONTINUE_WATCHING_LIVE_CHANNEL_LIMIT)

  const merged: MergedContinueWatchingRow[] = [
    ...progressRows.map((row) => ({ source: "progress" as const, row, ts: row.updatedAt || 0 })),
    ...recentLiveChannels.map((row) => ({ source: "live" as const, row, ts: row.ts || 0 })),
  ]
  merged.sort((a, b) => b.ts - a.ts)
  return merged.slice(0, railItemLimit())
}

function buildContinueWatchingItems(
  railId: string,
  railTitle: string,
  defaultPlaylistId: string,
  heroBuilders: Map<string, () => HeroItem>,
  backdropRefs: Map<string, BackdropRef>,
  actionSheet: ActionSheetHandle,
  onBackdropResolved: (focusKey: string) => void,
  onLiveNowNextResolved: (focusKey: string) => void
): CardItem[] {
  const mergedMode = homeIsMerged()
  const progressRows = (
    mergedMode
      ? getMergedContinueWatching(homeMergedIds, railItemLimit())
      : getContinueWatching(defaultPlaylistId, railItemLimit())
  ) as any[]
  const liveRecents = (
    mergedMode ? getMergedRecents(homeMergedIds, "live") : getRecents(defaultPlaylistId, "live")
  ) as LiveRecentEntry[]
  const merged = mergeContinueWatchingRows(progressRows, liveRecents)

  const wantedVodByPlaylist = new Map<string, Set<number>>()
  const wantedLiveByPlaylist = new Map<string, Set<number>>()
  for (const entry of merged) {
    const owner = entry.row.playlistId ?? defaultPlaylistId
    if (entry.source === "progress" && entry.row.kind === "vod") {
      const bucket = wantedVodByPlaylist.get(owner) ?? new Set<number>()
      bucket.add(Number(entry.row.id))
      wantedVodByPlaylist.set(owner, bucket)
    } else if (entry.source === "live") {
      const bucket = wantedLiveByPlaylist.get(owner) ?? new Set<number>()
      bucket.add(Number(entry.row.id))
      wantedLiveByPlaylist.set(owner, bucket)
    }
  }
  const vodByPlaylist = new Map<string, Map<number, CatalogRow>>()
  for (const [owner, wanted] of wantedVodByPlaylist) {
    vodByPlaylist.set(owner, pickRowsById((getCached(owner, "vod")?.data || []) as CatalogRow[], wanted))
  }
  const liveByPlaylist = new Map<string, Map<number, LiveChannelRow>>()
  for (const [owner, wanted] of wantedLiveByPlaylist) {
    liveByPlaylist.set(owner, pickRowsById(readCachedLiveChannels(owner) as LiveChannelRow[], wanted))
  }
  const items: CardItem[] = []

  for (const entry of merged) {
    const playlistId: string = entry.row.playlistId ?? defaultPlaylistId
    if (entry.source === "live") {
      const recent = entry.row
      const channel = liveByPlaylist.get(playlistId)?.get(Number(recent.id))
      const name = channel?.name || recent.name || kindLabel("live")
      const logoUrl = channel?.logo ?? recent.logo ?? null
      const href = liveHref(playlistId, recent.id)
      const item: LiveCardItem = {
        railId,
        kind: "live",
        id: homeCardId(playlistId, recent.id),
        name,
        logoUrl,
        nowTitle: channel ? currentProgrammeFor(channel, playlistId)?.title || "" : "",
        ariaLabel: t("tv.aria.watch", { name }),
        onActivate: () => {
          void navigate(href)
        },
        onLongPress: () =>
          actionSheet.open(
            name,
            buildCatalogMenuActions({ kind: "live", id: recent.id, name, logo: logoUrl, playlistId, href })
          ),
      }
      items.push(item)
      const liveFocusKey = cardFocusKey(railId, "live", item.id)
      liveRefByFocusKey.set(liveFocusKey, { playlistId, id: recent.id })
      heroBuilders.set(liveFocusKey, () => buildLiveHeroItem(railTitle, item, channel, playlistId))
      if (channel && liveEpgSourceFor(playlistId) === "short-epg") {
        requestLiveNowNext(channel, playlistId, liveFocusKey, onLiveNowNextResolved)
      }
      continue
    }

    const row = entry.row
    const percent = row.duration > 0 ? Math.max(0, Math.min(100, (row.position / row.duration) * 100)) : 0

    if (row.kind === "vod") {
      const movie = vodByPlaylist.get(playlistId)?.get(Number(row.id))
      const name = row.name || movie?.name || t("list.movieFallback", { id: row.id })
      const posterUrl = row.logo || movie?.logo || null
      const href = detailHrefFor("vod", row.id, { tv: true, playlistId: scopedPlaylistId(playlistId), autoplay: true })
      const resumeRow: ContinueWatchingRow = { kind: "vod", id: row.id, position: row.position, name, logo: posterUrl }
      const openMenu = () =>
        actionSheet.open(name, continueWatchingMenuActions(playlistId, "vod", row.id, resumeRow, href))
      const item: PosterCardItem = {
        railId,
        kind: "vod",
        id: homeCardId(playlistId, row.id),
        name,
        href,
        posterUrl,
        meta: kindLabel("vod"),
        ariaLabel: t("tv.aria.resume", { name }),
        progressPercent: percent,
        onActivate: () => resumeOrNavigate(playlistId, resumeRow, href),
        onLongPress: openMenu,
      }
      items.push(item)
      const vodFocusKey = cardFocusKey(railId, "vod", item.id)
      backdropRefs.set(vodFocusKey, { kind: "vod", id: row.id, playlistId })
      heroBuilders.set(vodFocusKey, () => {
        const backdrop = heroBackdropImage(playlistId, "vod", row.id, posterUrl, vodFocusKey, onBackdropResolved)
        return {
          eyebrow: railTitle,
          title: name,
          meta: resumeHeroMeta(percent),
          progressPercent: percent,
          imageUrl: backdrop.imageUrl,
          imageKind: backdrop.imageKind,
          ariaLabel: t("tv.aria.resume", { name }),
          onActivate: () => resumeOrNavigate(playlistId, resumeRow, href),
        }
      })
      continue
    }

    const seasonLabel = row.season != null ? `S${row.season}` : ""
    const episodeLabel = row.episodeNum != null ? `E${row.episodeNum}` : ""
    const tag = seasonLabel + episodeLabel || kindLabel("series")
    const name = row.episodeTitle || row.seriesName || t("list.seriesFallback", { id: row.id })
    const posterUrl = row.seriesLogo || null
    const href =
      row.seriesId != null
        ? detailHrefFor("series", row.seriesId, { tv: true, playlistId: scopedPlaylistId(playlistId) }) +
          `&season=${encodeURIComponent(String(row.season ?? ""))}` +
          `&episode=${encodeURIComponent(String(row.episodeNum ?? ""))}`
        : "#"
    const resumeRow: ContinueWatchingRow = {
      kind: "episode",
      id: row.id,
      seriesId: row.seriesId,
      seriesName: row.seriesName,
      seriesLogo: posterUrl,
      name: row.episodeTitle,
    }
    const openMenu = () =>
      actionSheet.open(name, continueWatchingMenuActions(playlistId, "episode", row.id, resumeRow, href))
    const item: PosterCardItem = {
      railId,
      kind: "episode",
      id: homeCardId(playlistId, row.id),
      name,
      href,
      posterUrl,
      meta: row.seriesName ? `${row.seriesName} · ${tag}` : tag,
      ariaLabel: t("tv.aria.resume", { name }),
      progressPercent: percent,
      onActivate: () => resumeOrNavigate(playlistId, resumeRow, href),
      onLongPress: openMenu,
    }
    items.push(item)
    const episodeFocusKey = cardFocusKey(railId, "episode", item.id)
    if (row.seriesId != null) backdropRefs.set(episodeFocusKey, { kind: "series", id: row.seriesId, playlistId })
    heroBuilders.set(episodeFocusKey, () => {
      const backdrop =
        row.seriesId != null
          ? heroBackdropImage(playlistId, "series", row.seriesId, posterUrl, episodeFocusKey, onBackdropResolved)
          : { imageUrl: posterUrl, imageKind: "poster" as const }
      return {
        eyebrow: railTitle,
        title: name,
        meta: resumeHeroMeta(percent),
        progressPercent: percent,
        imageUrl: backdrop.imageUrl,
        imageKind: backdrop.imageKind,
        ariaLabel: t("tv.aria.resume", { name }),
        onActivate: () => resumeOrNavigate(playlistId, resumeRow, href),
      }
    })
  }

  return items
}

function buildFavoritesItems(
  railId: string,
  railTitle: string,
  filterKind: string,
  playlistId: string,
  heroBuilders: Map<string, () => HeroItem>,
  backdropRefs: Map<string, BackdropRef>,
  chipInfoByFocusKey: Map<string, ChipInfoRecord>,
  actionSheet: ActionSheetHandle,
  onBackdropResolved: (focusKey: string) => void,
  onLiveNowNextResolved: (focusKey: string) => void
): CardItem[] {
  const raw = (getGlobalFavorites(playlistId) as Array<{ kind: "live" | "vod" | "series"; id: number }>).filter(
    (entry) => filterKind === "all" || entry.kind === filterKind
  )
  const shown = raw.slice(0, railItemLimit())
  const wantedIds = (wantedKind: string) =>
    new Set<number>(shown.filter((entry) => entry.kind === wantedKind).map((entry) => Number(entry.id)))
  const vodRows = (getCached(playlistId, "vod")?.data || []) as CatalogRow[]
  const seriesRows = (getCached(playlistId, "series")?.data || []) as CatalogRow[]
  const liveWanted = wantedIds("live")
  const liveById = liveWanted.size
    ? pickRowsById(readCachedLiveChannels(playlistId) as LiveChannelRow[], liveWanted)
    : new Map<number, LiveChannelRow>()
  const vodById = pickRowsById(vodRows, wantedIds("vod"))
  const seriesById = pickRowsById(seriesRows, wantedIds("series"))

  const items: CardItem[] = []
  for (const fav of shown) {
    if (fav.kind === "live") {
      const channel = liveById.get(Number(fav.id))
      const meta = getFavoriteMeta(playlistId, "live", fav.id)
      const name = meta?.name || channel?.name || kindLabel("live")
      const logoUrl = meta?.logo ?? channel?.logo ?? null
      const href = liveHref(playlistId, fav.id)
      const item: LiveCardItem = {
        railId,
        kind: "live",
        id: homeCardId(playlistId, fav.id),
        name,
        logoUrl,
        nowTitle: channel ? currentProgrammeFor(channel, playlistId)?.title || "" : "",
        ariaLabel: t("tv.aria.watch", { name }),
        onActivate: () => {
          void navigate(href)
        },
        onLongPress: () =>
          actionSheet.open(
            name,
            buildCatalogMenuActions({ kind: "live", id: fav.id, name, logo: logoUrl, playlistId, href })
          ),
      }
      items.push(item)
      const liveFocusKey = cardFocusKey(railId, "live", item.id)
      liveRefByFocusKey.set(liveFocusKey, { playlistId, id: fav.id })
      heroBuilders.set(liveFocusKey, () => buildLiveHeroItem(railTitle, item, channel, playlistId))
      if (channel && liveEpgSourceFor(playlistId) === "short-epg") {
        requestLiveNowNext(channel, playlistId, liveFocusKey, onLiveNowNextResolved)
      }
      continue
    }

    const lookup = fav.kind === "vod" ? vodById.get(Number(fav.id)) : seriesById.get(Number(fav.id))
    const meta = getFavoriteMeta(playlistId, fav.kind, fav.id)
    const fallbackKey = fav.kind === "vod" ? "list.movieFallback" : "list.seriesFallback"
    const name = meta?.name || lookup?.name || t(fallbackKey, { id: fav.id })
    const posterUrl = meta?.logo ?? lookup?.logo ?? null
    const href = detailHrefFor(fav.kind, fav.id, { tv: true, playlistId: scopedPlaylistId(playlistId) })
    const item: PosterCardItem = {
      railId,
      kind: fav.kind,
      id: homeCardId(playlistId, fav.id),
      name,
      href,
      posterUrl,
      meta: metaForCatalogEntry(lookup),
      ariaLabel: t("tv.aria.open", { name }),
      onLongPress: () =>
        actionSheet.open(
          name,
          buildCatalogMenuActions({ kind: fav.kind, id: fav.id, name, logo: posterUrl, playlistId, href })
        ),
    }
    items.push(item)
    const favFocusKey = cardFocusKey(railId, fav.kind as CardKind, item.id)
    const favKind = fav.kind
    backdropRefs.set(favFocusKey, { kind: fav.kind, id: fav.id, playlistId })
    heroBuilders.set(favFocusKey, () => {
      const backdrop = heroBackdropImage(playlistId, favKind, fav.id, posterUrl, favFocusKey, onBackdropResolved)
      return {
        eyebrow: railTitle,
        title: name,
        meta: metaForCatalogEntry(lookup),
        imageUrl: backdrop.imageUrl,
        imageKind: backdrop.imageKind,
        onActivate: () => {
          void navigate(href)
        },
      }
    })
    const chipInfo = chipInfoForEntry(Number(fav.id), fav.kind === "vod" ? vodRows : seriesRows)
    if (chipInfo) chipInfoByFocusKey.set(favFocusKey, chipInfo)
  }
  return items
}

function buildWatchlistItems(
  railId: string,
  railTitle: string,
  filterKind: string,
  playlistId: string,
  heroBuilders: Map<string, () => HeroItem>,
  backdropRefs: Map<string, BackdropRef>,
  chipInfoByFocusKey: Map<string, ChipInfoRecord>,
  actionSheet: ActionSheetHandle,
  onBackdropResolved: (focusKey: string) => void
): CardItem[] {
  const kinds: Array<"vod" | "series"> = filterKind === "all" ? ["vod", "series"] : [filterKind as "vod" | "series"]
  const vodRows = (getCached(playlistId, "vod")?.data || []) as CatalogRow[]
  const seriesRows = (getCached(playlistId, "series")?.data || []) as CatalogRow[]

  const rows: Array<{ kind: "vod" | "series"; id: number; ts: number; meta: WatchlistRowMeta }> = []
  for (const kind of kinds) {
    const bag = getWatchlist(playlistId, kind) as Record<string, WatchlistRowMeta>
    for (const [stringId, meta] of Object.entries(bag)) {
      rows.push({ kind, id: Number(stringId), ts: meta?.ts || 0, meta })
    }
  }
  rows.sort((left, right) => right.ts - left.ts)

  const shown = rows.slice(0, railItemLimit())
  const wantedIds = (wantedKind: "vod" | "series") =>
    new Set<number>(shown.filter((row) => row.kind === wantedKind).map((row) => row.id))
  const vodById = pickRowsById(vodRows, wantedIds("vod"))
  const seriesById = pickRowsById(seriesRows, wantedIds("series"))

  const items: CardItem[] = []
  for (const row of shown) {
    const lookup = row.kind === "vod" ? vodById.get(row.id) : seriesById.get(row.id)
    const fallbackKey = row.kind === "vod" ? "list.movieFallback" : "list.seriesFallback"
    const name = row.meta?.name || lookup?.name || t(fallbackKey, { id: row.id })
    const posterUrl = row.meta?.logo ?? lookup?.logo ?? null
    const href = detailHrefFor(row.kind, row.id, { tv: true, playlistId: scopedPlaylistId(playlistId) })
    const item: PosterCardItem = {
      railId,
      kind: row.kind,
      id: homeCardId(playlistId, row.id),
      name,
      href,
      posterUrl,
      meta: metaForCatalogEntry(lookup),
      ariaLabel: t("tv.aria.open", { name }),
      onLongPress: () =>
        actionSheet.open(
          name,
          buildCatalogMenuActions({ kind: row.kind, id: row.id, name, logo: posterUrl, playlistId, href, includeWatchlist: true })
        ),
    }
    items.push(item)
    const watchlistFocusKey = cardFocusKey(railId, row.kind, item.id)
    backdropRefs.set(watchlistFocusKey, { kind: row.kind, id: row.id, playlistId })
    heroBuilders.set(watchlistFocusKey, () => {
      const backdrop = heroBackdropImage(playlistId, row.kind, row.id, posterUrl, watchlistFocusKey, onBackdropResolved)
      return {
        eyebrow: railTitle,
        title: name,
        meta: metaForCatalogEntry(lookup),
        imageUrl: backdrop.imageUrl,
        imageKind: backdrop.imageKind,
        onActivate: () => {
          void navigate(href)
        },
      }
    })
    const chipInfo = chipInfoForEntry(row.id, row.kind === "vod" ? vodRows : seriesRows)
    if (chipInfo) chipInfoByFocusKey.set(watchlistFocusKey, chipInfo)
  }
  return items
}

interface NewestEntry {
  kind: "vod" | "series"
  row: CatalogRow
  ts: number
}

/** Keeps the railItemLimit() newest rows in one pass; sorting a 20k catalog for a handful of cards was the mount cost. */
function collectNewest(rows: CatalogRow[], kind: "vod" | "series", newest: NewestEntry[], limit: number): void {
  for (const row of rows) {
    const ts = row?.added || 0
    if (!row?.id || ts <= 0) continue
    if (newest.length === limit && ts <= newest[newest.length - 1].ts) continue
    let index = newest.length
    while (index > 0 && newest[index - 1].ts < ts) index--
    newest.splice(index, 0, { kind, row, ts })
    if (newest.length > limit) newest.pop()
  }
}

function buildRecentlyAddedItems(
  railId: string,
  railTitle: string,
  filterKind: string,
  playlistId: string,
  heroBuilders: Map<string, () => HeroItem>,
  backdropRefs: Map<string, BackdropRef>,
  chipInfoByFocusKey: Map<string, ChipInfoRecord>,
  actionSheet: ActionSheetHandle,
  onBackdropResolved: (focusKey: string) => void
): CardItem[] {
  const wantVod = filterKind === "all" || filterKind === "vod"
  const wantSeries = filterKind === "all" || filterKind === "series"
  const visibleRows = (kind: "vod" | "series"): CatalogRow[] =>
    filterRowsByCategoryPrefs((getCached(playlistId, kind)?.data || []) as CatalogRow[], kind, {
      playlistIdOf: () => playlistId,
      fallbackCategoryName: t("stream.uncategorized"),
    })
  const vodRows = wantVod ? visibleRows("vod") : []
  const seriesRows = wantSeries ? visibleRows("series") : []

  const newest: Array<{ kind: "vod" | "series"; row: CatalogRow; ts: number }> = []
  const limit = railItemLimit()
  collectNewest(vodRows, "vod", newest, limit)
  collectNewest(seriesRows, "series", newest, limit)

  const items: CardItem[] = []
  for (const entry of newest) {
    const fallbackKey = entry.kind === "vod" ? "list.movieFallback" : "list.seriesFallback"
    const name = entry.row.name || t(fallbackKey, { id: entry.row.id })
    const posterUrl = entry.row.logo || null
    const href = detailHrefFor(entry.kind, entry.row.id, { tv: true, playlistId: scopedPlaylistId(playlistId) })
    const item: PosterCardItem = {
      railId,
      kind: entry.kind,
      id: homeCardId(playlistId, entry.row.id),
      name,
      href,
      posterUrl,
      meta: metaForCatalogEntry(entry.row),
      ariaLabel: t("tv.aria.open", { name }),
      onLongPress: () =>
        actionSheet.open(
          name,
          buildCatalogMenuActions({
            kind: entry.kind,
            id: entry.row.id,
            name,
            logo: posterUrl,
            playlistId,
            href,
            includeWatchlist: true,
          })
        ),
    }
    items.push(item)
    const recentFocusKey = cardFocusKey(railId, entry.kind, item.id)
    backdropRefs.set(recentFocusKey, { kind: entry.kind, id: entry.row.id, playlistId })
    heroBuilders.set(recentFocusKey, () => {
      const backdrop = heroBackdropImage(playlistId, entry.kind, entry.row.id, posterUrl, recentFocusKey, onBackdropResolved)
      return {
        eyebrow: railTitle,
        title: name,
        meta: metaForCatalogEntry(entry.row),
        imageUrl: backdrop.imageUrl,
        imageKind: backdrop.imageKind,
        onActivate: () => {
          void navigate(href)
        },
      }
    })
    const chipInfo = chipInfoForEntry(Number(entry.row.id), entry.kind === "vod" ? vodRows : seriesRows)
    if (chipInfo) chipInfoByFocusKey.set(recentFocusKey, chipInfo)
  }
  return items
}

function buildItemsForStrip(
  strip: HubStrip,
  railTitle: string,
  playlistId: string,
  heroBuilders: Map<string, () => HeroItem>,
  backdropRefs: Map<string, BackdropRef>,
  chipInfoByFocusKey: Map<string, ChipInfoRecord>,
  actionSheet: ActionSheetHandle,
  onBackdropResolved: (focusKey: string) => void,
  onLiveNowNextResolved: (focusKey: string) => void
): CardItem[] {
  if (homeIsMerged() && strip.type !== "continue-watching") {
    const groups = homeMergedIds.map((mergedPlaylistId) =>
      buildStripForPlaylist(
        strip, railTitle, mergedPlaylistId, heroBuilders, backdropRefs, chipInfoByFocusKey, actionSheet,
        onBackdropResolved, onLiveNowNextResolved
      )
    )
    return interleaveByPlaylist(groups, railItemLimit())
  }
  return buildStripForPlaylist(
    strip, railTitle, playlistId, heroBuilders, backdropRefs, chipInfoByFocusKey, actionSheet,
    onBackdropResolved, onLiveNowNextResolved
  )
}

function buildStripForPlaylist(
  strip: HubStrip,
  railTitle: string,
  playlistId: string,
  heroBuilders: Map<string, () => HeroItem>,
  backdropRefs: Map<string, BackdropRef>,
  chipInfoByFocusKey: Map<string, ChipInfoRecord>,
  actionSheet: ActionSheetHandle,
  onBackdropResolved: (focusKey: string) => void,
  onLiveNowNextResolved: (focusKey: string) => void
): CardItem[] {
  switch (strip.type) {
    case "continue-watching":
      return buildContinueWatchingItems(
        strip.id, railTitle, playlistId, heroBuilders, backdropRefs, actionSheet, onBackdropResolved,
        onLiveNowNextResolved
      )
    case "favorites":
      return buildFavoritesItems(
        strip.id, railTitle, strip.kind, playlistId, heroBuilders, backdropRefs, chipInfoByFocusKey, actionSheet,
        onBackdropResolved, onLiveNowNextResolved
      )
    case "watchlist":
      return buildWatchlistItems(
        strip.id, railTitle, strip.kind, playlistId, heroBuilders, backdropRefs, chipInfoByFocusKey, actionSheet,
        onBackdropResolved
      )
    case "recently-added":
      return buildRecentlyAddedItems(
        strip.id, railTitle, strip.kind, playlistId, heroBuilders, backdropRefs, chipInfoByFocusKey, actionSheet,
        onBackdropResolved
      )
    default:
      return []
  }
}

function computeStrips(): HubStrip[] {
  return (getHubStrips() as HubStrip[]).filter((strip) => strip.type !== "because-watched")
}

// Fisher-Yates, matching the because-watched strip's "randomize once, then cycle" pool philosophy.
function shuffle<T>(items: T[]): T[] {
  const shuffled = items.slice()
  for (let index = shuffled.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(Math.random() * (index + 1))
    ;[shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]]
  }
  return shuffled
}

/** Lite tier keeps fewer rows resident (progress writes, favorites/watchlist maps, catalog scans). */
function railItemLimit(split = 1): number {
  const base = memoryConservative() ? RAIL_ITEM_LIMIT_LITE : RAIL_ITEM_LIMIT_FULL
  return split > 1 ? Math.max(1, Math.ceil(base / split)) : base
}

/** Eager posters are resident decoded bitmaps; lite never eager-loads any. */
function eagerCardCount(): number {
  return memoryConservative() ? 0 : RAIL_EAGER_CARD_COUNT
}

/** New cards get an eager poster load when the rail sits within RAIL_EAGER_FOLD_VIEWPORTS of the top.
 *  `top` is measured once per rail before any of the rebuild loop's writes, so this never forces a
 *  layout mid-loop against a track already mutated by an earlier rail's `setItems`. */
function railEagerCount(top: number, viewportHeight: number): number {
  if (memoryConservative()) return 0
  return top <= viewportHeight * RAIL_EAGER_FOLD_VIEWPORTS ? eagerCardCount() : 0
}

function scheduleIdle(fn: () => void): void {
  if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
    // A forced timeout fires the callback mid-input on a slow device; lite tier waits for real idle.
    window.requestIdleCallback(fn, memoryConservative() ? undefined : { timeout: 2000 })
  } else {
    setTimeout(fn, 500)
  }
}

const PREPAINT_RAIL_LIMIT = 2

// Set once init() finishes a rail build; lets prepaint read the cache synchronously on a later visit.
let lastWarmPlaylistId = ""

// Memory-conservative TVs on an Xtream playlist resolve live-card now/next off the
// per-channel short-EPG client instead of the bulk XMLTV feed; set once per init().
const liveEpgSourceByPlaylist = new Map<string, TvEpgSource>()
const liveEpgCredsByPlaylist = new Map<string, XtreamCreds | null>()
const liveNowNextCache = new Map<string, ShortEpgNowNext>()
let homeMergedIds: string[] = []
const liveRefByFocusKey = new Map<string, { playlistId: string; id: number | string }>()

function homeIsMerged(): boolean {
  return homeMergedIds.length >= 2
}

function scopedPlaylistId(playlistId: string): string | undefined {
  return homeIsMerged() ? playlistId : undefined
}

function homeCardId(playlistId: string, id: number | string): number | string {
  return homeIsMerged() ? `${playlistId}:${id}` : id
}

function liveHref(playlistId: string, id: number | string): string {
  const base = `/tv/live?channel=${encodeURIComponent(String(id))}`
  return homeIsMerged() ? `${base}&pl=${encodeURIComponent(playlistId)}` : base
}

function liveEpgSourceFor(playlistId: string): TvEpgSource {
  return liveEpgSourceByPlaylist.get(playlistId) ?? "xmltv-full"
}

function liveNowNextCacheKey(playlistId: string, channelId: number | string): string {
  return `${playlistId}:${channelId}`
}

function requestLiveNowNext(
  channel: LiveChannelRow,
  playlistId: string,
  focusKey: string,
  onResolved: (focusKey: string) => void
): void {
  const liveEpgCreds = liveEpgCredsByPlaylist.get(playlistId)
  if (!liveEpgCreds) return
  void tvShortEpgCache().getNowNext(liveEpgCreds, channel.id).then((nowNext) => {
    if (!nowNext) return
    liveNowNextCache.set(liveNowNextCacheKey(playlistId, channel.id), nowNext)
    onResolved(focusKey)
  })
}

/** Bounds the two cache-only maps above; a stale entry just re-resolves lazily. */
function clearHomeBackdropCaches(): void {
  bannerUrlByKey.clear()
  liveNowNextCache.clear()
}

if (typeof document !== "undefined") {
  document.addEventListener("xt:active-changed", clearHomeBackdropCaches)
}

function createHeroFirst(track: HTMLElement): HeroHandle {
  const hero = createHero(track)
  const section = track.lastElementChild
  if (section) track.prepend(section)
  return hero
}

interface PrepaintedHome {
  root: HTMLElement
  scroller: HTMLElement
  track: HTMLElement
  hero: HeroHandle | null
  actionSheet: ActionSheetHandle
  railHandles: Map<string, RailHandle>
}
let prepaintedHome: PrepaintedHome | null = null

function discardPrepaintedHome(): void {
  const stale = prepaintedHome
  if (!stale) return
  prepaintedHome = null
  for (const rail of stale.railHandles.values()) rail.destroy()
  stale.railHandles.clear()
  stale.hero?.destroy()
  stale.actionSheet.destroy()
  stale.scroller.remove()
}

const view: TvView = {
  releasePrepaint: discardPrepaintedHome,
  prepaint(root: HTMLElement): boolean {
    if (!lastWarmPlaylistId) return false
    const playlistId = lastWarmPlaylistId
    const strips = computeStrips().filter((strip) => RAIL_TITLE_KEY[strip.id])
    if (!strips.length) return false

    const scroller = document.createElement("div")
    scroller.className = "h-full overflow-hidden px-[var(--tv-focus-pad)] -mx-[var(--tv-focus-pad)]"
    const track = document.createElement("div")
    track.className = "flex flex-col gap-10 pb-20"
    scroller.appendChild(track)

    const hero = getHubMarqueeEnabled() ? createHero(track) : null
    const actionSheet: ActionSheetHandle = createActionSheet("tv-home-actions-dialog")
    const railHandles = new Map<string, RailHandle>()
    const openedEntry = takeLastOpenedEntry()
    let openedEntryHandled = false
    let firstHeroItem: HeroItem | null = null
    let anyItems = false
    let renderedRailWithItems = false
    const prepaintRailLimit = memoryConservative() ? 1 : PREPAINT_RAIL_LIMIT

    for (const strip of strips.slice(0, prepaintRailLimit)) {
      const railTitle = t(RAIL_TITLE_KEY[strip.id])
      const rail = createRail({ title: railTitle, focusSectionId: `tv-home-rail:${strip.id}` })
      const heroBuilders = new Map<string, () => HeroItem>()
      const backdropRefs = new Map<string, BackdropRef>()
      const chipInfoByFocusKey = new Map<string, ChipInfoRecord>()
      const items = buildItemsForStrip(
        strip, railTitle, playlistId, heroBuilders, backdropRefs, chipInfoByFocusKey, actionSheet, () => {}, () => {}
      )
      if (!items.length) {
        // Keep the (hidden) rail in DOM order so a later mount can unhide it in place.
        rail.setItems([])
        track.appendChild(rail.el)
        railHandles.set(strip.id, rail)
        continue
      }
      anyItems = true
      // Prepaint is always the first couple of rails, always above the fold.
      const eagerHere = !renderedRailWithItems || heavyEffectsAllowed() ? eagerCardCount() : 0
      rail.setItems(items, { eagerCount: eagerHere })
      renderedRailWithItems = true
      decorateRailChips(rail, items, chipInfoByFocusKey)
      track.appendChild(rail.el)
      railHandles.set(strip.id, rail)

      if (!firstHeroItem) firstHeroItem = heroBuilders.get(cardFocusKey(strip.id, items[0].kind, items[0].id))?.() ?? null
      const openedCardId =
        homeIsMerged() && openedEntry?.playlistId ? `${openedEntry.playlistId}:${openedEntry?.id}` : openedEntry?.id
      if (openedEntry && !openedEntryHandled && nameReturningCard(rail.el, `${openedEntry.kind}:${openedCardId}`)) {
        openedEntryHandled = true
      }
    }

    if (!anyItems) {
      for (const rail of railHandles.values()) rail.destroy()
      railHandles.clear()
      hero?.destroy()
      actionSheet.destroy()
      return false
    }
    hero?.show(firstHeroItem || { eyebrow: t("welcome.eyebrow"), title: t("welcome.heading"), meta: "" })
    root.appendChild(scroller)

    prepaintedHome = { root, scroller, track, hero, actionSheet, railHandles }
    return true
  },
  mount(root: HTMLElement, _ctx: TvViewContext) {
    const prepainted = prepaintedHome && prepaintedHome.root === root ? prepaintedHome : null
    if (prepainted) prepaintedHome = null
    else discardPrepaintedHome()

    const scroller = prepainted?.scroller ?? document.createElement("div")
    scroller.className = "h-full overflow-hidden px-[var(--tv-focus-pad)] -mx-[var(--tv-focus-pad)]"
    const track = prepainted?.track ?? document.createElement("div")
    track.className = "flex flex-col gap-10 pb-20"
    if (!prepainted) {
      scroller.appendChild(track)
      root.appendChild(scroller)
    }

    let hero: HeroHandle | null = prepainted ? prepainted.hero : getHubMarqueeEnabled() ? createHero(track) : null
    const railHandles = new Map<string, RailHandle>(prepainted?.railHandles)
    const actionSheet: ActionSheetHandle = prepainted?.actionSheet ?? createActionSheet("tv-home-actions-dialog")
    let heroBuilders = new Map<string, () => HeroItem>()
    let heroBackdropRefs = new Map<string, BackdropRef>()
    let strips: HubStrip[] = []
    let heroInitialized = false
    let lastFocusKey: string | null = null
    let destroyed = false
    let activePlaylistId = ""
    const credsByPlaylist = new Map<string, { host: string; port: string; user: string; pass: string }>()
    const epgRequestedIds = new Set<string>()
    let epgRefreshTimer: ReturnType<typeof setInterval> | null = null
    let warmupScheduled = false
    let initialFocusApplied = false
    let heroRotationPool: string[] = []
    let heroRotationIndex = -1
    let heroRotationSeeded = false
    let heroRotationTimer: ReturnType<typeof setInterval> | null = null
    let isRailCardFocused = false
    let rebuildTimer: ReturnType<typeof setTimeout> | null = null
    let rebuildIdleHandle: number | null = null
    let playbackPollTimer: ReturnType<typeof setTimeout> | null = null
    let rebuildPending = false
    let hasRebuiltOnce = false

    const REBUILD_DEBOUNCE_MS = 250
    const PLAYBACK_ACTIVE_POLL_MS = 2000

    function cancelScheduledRebuild(): void {
      if (rebuildTimer) {
        clearTimeout(rebuildTimer)
        rebuildTimer = null
      }
      if (rebuildIdleHandle !== null) {
        if (typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
          window.cancelIdleCallback(rebuildIdleHandle)
        }
        rebuildIdleHandle = null
      }
      if (playbackPollTimer) {
        clearTimeout(playbackPollTimer)
        playbackPollTimer = null
      }
      rebuildPending = false
    }

    // Progress writes every 5s during playback; one slow poll consumes the flag once it ends.
    function pollUntilPlaybackIdle(): void {
      playbackPollTimer = null
      if (destroyed || !rebuildPending) return
      if (isPlaybackActive()) {
        playbackPollTimer = setTimeout(pollUntilPlaybackIdle, PLAYBACK_ACTIVE_POLL_MS)
        return
      }
      rebuildPending = false
      runRebuildWhenIdle()
    }

    function runRebuildWhenIdle(): void {
      if (destroyed) return
      if (isPlaybackActive()) {
        rebuildPending = true
        if (!playbackPollTimer) playbackPollTimer = setTimeout(pollUntilPlaybackIdle, PLAYBACK_ACTIVE_POLL_MS)
        return
      }
      const run = () => {
        rebuildIdleHandle = null
        if (!destroyed) void rebuildAllRails()
      }
      if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
        rebuildIdleHandle = window.requestIdleCallback(run, { timeout: 500 })
      } else {
        rebuildTimer = setTimeout(run, 0)
      }
    }

    // Coalesces bursts of catalog/favorites/watchlist/EPG events into one rebuild
    // instead of one rebuild per event.
    function scheduleRebuildAllRails(): void {
      if (destroyed) return
      if (rebuildTimer) clearTimeout(rebuildTimer)
      rebuildTimer = setTimeout(() => {
        rebuildTimer = null
        runRebuildWhenIdle()
      }, REBUILD_DEBOUNCE_MS)
    }

    // Async data lands after the shell's mount-time restoreFocus already ran; grab focus once ourselves.
    function ensureInitialFocus(): void {
      if (initialFocusApplied) return
      const activeElement = document.activeElement
      // The nav rail and open dialogs count as "the user already moved on".
      const userHasFocus =
        activeElement instanceof HTMLElement &&
        activeElement !== document.body &&
        (root.contains(activeElement) || !!activeElement.closest("#tv-nav, dialog[open]"))
      if (userHasFocus) {
        initialFocusApplied = true
        return
      }
      const target =
        root.querySelector<HTMLElement>("[data-tv-autofocus]") ||
        track.querySelector<HTMLElement>(`[data-focus-key]:not([data-focus-key="${HERO_FOCUS_KEY}"])`)
      if (!target) return
      target.focus()
      // A rail card's focus key is `${railId}:${kind}:${id}` (contains a colon); falls back to
      // a full rescan for the hero's plain "hero" key or anything else unexpected.
      const focusKey = target.dataset.focusKey || ""
      const focusedRailId = focusKey.includes(":") ? focusKey.split(":")[0] : undefined
      try {
        window.SpatialNavigation?.makeFocusable?.(focusedRailId ? `tv-home-rail:${focusedRailId}` : undefined)
      } catch {
        window.SpatialNavigation?.makeFocusable?.()
      }
      initialFocusApplied = true
    }

    function updateHeroForFocusKey(focusKey: string): void {
      lastFocusKey = focusKey
      const builder = heroBuilders.get(focusKey)
      if (typeof builder === "function") hero?.show(builder())
    }

    // A lazy backdrop fetch landing after focus moved elsewhere must not repaint the hero.
    function onBackdropResolved(focusKey: string): void {
      if (destroyed || lastFocusKey !== focusKey) return
      updateHeroForFocusKey(focusKey)
    }

    // Patches the rail card's now-playing text in place - a full rail rebuild for one
    // resolved short-EPG fetch would be the "bulk loop" this wiring is meant to avoid.
    function onLiveNowNextResolved(focusKey: string): void {
      if (destroyed) return
      const liveRef = liveRefByFocusKey.get(focusKey)
      const meta = track.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusKey)}"] [data-card-meta]`)
      if (meta && liveRef) {
        const slot = shortEpgNowNextSlot(
          liveNowNextCache.get(liveNowNextCacheKey(liveRef.playlistId, liveRef.id)) ?? null,
          liveRef.playlistId
        )
        meta.textContent = slot.current?.title || ""
      }
      if (lastFocusKey === focusKey) updateHeroForFocusKey(focusKey)
    }

    // xmltv counterpart of onLiveNowNextResolved: a programme refresh only touches the meta line.
    function patchLiveCardMetaFromXmltv(): void {
      if (destroyed || !activePlaylistId) return
      const liveFocusKeys = [...heroBuilders.keys()].filter(
        (key) => key.includes(":live:") && liveEpgSourceFor(liveRefByFocusKey.get(key)?.playlistId ?? "") !== "short-epg"
      )
      if (!liveFocusKeys.length) return
      const wantedByPlaylist = new Map<string, Set<number>>()
      for (const focusKey of liveFocusKeys) {
        const liveRef = liveRefByFocusKey.get(focusKey)
        if (!liveRef) continue
        const bucket = wantedByPlaylist.get(liveRef.playlistId) ?? new Set<number>()
        bucket.add(Number(liveRef.id))
        wantedByPlaylist.set(liveRef.playlistId, bucket)
      }
      const channelsByPlaylist = new Map<string, Map<number, LiveChannelRow>>()
      for (const [playlistId, wantedIds] of wantedByPlaylist) {
        channelsByPlaylist.set(playlistId, pickRowsById(readCachedLiveChannels(playlistId) as LiveChannelRow[], wantedIds))
      }
      for (const focusKey of liveFocusKeys) {
        const liveRef = liveRefByFocusKey.get(focusKey)
        const channel = liveRef ? channelsByPlaylist.get(liveRef.playlistId)?.get(Number(liveRef.id)) : undefined
        if (!liveRef || !channel) continue
        const meta = track.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusKey)}"] [data-card-meta]`)
        if (meta) meta.textContent = currentProgrammeFor(channel, liveRef.playlistId)?.title || ""
      }
      if (lastFocusKey && liveFocusKeys.includes(lastFocusKey)) updateHeroForFocusKey(lastFocusKey)
    }

    // Idle-content rotation: ticks only while nothing in the rails holds focus (initial
    // mount, focus on the nav rail, focus on the hero itself). A focused rail card pauses
    // it and drives the hero itself, same as before this rotation existed.
    function tickHeroRotation(): void {
      if (isRailCardFocused || heroRotationPool.length < 2) return
      if (document.hidden || isPlaybackActive()) return
      for (let attempt = 0; attempt < heroRotationPool.length; attempt++) {
        heroRotationIndex = (heroRotationIndex + 1) % heroRotationPool.length
        const key = heroRotationPool[heroRotationIndex]
        if (heroBuilders.has(key)) {
          updateHeroForFocusKey(key)
          return
        }
      }
    }

    function stopHeroRotation(): void {
      if (!heroRotationTimer) return
      clearInterval(heroRotationTimer)
      heroRotationTimer = null
    }

    // Always restarts the countdown so a late focus swap can't make it fire moments later.
    // Lite skips the timer entirely - idle rotation would keep decoding full-size backdrops.
    function startHeroRotation(): void {
      stopHeroRotation()
      if (!hero || memoryConservative() || heroRotationPool.length < 2) return
      if (document.hidden || isPlaybackActive()) return
      heroRotationTimer = setInterval(tickHeroRotation, HERO_ROTATION_INTERVAL_MS)
    }

    function applyHeroRotationState(): void {
      if (isRailCardFocused) stopHeroRotation()
      else startHeroRotation()
    }

    // Backgrounded (document.hidden) or an active playback session both count as "not
    // idle" - resuming re-evaluates through the normal isRailCardFocused-driven path.
    function onVisibilityChange(): void {
      applyHeroRotationState()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)

    // Hero-update and both prefetch passes ride the same settle debounce - a fast key-repeat
    // burst across several cards would otherwise fire the prefetch pair once per card.
    const onFocusInDebounced = debounce((focusKeyEl: HTMLElement) => {
      updateHeroForFocusKey(focusKeyEl.dataset.focusKey || "")
      // Lite tier skips backdrop warming and cross-rail warming entirely; the rail's own
      // same-rail neighbour poster warm-up (rail.ts) is cheap enough to keep either way.
      if (heavyEffectsAllowed()) {
        prefetchNeighbourHeroBackdrops(focusKeyEl)
        warmAdjacentRailImages(focusKeyEl)
      }
    }, memoryConservative() ? HERO_FOCUS_DEBOUNCE_MS_LITE : HERO_FOCUS_DEBOUNCE_MS)

    function onFocusIn(event: FocusEvent): void {
      const target = event.target
      const focusKeyEl = target instanceof HTMLElement ? target.closest<HTMLElement>("[data-focus-key]") : null
      // Focusing the hero itself, or anything outside the rail track (e.g. the nav rail),
      // counts as idle - only a focused rail card drives the hero directly.
      const isTrackCard = !!focusKeyEl && track.contains(focusKeyEl) && focusKeyEl.dataset.focusKey !== HERO_FOCUS_KEY
      if (isTrackCard !== isRailCardFocused) {
        isRailCardFocused = isTrackCard
        applyHeroRotationState()
      }
      if (isTrackCard) onFocusInDebounced(focusKeyEl!)
    }

    // Only warms a backdrop already sitting in the vod_info/series_info cache - never a fresh fetch.
    function prefetchNeighbourHeroBackdrops(focusedCard: HTMLElement): void {
      const railTrack = focusedCard.closest<HTMLElement>("[data-rail-track]")
      if (!railTrack) return
      for (const neighbour of neighboursOf(railTrack, focusedCard, HERO_BACKDROP_PREFETCH_RADIUS)) {
        const ref = heroBackdropRefs.get(neighbour.dataset.focusKey || "")
        if (!ref) continue
        warmImageUrl(cachedBackdropUrl(ref.playlistId ?? activePlaylistId, ref.kind, ref.id))
      }
    }

    function stripIndexForCard(card: HTMLElement): number {
      return strips.findIndex((strip) => railHandles.get(strip.id)?.el.contains(card))
    }

    // The next ArrowDown/Up shows the rail above/below before its own images finish decoding
    // otherwise, since it only starts loading once its cards actually enter the viewport.
    function warmAdjacentRailImages(focusedCard: HTMLElement): void {
      const index = stripIndexForCard(focusedCard)
      if (index < 0) return
      for (const neighbourIndex of [index - 1, index + 1]) {
        const rail = strips[neighbourIndex] && railHandles.get(strips[neighbourIndex].id)
        if (!rail) continue
        const cards = rail.el.querySelectorAll<HTMLElement>("[data-prefetch-url]")
        for (let i = 0; i < cards.length && i < RAIL_IMAGE_WARM_COUNT; i++) {
          const card = cards[i]
          const kind: ImgKind = card.dataset.focusKey?.includes(":live:") ? "logo" : "poster"
          warmCachedImageUrl(card.dataset.prefetchUrl, kind)
        }
      }
    }
    document.addEventListener("focusin", onFocusIn)

    const offsetPx = Math.round(root.clientHeight * VERTICAL_OFFSET_RATIO) || 240
    const unregisterKeepInView = keepFocusedInView(scroller, "y", offsetPx)

    function applyAutofocusMarker(focusKey: string | null): void {
      const previous = track.querySelector<HTMLElement>("[data-tv-autofocus]")
      if (previous) delete previous.dataset.tvAutofocus
      if (!focusKey) return
      const target = track.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(focusKey)}"]`)
      if (target) target.dataset.tvAutofocus = ""
    }

    function destroyRails(): void {
      for (const rail of railHandles.values()) rail.destroy()
      railHandles.clear()
    }

    function initRailSkeletons(preserveExisting = false): void {
      if (!preserveExisting) destroyRails()
      for (const strip of strips) {
        if (preserveExisting && railHandles.has(strip.id)) continue
        const titleKey = RAIL_TITLE_KEY[strip.id]
        if (!titleKey) continue
        const rail = createRail({ title: t(titleKey), focusSectionId: `tv-home-rail:${strip.id}` })
        rail.setLoading()
        track.appendChild(rail.el)
        railHandles.set(strip.id, rail)
      }
    }

    // Home only ever needs current/next per live card, never the full day's schedule, so
    // it always requests now-next mode - on every tier, not just the lite one epgLoadMode()
    // would gate it to. now-next bakes "now" into the parse at load time, so (unlike full
    // mode) it needs an active refresh to notice a programme ending.
    function startEpgRefreshTimer(): void {
      if (epgRefreshTimer) return
      epgRefreshTimer = setInterval(() => {
        for (const playlistId of epgRequestedIds) {
          const creds = credsByPlaylist.get(playlistId)
          if (!creds || liveEpgSourceFor(playlistId) === "short-epg") continue
          void loadProgrammes(playlistId, creds, {
            force: true,
            window: epgLoadWindow(),
            epgMode: "now-next",
          }).then(() => {
            if (!destroyed) patchLiveCardMetaFromXmltv()
          })
        }
      }, EPG_NOW_NEXT_REFRESH_MS)
    }

    function maybeLoadEpg(): void {
      const livePlaylistIds = new Set<string>()
      for (const focusKey of heroBuilders.keys()) {
        const liveRef = focusKey.includes(":live:") ? liveRefByFocusKey.get(focusKey) : undefined
        if (liveRef) livePlaylistIds.add(liveRef.playlistId)
      }
      let requestedAny = false
      for (const playlistId of livePlaylistIds) {
        const creds = credsByPlaylist.get(playlistId)
        if (liveEpgSourceFor(playlistId) === "short-epg" || !creds || epgRequestedIds.has(playlistId)) continue
        epgRequestedIds.add(playlistId)
        requestedAny = true
        void loadProgrammes(playlistId, creds, { window: epgLoadWindow(), epgMode: "now-next" }).catch(() => {})
      }
      if (requestedAny) startEpgRefreshTimer()
    }

    function scheduleWarmup(): void {
      if (warmupScheduled || !activePlaylistId) return
      warmupScheduled = true
      scheduleIdle(() => {
        import("@/scripts/lib/catalog.js")
          .then((mod) => mod.warmupActive(activePlaylistId))
          .catch(() => {})
      })
    }

    // DOM focus-key signature of a rail's already-rendered cards, in order.
    function renderedFocusKeys(rail: RailHandle): string {
      return Array.from(rail.el.querySelectorAll<HTMLElement>("[data-focus-key]"))
        .map((card) => card.dataset.focusKey || "")
        .join(",")
    }

    async function rebuildAllRails(): Promise<void> {
      if (destroyed || !activePlaylistId) return
      const nextHeroBuilders = new Map<string, () => HeroItem>()
      const nextBackdropRefs = new Map<string, BackdropRef>()
      liveRefByFocusKey.clear()
      const rotationCandidates: string[] = []
      let firstFocusKey: string | null = null
      const viewportHeight = root.clientHeight || window.innerHeight
      // The very first rebuild after a prepaint would otherwise re-render the same rails
      // prepaint() just built with identical data - skip the write when nothing changed.
      const skipUnchangedWrites = !hasRebuiltOnce && !!prepainted

      // One measurement pass for every rail before any of them get a new setItems() write -
      // interleaving reads and writes per rail forces a layout flush on each iteration.
      const railTopById = new Map<string, number>()
      for (const strip of strips) {
        const rail = railHandles.get(strip.id)
        if (rail) railTopById.set(strip.id, rail.el.getBoundingClientRect().top)
      }

      for (const strip of strips) {
        const rail = railHandles.get(strip.id)
        if (!rail) continue
        const titleKey = RAIL_TITLE_KEY[strip.id]
        const railTitle = titleKey ? t(titleKey) : strip.id
        const chipInfoByFocusKey = new Map<string, ChipInfoRecord>()
        const items = buildItemsForStrip(
          strip, railTitle, activePlaylistId, nextHeroBuilders, nextBackdropRefs, chipInfoByFocusKey, actionSheet,
          onBackdropResolved, onLiveNowNextResolved
        )
        const itemFocusKeys = items.map((item) => cardFocusKey(strip.id, item.kind, item.id)).join(",")
        const skipWrite = skipUnchangedWrites && itemFocusKeys === renderedFocusKeys(rail)
        if (!skipWrite) {
          const top = railTopById.get(strip.id) ?? 0
          rail.setItems(items, { eagerCount: railEagerCount(top, viewportHeight) })
        }
        decorateRailChips(rail, items, chipInfoByFocusKey)
        if (items.length && !firstFocusKey) {
          firstFocusKey = cardFocusKey(strip.id, items[0].kind, items[0].id)
        }
        // Hero rotation pool: continue-watching's movies/episodes (its newest entry too,
        // even when that's a live channel - the "last watched channel" exception) plus
        // whatever's in the recently-added rail(s). No other live channels ever qualify.
        if (strip.type === "continue-watching") {
          items.forEach((item, index) => {
            if (item.kind !== "live" || index === 0) rotationCandidates.push(cardFocusKey(strip.id, item.kind, item.id))
          })
        } else if (strip.type === "recently-added") {
          for (const item of items) rotationCandidates.push(cardFocusKey(strip.id, item.kind, item.id))
        }
      }

      heroBuilders = nextHeroBuilders
      heroBackdropRefs = nextBackdropRefs
      applyAutofocusMarker(firstFocusKey)
      ensureInitialFocus()

      if (!heroRotationSeeded && rotationCandidates.length) {
        heroRotationPool = shuffle(rotationCandidates)
        heroRotationIndex = -1
        heroRotationSeeded = true
      }
      applyHeroRotationState()

      if (!heroInitialized) {
        heroInitialized = true
        if (firstFocusKey) updateHeroForFocusKey(firstFocusKey)
        else (hero ??= createHeroFirst(track)).show({ eyebrow: t("welcome.eyebrow"), title: t("welcome.heading"), meta: "" })
      } else if (lastFocusKey && heroBuilders.has(lastFocusKey)) {
        hero?.show(heroBuilders.get(lastFocusKey)!())
      }

      maybeLoadEpg()
      hasRebuiltOnce = true
    }

    function onCatalogChanged(): void {
      scheduleRebuildAllRails()
    }

    // A progress tick for the row this same mount just resumed into playback is expected
    // noise, not a signal anything else changed - skip it instead of coalescing it in.
    function onProgressChanged(event: Event): void {
      const detail = (event as CustomEvent).detail
      if (
        isPlaybackActive() &&
        lastResumeTarget &&
        detail &&
        detail.playlistId === lastResumeTarget.playlistId &&
        detail.kind === lastResumeTarget.kind &&
        String(detail.id) === String(lastResumeTarget.id)
      ) {
        lastResumeTarget = null
        return
      }
      scheduleRebuildAllRails()
    }

    // The provider's short-EPG endpoint proved empirically empty - switch to the
    // streaming XMLTV path exactly as if it had won at boot.
    function onEpgSourceChanged(event: Event): void {
      const detail = (event as CustomEvent).detail
      if (!detail || liveEpgSourceFor(detail.playlistId) !== "short-epg") return
      liveEpgSourceByPlaylist.set(detail.playlistId, detail.source)
      maybeLoadEpg()
    }

    function onEpgOffsetChanged(event: Event): void {
      const detail = (event as CustomEvent).detail
      if (!detail || !homeMergedIds.includes(detail.playlistId)) return
      const offsetCreds = credsByPlaylist.get(detail.playlistId)
      if (liveEpgSourceFor(detail.playlistId) === "short-epg" || !offsetCreds) return
      void loadProgrammes(detail.playlistId, offsetCreds, {
        force: true,
        window: epgLoadWindow(),
        epgMode: "now-next",
      }).then(() => {
        if (!destroyed) scheduleRebuildAllRails()
      })
    }

    function onEpgLoaded(): void {
      patchLiveCardMetaFromXmltv()
    }

    function onHubStripsChanged(): void {
      strips = computeStrips()
      initRailSkeletons()
      scheduleRebuildAllRails()
    }

    function onLocaleChanged(): void {
      initRailSkeletons()
      scheduleRebuildAllRails()
    }

    document.addEventListener(CATALOG_WARMED_EVENT, onCatalogChanged)
    document.addEventListener("xt:favorites-changed", onCatalogChanged)
    document.addEventListener("xt:watchlist-changed", onCatalogChanged)
    document.addEventListener("xt:progress-changed", onProgressChanged)
    document.addEventListener("xt:recents-changed", onCatalogChanged)
    for (const eventName of CATEGORY_PREFS_EVENTS) document.addEventListener(eventName, onCatalogChanged)
    document.addEventListener(LANGUAGE_GROUPING_EVENT, onCatalogChanged)
    document.addEventListener(CONTENT_LANGUAGE_EVENT, onCatalogChanged)
    document.addEventListener(EPG_LOADED_EVENT, onEpgLoaded)
    document.addEventListener(EPG_OFFSET_EVENT, onEpgOffsetChanged)
    document.addEventListener(TV_EPG_SOURCE_CHANGED_EVENT, onEpgSourceChanged)
    document.addEventListener(HUB_STRIPS_EVENT, onHubStripsChanged)
    document.addEventListener(LOCALE_EVENT, onLocaleChanged)

    async function init(): Promise<void> {
      const [active, mergedEntries] = await Promise.all([getActiveEntry(), getMergedEntries()])
      if (destroyed) return

      if (!active) {
        ;(hero ??= createHeroFirst(track)).show({
          eyebrow: t("welcome.eyebrow"),
          title: "Extreme InfiniTV",
          meta: t("welcome.sub"),
          cta: { href: "/tv/login", label: t("playlist.addCta"), autofocus: true },
        })
        ensureInitialFocus()
        return
      }

      activePlaylistId = active._id
      homeMergedIds = mergedEntries.length ? mergedEntries.map((entry: any) => entry._id) : [activePlaylistId]
      liveEpgSourceByPlaylist.clear()
      liveEpgCredsByPlaylist.clear()
      credsByPlaylist.clear()
      for (const entry of mergedEntries.length ? mergedEntries : [active]) {
        const entryCreds = entry._id === activePlaylistId ? await loadCreds() : entryToCreds(entry)
        if (destroyed) return
        credsByPlaylist.set(entry._id, entryCreds)
        const xtreamCreds = entryCreds ? toXtreamCreds(entry._id, entryCreds) : null
        liveEpgCredsByPlaylist.set(entry._id, xtreamCreds)
        liveEpgSourceByPlaylist.set(entry._id, tvEpgSource(xtreamCreds))
      }
      const activeCreds = credsByPlaylist.get(activePlaylistId) ?? null

      await ensurePrefsLoaded()
      if (destroyed) return

      strips = computeStrips()
      initRailSkeletons(!!prepainted)

      // catalog.js's own warmup events never cover this step: a cold-memory,
      // warm-IndexedDB reload spends its slow time right here, inside hydrateCache,
      // before warmupActive (scheduled idle, after first paint) ever runs.
      const catalogWasHot =
        isKindReady(activePlaylistId, "vod") &&
        isKindReady(activePlaylistId, "series") &&
        isKindReady(activePlaylistId, "live")
      if (!catalogWasHot) {
        document.dispatchEvent(
          new CustomEvent(CATALOG_WARMING_START_EVENT, {
            detail: {
              playlistId: activePlaylistId,
              kinds: (["live", "vod", "series"] as const).filter((kind) => isKindEnabledFor(activePlaylistId, kind)),
            },
          })
        )
      }
      const reportHydrated = (kind: string) => {
        if (catalogWasHot) return
        document.dispatchEvent(
          new CustomEvent(CATALOG_WARMING_PROGRESS_EVENT, {
            detail: { playlistId: activePlaylistId, kind, status: "done" },
          })
        )
      }

      // A given playlist only ever populates one of these two cache kinds - hydrating
      // both on every load is one wasted IndexedDB round-trip per boot.
      const isM3U = !!activeCreds && isLikelyM3USource(activeCreds.host, activeCreds.user, activeCreds.pass)
      const otherPlaylistHydrations: Promise<unknown>[] = []
      for (const otherId of homeMergedIds) {
        if (otherId === activePlaylistId) continue
        const otherCreds = credsByPlaylist.get(otherId)
        const otherIsM3U = !!otherCreds && isLikelyM3USource(otherCreds.host, otherCreds.user, otherCreds.pass)
        otherPlaylistHydrations.push(
          hydrateCache(otherId, "vod"),
          hydrateCache(otherId, "series"),
          hydrateCache(otherId, otherIsM3U ? "m3u" : "live")
        )
      }
      await Promise.allSettled([
        hydrateCache(activePlaylistId, "vod").finally(() => reportHydrated("vod")),
        hydrateCache(activePlaylistId, "series").finally(() => reportHydrated("series")),
        hydrateCache(activePlaylistId, isM3U ? "m3u" : "live").finally(() => reportHydrated("live")),
        ...otherPlaylistHydrations,
      ])
      if (destroyed) return
      await ensureOverridesReady()
      if (destroyed) return

      await rebuildAllRails()
      lastWarmPlaylistId = activePlaylistId
      if (!catalogWasHot) document.dispatchEvent(new CustomEvent(CATALOG_WARMED_EVENT, { detail: { playlistId: activePlaylistId } }))
      scheduleWarmup()
      if (heavyEffectsAllowed()) {
        ensureLanguageGroupingWarmupScheduled(() => {
          if (!destroyed) scheduleRebuildAllRails()
        })
      }
    }

    void init()
    const stopRemountOnMergedChange = remountOnMergedChange()

    return () => {
      destroyed = true
      stopRemountOnMergedChange()
      if (epgRefreshTimer) clearInterval(epgRefreshTimer)
      cancelScheduledRebuild()
      document.removeEventListener(CATALOG_WARMED_EVENT, onCatalogChanged)
      document.removeEventListener("xt:favorites-changed", onCatalogChanged)
      document.removeEventListener("xt:watchlist-changed", onCatalogChanged)
      document.removeEventListener("xt:progress-changed", onProgressChanged)
      document.removeEventListener("xt:recents-changed", onCatalogChanged)
      for (const eventName of CATEGORY_PREFS_EVENTS) document.removeEventListener(eventName, onCatalogChanged)
      document.removeEventListener(LANGUAGE_GROUPING_EVENT, onCatalogChanged)
      document.removeEventListener(CONTENT_LANGUAGE_EVENT, onCatalogChanged)
      document.removeEventListener(EPG_LOADED_EVENT, onEpgLoaded)
      document.removeEventListener(EPG_OFFSET_EVENT, onEpgOffsetChanged)
      document.removeEventListener(TV_EPG_SOURCE_CHANGED_EVENT, onEpgSourceChanged)
      document.removeEventListener(HUB_STRIPS_EVENT, onHubStripsChanged)
      document.removeEventListener(LOCALE_EVENT, onLocaleChanged)
      document.removeEventListener("focusin", onFocusIn)
      document.removeEventListener("visibilitychange", onVisibilityChange)
      stopHeroRotation()
      destroyRails()
      hero?.destroy()
      actionSheet.destroy()
      unregisterKeepInView()
      scroller.remove()
      // A prepainted next visit re-resolves these lazily; unbounded growth across many
      // playlist-less navigations isn't worth keeping the last mount's resolved banners for.
      if (!prepaintedHome) clearHomeBackdropCaches()
    }
  },
}

export default view
