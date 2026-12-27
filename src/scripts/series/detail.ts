// @ts-nocheck - migrated to TS shell; strict typing pending follow-up
// Series detail page (route: /series/detail?id=<series_id>).
// Cache-driven on first paint so it works offline once a series has been
// opened at least once before.
import { log } from "@/scripts/lib/log.js"
import {
  getActiveEntry,
  getEntryById,
  entryToCreds,
  isTauri,
  getPlaylistDnsOverride,
} from "@/scripts/lib/creds.js"
import { detailHrefFor, readDetailPlaylistParam } from "@/scripts/lib/detail-href.ts"
import { xtreamApiFetch, resolveStreamUrl } from "@/scripts/lib/xtream-api.js"
import { isProviderRejection } from "@/scripts/lib/stream-reject.ts"
import { createMirrorHopper } from "@/scripts/lib/vod-mirror-hop.ts"
import { createDwellScheduler } from "@/scripts/lib/recent-dwell.ts"
import { isCastRoutingActive, routePlayToCast, castXtreamEpisodeToTv } from "@/scripts/lib/tv-cast.js"
import { isCastableSrc, buildVodCastDescriptor } from "@/scripts/lib/tv-cast-descriptor.js"
import { getCached, setCached } from "@/scripts/lib/cache.js"
import { ensureSeries } from "@/scripts/lib/catalog.js"
import {
  ensureLoaded as ensurePrefsLoaded,
  isFavorite,
  toggleFavorite,
  isOnWatchlist,
  toggleWatchlist,
  pushRecent,
  getProgress,
  setProgress,
  markCompleted,
  isCompleted,
  clearProgress,
  getTrackPrefs,
  getVideoScaleOverride,
  setVideoScaleOverride,
  clearAllVideoScaleOverrides,
  CHANNEL_VIDEO_SCALE_CHANGED_EVENT,
  getSeriesProgressSummary,
} from "@/scripts/lib/preferences.js"
import { providerFetch } from "@/scripts/lib/provider-fetch.js"
import {
  startDownload,
  resumeDownload,
  pauseDownload,
  isDownloadable,
  inferExt,
  listDownloads,
  findDownloadForCatalog,
  getLocalPlayableSrc,
  getLocalDownloadPath,
  tryAndroidIntentPlayback,
  DOWNLOADS_LIST_EVENT,
  DOWNLOAD_PROGRESS_EVENT,
} from "@/scripts/lib/downloads.js"
import { tryAndroidNativeVodPlayback } from "@/scripts/lib/android-native-vod.ts"
import {
  clearAmbient,
  setAmbient as setAmbientOn,
  paintHero as paintHeroOn,
  sanitizeProviderBackdropUrl,
} from "@/scripts/lib/morph-detail.js"
import { peekPosterTint } from "@/scripts/lib/img-cache.ts"
import { attachPlayerFocusKeeper } from "@/scripts/lib/player-focus-keeper.js"
import { togglePip } from "@/scripts/lib/pip-toggle.js"
import { bindAutoPip } from "@/scripts/lib/auto-pip.js"
import {
  getPlayerBackend,
  DEFAULT_PLAYER_BACKEND,
  getVideoScale,
  setVideoScale,
  isTmdbActive,
  getContentLanguage,
  getUserAgent,
  getSubtitleAutoSearch,
  VIDEO_SCALE_EVENT,
  getPlayerPath,
  getExternalPlayerPref,
  EXTERNAL_PLAYER_BACKENDS,
  getRememberedAndroidPlayer,
  setRememberedAndroidPlayer,
  clearRememberedAndroidPlayer,
} from "@/scripts/lib/app-settings.js"
import { fetchSeasonEnrichment, peekCachedSeasonEnrichment } from "@/scripts/lib/tmdb-enrich.ts"
import { resolveTitleEnrichmentDetailed, peekEarlyTitleEnrichment } from "@/scripts/lib/enrichment.ts"
import { opensubtitlesAvailable } from "@/scripts/lib/opensubtitles.ts"
import {
  attachSubtitleSearch,
  cleanSubtitleTitle,
  resolveExternalSubtitleFiles,
  seedSubtitleTrackPrefs,
  subtitlePickKey,
} from "@/scripts/lib/subtitle-fetch.ts"
import { matchRecommendationsToCatalog } from "@/scripts/lib/tmdb-match.ts"
import { providerSeasonsFromEpisodeMap } from "@/scripts/lib/tmdb-season-map.ts"
import { enrichmentNeedsFill, fetchTvdbSeason, parseProviderTmdbId } from "@/scripts/lib/tvdb-proxy.ts"
import { noteDetailGenres } from "@/scripts/lib/genre-index.ts"
import { categoryNameOf, categoryVisibleFor } from "@/scripts/lib/category-visibility.ts"
import { pickLocalSimilar, parseProviderPeople } from "@/scripts/lib/similar-local.ts"
import { createGroupingIndexMemo } from "@/scripts/lib/language-groups.ts"
import { parseNamePrefix, effectivePreferredTags } from "@/scripts/lib/language-tags.ts"
import { isGenericEpisodeTitle } from "@/scripts/lib/episode-title.ts"
import { dragScroll } from "@/scripts/lib/drag-scroll.ts"
import {
  wireDetailBackLink,
  setDetailSkeletonVisible,
  youtubeUrlFromTrailer,
  displayTitle,
  extractDisplayYear,
  escapeDetailText,
  setFactRow,
  personFilterHref as buildPersonFilterHref,
  providerPeopleNames,
  patchDirectorElement,
  patchTaglineElement,
  renderCastList,
  renderProviderPeopleChipRow,
  renderSimilarRail,
  groupKeyForCatalog as sharedGroupKeyForCatalog,
  renderLanguagePills as sharedRenderLanguagePills,
} from "@/scripts/lib/detail-chrome.ts"
import { createInlineTrailer } from "@/scripts/lib/trailer-inline.ts"
import { fmtImdbRating, parseHmsToSeconds } from "@/scripts/lib/format.js"
import { setRichPresence, clearRichPresence } from "@/scripts/lib/discord-rpc.js"
import { t, initI18n, getActiveLocale } from "@/scripts/lib/i18n.js"
import {
  mountPlayer,
  getExternalLauncher,
  subscribeExternalPlayerExit,
  androidExternalAvailable,
  externalPlayersAvailable,
  listAndroidVideoPlayerApps,
  openStreamInAndroidPackage,
  androidMimeForUrl,
} from "@/scripts/lib/player-runtime.ts"
import { beginExternalSession, externalSrcKey } from "@/scripts/lib/external-progress.ts"
import { toast, toastError } from "@/scripts/lib/toast.js"
import {
  setupExternalPlayerButton,
  surfaceLaunchErrorFallback,
  surfaceAndroidHandoffError,
} from "@/scripts/lib/external-player-button.ts"
import { setupPlayOnTvButton } from "@/scripts/lib/play-on-tv-button.ts"
import { openAndroidPlayerPicker } from "@/scripts/lib/player-picker-dialog.ts"
import { pickExternalPlayer } from "@/scripts/lib/external-player-choice-dialog.ts"
import { createVideoScaleController } from "@/scripts/lib/video-scale.ts"
import { openVideoScaleDialog, videoScaleModeLabelKey } from "@/scripts/lib/video-scale-dialog.ts"
import { createSubtitleDelayController } from "@/scripts/lib/subtitle-delay-dialog.ts"
import { buildSeriesStreamUrl } from "@/scripts/lib/stream-urls.ts"
import { attachPosterContextMenu } from "@/scripts/lib/poster-menu.ts"
import { attachPlayerInsights } from "@/scripts/lib/player-stats.ts"
import { createVodPlaybackToasts } from "@/scripts/lib/vod-playback-toasts.ts"
import { mountVodPlayback } from "@/scripts/lib/vod-mount.ts"
import { parseHttpStatusPrefix } from "@/scripts/lib/mpv-embedded.ts"

const SERIES_INFO_TTL_MS = 7 * 24 * 60 * 60 * 1000
const seriesRecentDwell = createDwellScheduler<{ playlistId: string; id: number; name: string; logo: string | null }>(
  (entry) => pushRecent(entry.playlistId, "series", entry.id, entry.name, entry.logo),
  (entry) => `${entry.playlistId}:${entry.id}`
)

// ----------------------------
// Refs
// ----------------------------
const backLink = document.getElementById("series-detail-back")
const ambientEl = document.getElementById("series-detail-ambient")
const titleEl = document.getElementById("series-detail-title")
const nowPlayingEl = document.getElementById("series-now-playing")
const metaEl = document.getElementById("series-detail-meta")
const langsEl = document.getElementById("series-detail-langs")
const plotEl = document.getElementById("series-detail-plot")
const posterEl = document.getElementById("series-detail-poster")
const playerWrap = document.getElementById("series-detail-player-wrap")
const favBtn = document.getElementById("series-detail-fav")
const watchBtn = document.getElementById("series-detail-watch")
const watchLabelEl = document.getElementById("series-detail-watch-label")
const trailerBtn = document.getElementById("series-detail-trailer")
const taglineEl = document.getElementById("series-detail-tagline")
const directorEl = document.getElementById("series-detail-director")
const castSection = document.getElementById("series-detail-cast")
const castListEl = document.getElementById("series-detail-cast-list")
const similarSection = document.getElementById("series-detail-similar")
const similarListEl = document.getElementById("series-detail-similar-list")
if (castListEl) dragScroll(castListEl)
if (similarListEl) dragScroll(similarListEl)
let trailerUrl = ""
const seasonTabs = document.getElementById("series-season-tabs")
const episodeList = document.getElementById("series-episode-list")

wireDetailBackLink(backLink, "/series")

// ----------------------------
// State
// ----------------------------
const urlParams = new URLSearchParams(location.search)
const seriesId = Number(urlParams.get("id") || "0")
const requestedPlaylistId = readDetailPlaylistParam(location.search)
const autoplayEpisodeId = urlParams.get("autoplay") === "1"
  ? Number(urlParams.get("episode") || "0") || null
  : null
let autoplayPending = !!autoplayEpisodeId
let detailPlaylistId = ""
let creds = { host: "", port: "", user: "", pass: "" }
let series = null
let seriesInfoRaw = null
let episodesByKey = null
let currentSeason = ""
let currentPlayingEpisodeId = null
let tabsStaggered = false
let episodesStaggered = false
let externalPresenceActive = false
let resolvedTmdbId = null
let resolvedTvdbId = null
let enrichRequestId = 0
let seriesCatalogPromise = null
let seasonEnrichRequestId = 0
let metaYearText = ""
let metaGenreText = ""
let metaRatingText = ""
let metaSeasonsText = ""
let heroPosterUrl = null
let heroTmdbBackdropUrl = null
let heroProviderBackdropUrl = null
let heroSettled = false
let paintedHeroPosterUrl = null
let earlyEnrichmentHandled = false
let earlyEnrichmentNeedsFill = false
let earlyEnrichmentPopulatedSimilar = false
let providerPlotApplied = false

const setAmbient = (url) => setAmbientOn(ambientEl, url)

function applyHeroTint(url) {
  peekPosterTint(url).then((css) => {
    if (css && posterEl && !heroSettled) posterEl.style.setProperty("--xt-poster-tint", css)
  })
}

// Paints the hero once, at whichever point the caller decided enough is known.
function settleHero() {
  if (heroSettled) return
  heroSettled = true
  paintedHeroPosterUrl = heroPosterUrl
  paintHeroOn(posterEl, {
    name: series?.name || "",
    posterUrl: heroPosterUrl,
    backdropUrls: [heroProviderBackdropUrl, heroTmdbBackdropUrl],
  })
}

// Enrichment can land after the hero settled (no TMDb key, or a warm-cache paint),
// so repaint when it actually brought better artwork.
function repaintHeroIfArtworkChanged() {
  if (!heroSettled || heroPosterUrl === paintedHeroPosterUrl) return
  paintedHeroPosterUrl = heroPosterUrl
  paintHeroOn(posterEl, {
    name: series?.name || "",
    posterUrl: heroPosterUrl,
    backdropUrls: [heroProviderBackdropUrl, heroTmdbBackdropUrl],
  })
}

function buildEpisodeStreamUrl(ep, c = creds) {
  if (ep?._directUrl) return ep._directUrl
  if (!c.host || !c.user || !c.pass) return ""
  return buildSeriesStreamUrl(c, ep.id, ep.container_extension)
}

// ----------------------------
// Right-click / long-press menu: "Test stream" / "Copy stream URL" per episode. Reuses
// attachPosterContextMenu's wiring, but built locally since episodes don't fit openPosterMenu's shape.
// ----------------------------
let episodeMenuEl = null

function closeEpisodeMenu() {
  if (!episodeMenuEl) return
  episodeMenuEl.remove()
  episodeMenuEl = null
  document.removeEventListener("pointerdown", onEpisodeMenuOutside, true)
  document.removeEventListener("keydown", onEpisodeMenuKey, true)
  window.removeEventListener("blur", closeEpisodeMenu)
  window.removeEventListener("resize", closeEpisodeMenu)
}

function onEpisodeMenuOutside(event) {
  if (!episodeMenuEl) return
  if (episodeMenuEl.contains(event.target)) return
  closeEpisodeMenu()
}

function onEpisodeMenuKey(event) {
  if (event.key === "Escape") {
    event.preventDefault()
    closeEpisodeMenu()
  }
}

function makeEpisodeMenuItem(label, handler) {
  const btn = document.createElement("button")
  btn.type = "button"
  btn.setAttribute("role", "menuitem")
  btn.className =
    "w-full text-left px-3 py-2.5 min-h-11 rounded-lg text-sm " +
    "hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:ring-1 focus-visible:ring-accent " +
    "outline-none transition-colors"
  btn.textContent = label
  btn.addEventListener("click", () => {
    closeEpisodeMenu()
    try {
      handler()
    } catch (error) {
      log.warn("[xt:series-detail] episode menu handler threw:", error)
    }
  })
  return btn
}

function episodeMenuTitle(ep) {
  return ep.title || t("series.episode.fallback", { n: ep.episode_num || "" })
}

function desktopExternalKinds() {
  return EXTERNAL_PLAYER_BACKENDS.filter((kind) => getPlayerPath(kind))
}

function externalPlayerLabel(kind) {
  const playerName = kind === "vlc" ? "VLC" : String(kind).toUpperCase()
  const localized = t("settings.playback.openIn", { player: playerName })
  return localized && localized !== "settings.playback.openIn" ? localized : `Open in ${playerName}`
}

function openInPlayerLabel() {
  const localized = t("settings.playback.openInSystem")
  return localized && localized !== "settings.playback.openInSystem" ? localized : "Open in player…"
}

// Desktop escape hatch: reuses launchExternalPlayback, prompting via the
// choice dialog when "ask each time" and multiple players are configured.
async function launchEpisodeExternally(ep, src, desktopKind) {
  try { vjs?.pause?.() } catch {}
  let kind = desktopKind
  if (!kind) {
    const chosen = await pickExternalPlayer(desktopExternalKinds(), { subtitle: episodeMenuTitle(ep) || undefined })
    if (!chosen) return
    kind = chosen
  }
  const saved = detailPlaylistId ? getProgress(detailPlaylistId, "episode", ep.id) : null
  const resumeSeconds = saved && !saved.completed && saved.position > RESUME_MIN_SECONDS ? saved.position : 0
  try {
    await launchExternalPlayback(kind, src, resumeSeconds, ep)
  } catch (error) {
    surfaceLaunchErrorFallback(error, kind, "[xt:series-detail]")
  }
}

// Android escape hatch: mirrors external-player-button.ts's "system" flow -
// remembered app first, else the in-app picker (chooser routing is unreliable).
async function launchEpisodeOnAndroid(ep, src) {
  try { vjs?.pause?.() } catch {}
  const title = episodeMenuTitle(ep)
  const mime = androidMimeForUrl(src)
  const apps = listAndroidVideoPlayerApps(src, mime)
  if (apps.length === 0) {
    toastError(
      t("settings.playback.androidNoHandler") ||
        "No app on this device can play this stream. Install VLC or MX Player."
    )
    return
  }
  const remembered = getRememberedAndroidPlayer()
  if (remembered) {
    const stillInstalled = apps.find((app) => app.pkg === remembered.pkg)
    if (stillInstalled) {
      toast({
        title:
          t("settings.playback.launching", { player: stillInstalled.label || stillInstalled.pkg }) ||
          `Launching ${stillInstalled.label || stillInstalled.pkg}…`,
        duration: 2000,
      })
      try {
        await openStreamInAndroidPackage(stillInstalled.pkg, src, {
          activity: stillInstalled.activity || remembered.activity || null,
          title,
          mime,
        })
      } catch (error) {
        surfaceAndroidHandoffError(error, "system")
      }
      return
    }
    clearRememberedAndroidPlayer()
  }
  const choice = await openAndroidPlayerPicker({ apps, contentTitle: title })
  if (!choice) return
  const { app: pickedApp, remember } = choice
  if (remember) {
    setRememberedAndroidPlayer({
      pkg: pickedApp.pkg,
      activity: pickedApp.activity,
      label: pickedApp.label || pickedApp.pkg,
      icon: pickedApp.icon,
    })
  }
  toast({
    title:
      t("settings.playback.launching", { player: pickedApp.label || pickedApp.pkg }) ||
      `Launching ${pickedApp.label || pickedApp.pkg}…`,
    duration: 2000,
  })
  try {
    await openStreamInAndroidPackage(pickedApp.pkg, src, {
      activity: pickedApp.activity || null,
      title,
      mime,
    })
  } catch (error) {
    surfaceAndroidHandoffError(error, "system")
  }
}

function openEpisodeMenu(ep, anchor, point) {
  closeEpisodeMenu()
  const url = buildEpisodeStreamUrl(ep)
  if (!url) return

  const menu = document.createElement("div")
  menu.id = "xt-episode-menu"
  menu.className =
    "fixed z-50 min-w-[12rem] rounded-xl border border-line bg-surface text-fg shadow-2xl " +
    "p-1 flex flex-col gap-0.5 poster-menu-enter"
  menu.setAttribute("role", "menu")
  menu.setAttribute(
    "aria-label",
    t("list.menu.ariaFor", { name: episodeMenuTitle(ep) || t("list.fallbackTitle") })
  )

  if (isTauri && detailPlaylistId && series) {
    const saved = getProgress(detailPlaylistId, "episode", ep.id)
    const resumeSeconds = saved && !saved.completed && saved.position > RESUME_MIN_SECONDS ? saved.position : 0
    const durationSeconds = episodeDurationSeconds(ep)
    menu.appendChild(
      makeEpisodeMenuItem(
        t("cast.menu.playOnTv"),
        castXtreamEpisodeToTv({
          creds,
          playlistId: detailPlaylistId,
          seriesId: series.id,
          episodeId: ep.id,
          containerExt: ep.container_extension,
          season: Number(ep.season || currentSeason) || 0,
          episodeNum: Number(ep.episode_num) || 0,
          title: episodeCastTitle(ep),
          logo: series.logo || null,
          resumeSeconds,
          durationSeconds: durationSeconds > 0 ? durationSeconds : undefined,
          contentHref: detailHrefFor("series", series.id, { playlistId: detailPlaylistId }),
          src: ep._directUrl || undefined,
        })
      )
    )
  }

  const watchedOn = detailPlaylistId ? isCompleted(detailPlaylistId, "episode", ep.id) : false
  menu.appendChild(
    makeEpisodeMenuItem(
      t(watchedOn ? "list.menu.watchedUnmark" : "list.menu.watchedMark"),
      () => {
        if (!detailPlaylistId) return
        if (watchedOn) clearProgress(detailPlaylistId, "episode", ep.id)
        else markCompleted(detailPlaylistId, "episode", ep.id, progressExtrasFor(ep))
        renderEpisodes()
      }
    )
  )

  if (androidExternalAvailable) {
    menu.appendChild(
      makeEpisodeMenuItem(openInPlayerLabel(), () => {
        launchEpisodeOnAndroid(ep, url)
      })
    )
  } else if (externalPlayersAvailable) {
    const configuredKinds = desktopExternalKinds()
    if (configuredKinds.length > 1 && getExternalPlayerPref() !== "ask") {
      for (const kind of configuredKinds) {
        menu.appendChild(
          makeEpisodeMenuItem(externalPlayerLabel(kind), () => {
            launchEpisodeExternally(ep, url, kind)
          })
        )
      }
    } else if (configuredKinds.length > 0) {
      const soloKind = configuredKinds.length === 1 ? configuredKinds[0] : null
      menu.appendChild(
        makeEpisodeMenuItem(soloKind ? externalPlayerLabel(soloKind) : openInPlayerLabel(), () => {
          launchEpisodeExternally(ep, url, soloKind)
        })
      )
    }
  }

  menu.appendChild(
    makeEpisodeMenuItem(t("stream.menu.test"), () => {
      import("@/scripts/lib/stream-diagnostic-dialog.js").then(({ openStreamDiagnostic }) => {
        openStreamDiagnostic({ url, title: episodeMenuTitle(ep) })
      })
    })
  )
  menu.appendChild(
    makeEpisodeMenuItem(t("stream.menu.copy"), async () => {
      try {
        const { writeClipboardText } = await import("@/scripts/lib/clipboard")
        await writeClipboardText(url)
        toast({ title: t("stream.toast.copied"), duration: 2200 })
      } catch (error) {
        log.warn("[xt:series-detail] copy stream URL failed:", error)
        toast({ title: t("toast.copyError"), variant: "warn", duration: 2800 })
      }
    })
  )

  document.body.appendChild(menu)

  const margin = 8
  const rect = menu.getBoundingClientRect()
  let left
  let top
  if (point) {
    left = Math.min(point.x, window.innerWidth - rect.width - margin)
    top = Math.min(point.y, window.innerHeight - rect.height - margin)
  } else {
    const anchorRect = anchor.getBoundingClientRect()
    left = Math.min(anchorRect.right + 6, window.innerWidth - rect.width - margin)
    top = Math.min(anchorRect.top, window.innerHeight - rect.height - margin)
  }
  menu.style.left = `${Math.max(margin, left)}px`
  menu.style.top = `${Math.max(margin, top)}px`

  episodeMenuEl = menu
  document.addEventListener("pointerdown", onEpisodeMenuOutside, true)
  document.addEventListener("keydown", onEpisodeMenuKey, true)
  window.addEventListener("blur", closeEpisodeMenu)
  window.addEventListener("resize", closeEpisodeMenu)

  const first = menu.querySelector("button[role='menuitem']")
  first?.focus({ preventScroll: true })
}

function syncFavButton() {
  if (!favBtn || !series || !detailPlaylistId) return
  const fav = isFavorite(detailPlaylistId, "series", series.id)
  favBtn.textContent = fav ? t("detail.action.removeFavorite") : t("detail.action.addFavorite")
  favBtn.classList.toggle("text-accent", fav)
  favBtn.setAttribute("aria-pressed", String(fav))
}

function syncWatchButton() {
  if (!watchBtn || !series || !detailPlaylistId) return
  const onWatchlist = isOnWatchlist(detailPlaylistId, "series", series.id)
  if (watchLabelEl) {
    watchLabelEl.textContent = onWatchlist ? t("detail.watchlist.on") : t("detail.action.watchLater")
  }
  watchBtn.classList.toggle("text-accent", onWatchlist)
  watchBtn.setAttribute("aria-pressed", String(onWatchlist))
}

// ----------------------------
// Episode list rendering
// ----------------------------
const episodeRecoverySpecs = new Map()
function episodeRecoverySpec(ep, url) {
  if (!series || !ep || !url) return null
  const season = ep.season ?? currentSeason ?? null
  const episode = ep.episode_num ?? null
  const title = (series.name ? `${series.name} - ` : "") + `S${season || "?"}E${episode || "?"}` + (ep.title ? ` - ${ep.title}` : "")
  return { url, title, ext: ep.container_extension || inferExt(url, "mp4"), source: { kind: "episode", playlistId: detailPlaylistId, id: ep.id, seriesId: series.id, seriesName: series.name || "", season, episode, logo: series.logo || null } }
}
function findDownloadByUrl(url) {
  const spec = episodeRecoverySpecs.get(url)
  return spec ? findDownloadForCatalog(spec) : listDownloads().find((d) => d.url === url) || null
}

function downloadButtonState(d) {
  if (!d) return { label: t("detail.action.download"), disabled: false, title: t("series.download.tooltip") }
  switch (d.status) {
    case "downloading": {
      const pct = d.bytesTotal > 0 ? Math.floor((d.bytesDone / d.bytesTotal) * 100) : null
      return { label: pct !== null ? `${pct}%` : "…", disabled: false, title: t("detail.download.tapPause") }
    }
    case "queued":    return { label: t("detail.download.queued"), disabled: false, title: t("detail.download.waitingSlot") }
    case "done":      return { label: t("detail.download.saved"), disabled: true, title: d.path ? t("detail.download.savedTo", { path: d.path }) : t("detail.download.saved") }
    case "paused":    return { label: t("detail.download.resume"), disabled: false, title: t("detail.download.tapResume") }
    case "stalled":   return { label: t("detail.download.retry"), disabled: false, title: t("detail.download.tapRetry") }
    case "error":     return { label: t("detail.download.retry"), disabled: false, title: d.error || t("detail.download.failedRetry") }
    case "cancelled": return { label: t("detail.action.download"), disabled: false, title: t("series.download.reDownload") }
    default:          return { label: t("detail.action.download"), disabled: false }
  }
}

function applyDownloadButtonState(btn, d) {
  const labelEl = btn.querySelector("[data-dl-label]")
  const s = downloadButtonState(d)
  if (labelEl) labelEl.textContent = s.label
  if (s.disabled) btn.setAttribute("disabled", "")
  else btn.removeAttribute("disabled")
  if (s.title) btn.title = s.title
  else btn.removeAttribute("title")
  btn.dataset.dlStatus = d?.status || "idle"
}

function renderSeasonTabs(seasonKeys) {
  if (!seasonTabs) return
  seasonTabs.replaceChildren()
  if (!seasonKeys.length) {
    seasonTabs.style.display = "none"
    return
  }
  seasonTabs.style.display = ""
  for (const [tabIndex, key] of seasonKeys.entries()) {
    const btn = document.createElement("button")
    btn.type = "button"
    btn.dataset.season = key
    btn.className =
      "rounded-lg px-3 py-1.5 text-sm border outline-none transition-colors " +
      (key === currentSeason
        ? "border-accent bg-accent-soft text-fg"
        : "border-line text-fg-2 hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:text-fg")
    if (!tabsStaggered) {
      btn.classList.add("dt-child-enter")
      btn.style.animationDelay = `${340 + tabIndex * 50}ms`
    }
    btn.textContent = t("series.season", { n: key })
    btn.addEventListener("click", () => {
      if (currentSeason === key) return
      const oldKey = currentSeason
      const direction = (Number(key) || 0) > (Number(oldKey) || 0) ? 1 : -1
      currentSeason = key
      renderSeasonTabs(seasonKeys)
      slotMachineEpisodes(direction)
    })
    seasonTabs.appendChild(btn)
  }
  if (seasonKeys.length) tabsStaggered = true
}

function slotMachineEpisodes(direction) {
  if (!episodeList) return
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  if (reduceMotion) {
    renderEpisodes()
    return
  }
  const dy = direction >= 0 ? -16 : 16
  const dyIn = direction >= 0 ? 16 : -16
  const easing = "cubic-bezier(0.16, 1, 0.3, 1)"
  episodeList.animate(
    [
      { opacity: 1, transform: "translateY(0)" },
      { opacity: 0, transform: `translateY(${dy}px)` },
    ],
    { duration: 180, easing, fill: "forwards" }
  ).onfinish = () => {
    renderEpisodes()
    episodeList.animate(
      [
        { opacity: 0, transform: `translateY(${dyIn}px)` },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 280, easing, fill: "forwards" }
    )
  }
}

// Number("") is 0, which Kodi reads as the Specials season
function toIndex(value) {
  if (value == null || value === "") return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function renderEpisodes() {
  episodeRecoverySpecs.clear()
  if (!episodeList) return
  closeEpisodeMenu()
  episodeList.replaceChildren()
  const eps = episodesByKey?.[currentSeason] || []
  if (!eps.length) {
    const empty = document.createElement("div")
    empty.className = "text-fg-3 text-sm py-3"
    empty.textContent = t("series.episodes.empty")
    episodeList.appendChild(empty)
    return
  }
  for (const [rowIndex, ep] of eps.entries()) {
    const row = document.createElement("div")
    row.className =
      "episode-row flex items-center gap-3 p-3 rounded-xl bg-surface-2/40 " +
      "transition-colors hover:bg-surface-2 focus-within:bg-surface-2"
    row.dataset.epId = String(ep.id)
    row.dataset.epNum = String(ep.episode_num ?? "")
    if (!episodesStaggered) {
      row.classList.add("dt-child-enter")
      row.style.animationDelay = `${400 + Math.min(rowIndex, 9) * 40}ms`
    }
    if (currentPlayingEpisodeId != null && Number(ep.id) === currentPlayingEpisodeId) {
      row.dataset.nowPlaying = "true"
    }
    if (
      detailPlaylistId &&
      isCompleted(detailPlaylistId, "episode", ep.id)
    ) {
      row.dataset.watched = "true"
    }

    const playBtn = document.createElement("button")
    playBtn.type = "button"
    playBtn.className =
      "flex flex-1 min-w-0 items-center gap-3 text-left outline-none rounded-lg " +
      "focus-visible:ring-1 focus-visible:ring-accent"
    playBtn.addEventListener("click", () => playEpisode(ep))

    const num = document.createElement("div")
    num.dataset.role = "ep-num"
    num.className =
      "episode-num shrink-0 size-10 rounded-md bg-surface-3 flex items-center justify-center text-sm font-semibold tabular-nums text-fg-2"
    num.textContent = `E${ep.episode_num || "?"}`
    playBtn.appendChild(num)

    const wrap = document.createElement("div")
    wrap.className = "min-w-0 flex-1"
    const title = document.createElement("div")
    title.dataset.role = "ep-title"
    title.className = "truncate text-sm font-medium text-fg"
    title.textContent = ep.title || t("series.episode.fallback", { n: ep.episode_num || "" })
    wrap.appendChild(title)

    const meta = document.createElement("div")
    meta.className = "truncate text-xs text-fg-3 tabular-nums"
    const bits = []
    const dur = ep.info?.duration || ""
    if (dur) bits.push(dur)
    const released = ep.info?.release_date || ep.info?.releaseDate || ""
    if (released) bits.push(released)
    meta.textContent = bits.join(" • ")
    wrap.appendChild(meta)

    const overview = document.createElement("div")
    overview.dataset.role = "ep-overview"
    overview.className = "text-xs text-fg-3 line-clamp-2 empty:hidden mt-0.5"
    wrap.appendChild(overview)

    playBtn.appendChild(wrap)

    const epProgress = detailPlaylistId
      ? getProgress(detailPlaylistId, "episode", ep.id)
      : null
    const canResume =
      epProgress && !epProgress.completed && epProgress.position > RESUME_MIN_SECONDS

    const arrow = document.createElement("span")
    arrow.className = "shrink-0 text-fg-3 text-base"
    arrow.textContent = "▶"
    playBtn.appendChild(arrow)

    row.appendChild(playBtn)

    if (canResume) {
      const restartBtn = document.createElement("button")
      restartBtn.type = "button"
      restartBtn.className =
        "shrink-0 rounded-lg border border-line min-h-11 min-w-11 inline-flex items-center justify-center text-fg-3 " +
        "hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:text-fg focus-visible:border-accent " +
        "outline-none transition-colors"
      restartBtn.title = t("detail.action.startBeginning")
      restartBtn.setAttribute(
        "aria-label",
        t("series.episode.startBeginningAria", { title: ep.title || t("series.episode.fallback", { n: ep.episode_num || "" }) })
      )
      restartBtn.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="size-4"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/></svg>'
      restartBtn.addEventListener("click", (e) => {
        e.stopPropagation()
        if (!detailPlaylistId) return
        clearProgress(detailPlaylistId, "episode", ep.id)
        playEpisode(ep)
      })
      row.appendChild(restartBtn)

      const fraction =
        epProgress.duration > 0
          ? Math.max(0, Math.min(1, epProgress.position / epProgress.duration))
          : 0
      const progressEl = document.createElement("div")
      progressEl.className =
        "absolute left-3 right-3 bottom-1 h-0.5 rounded-full bg-line/40 overflow-hidden pointer-events-none"
      const progressFill = document.createElement("div")
      progressFill.className = "h-full bg-accent"
      progressFill.style.width = `${fraction * 100}%`
      progressEl.appendChild(progressFill)
      row.appendChild(progressEl)
      row.classList.add("relative")
    }

    if (isDownloadable()) {
      const epUrl = buildEpisodeStreamUrl(ep)
      if (epUrl) {
        const spec = episodeRecoverySpec(ep, epUrl)
        if (spec) episodeRecoverySpecs.set(epUrl, spec)
        const dlBtn = document.createElement("button")
        dlBtn.type = "button"
        dlBtn.className =
          "shrink-0 rounded-lg border border-line min-h-11 min-w-24 px-3 text-xs text-fg-2 tabular-nums " +
          "hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:text-fg focus-visible:border-accent " +
          "outline-none transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
        dlBtn.dataset.dlUrl = epUrl
        const dlLabel = document.createElement("span")
        dlLabel.dataset.dlLabel = "1"
        dlBtn.appendChild(dlLabel)
        applyDownloadButtonState(dlBtn, findDownloadByUrl(epUrl))
        dlBtn.addEventListener("click", async (e) => {
          e.stopPropagation()
          const existing = findDownloadByUrl(epUrl)
          if (existing?.status === "downloading" || existing?.status === "queued") {
            pauseDownload(existing.id)
            return
          }
          if (
            existing &&
            (existing.status === "paused" ||
              existing.status === "stalled" ||
              existing.status === "error")
          ) {
            dlBtn.setAttribute("disabled", "")
            if (dlLabel) dlLabel.textContent = t("series.download.resuming")
            resumeDownload(existing.id)
            return
          }
          try {
            dlBtn.setAttribute("disabled", "")
            if (dlLabel) dlLabel.textContent = t("detail.download.starting")
            const epTitle =
              (series?.name ? `${series.name} - ` : "") +
              `S${currentSeason || "?"}E${ep.episode_num || "?"}` +
              (ep.title ? ` - ${ep.title}` : "")
            const seriesInfo = seriesInfoRaw?.info || {}
            const epInfo = ep.info || {}
            const epDurationSecs = Number(epInfo.duration_secs || 0)
            await startDownload({
              url: epUrl,
              title: epTitle,
              ext: ep.container_extension || inferExt(epUrl, "mp4"),
              source: {
                kind: "episode",
                playlistId: detailPlaylistId,
                id: ep.id,
                seriesId: series?.id ?? null,
                seriesName: series?.name || "",
                season: ep.season ?? currentSeason ?? null,
                episode: ep.episode_num ?? null,
                logo: series?.logo || null,
              },
              nfo: {
                type: "episode",
                showTitle: series?.name || seriesInfo.name || seriesInfo.title || "",
                title: ep.title || "",
                season: toIndex(ep.season) ?? toIndex(currentSeason),
                episode: toIndex(ep.episode_num),
                aired: epInfo.release_date || epInfo.releaseDate || "",
                plot: epInfo.plot || seriesInfo.plot || seriesInfo.description || series?.plot || "",
                genre: seriesInfo.genre || seriesInfo.category || "",
                rating: epInfo.rating || seriesInfo.rating || seriesInfo.rating_5based || series?.rating || "",
                runtimeMinutes: epDurationSecs > 0 ? Math.round(epDurationSecs / 60) : 0,
                poster: epInfo.movie_image || seriesInfo.cover || seriesInfo.cover_big || series?.logo || "",
              },
            })
          } catch (err) {
            log.error("Episode download failed:", err)
            dlBtn.removeAttribute("disabled")
            if (dlLabel) dlLabel.textContent = t("detail.download.failed")
            dlBtn.title = String(err?.message || err)
          }
        })
        row.appendChild(dlBtn)
      }
    }

    attachPosterContextMenu(row, (anchor, point) => openEpisodeMenu(ep, anchor, point))

    episodeList.appendChild(row)
  }
  if (eps.length) episodesStaggered = true
  defaultPlayEpisode = pickDefaultPlayEpisode()
  playTvBtnHandle?.refresh()
  try { window.SpatialNavigation?.makeFocusable?.() } catch {}
  refreshSeasonEnrichment().catch((err) => {
    log.warn("[xt:series-detail] season tmdb enrichment failed:", err)
  })
}

function syncEpisodeDownloadButtons() {
  if (!episodeList) return
  const buttons = episodeList.querySelectorAll("button[data-dl-url]")
  if (!buttons.length) return
  const byUrl = new Map()
  for (const d of listDownloads()) {
    if (d?.url) byUrl.set(d.url, d)
  }
  for (const btn of buttons) {
    const url = btn.dataset.dlUrl
    if (!url) continue
    applyDownloadButtonState(btn, byUrl.get(url) || findDownloadByUrl(url))
  }
}

document.addEventListener(DOWNLOAD_PROGRESS_EVENT, syncEpisodeDownloadButtons)
document.addEventListener(DOWNLOADS_LIST_EVENT, syncEpisodeDownloadButtons)

function renderDownloadedEpisodes(downloads) {
  const byKey = {}
  for (const dl of downloads) {
    const src = dl.source || {}
    const seasonKey = String(src.season ?? "1")
    const seriesName = src.seriesName || ""
    const cleanedTitle = seriesName
      ? String(dl.title || "")
          .replace(`${seriesName} - `, "")
          .replace(/^S\d+E\d+\s*-\s*/, "")
      : (dl.title || "")
    const extMatch = String(dl.url || "").match(/\.([a-z0-9]{2,5})(?:\?|$)/i)
    const ep = {
      id: src.id ?? null,
      season: src.season ?? "1",
      episode_num: src.episode ?? null,
      title: cleanedTitle,
      container_extension: extMatch?.[1] || "mp4",
      _directUrl: dl.url,
    }
    ;(byKey[seasonKey] = byKey[seasonKey] || []).push(ep)
  }
  for (const k of Object.keys(byKey)) {
    byKey[k].sort(
      (a, b) => (Number(a.episode_num) || 0) - (Number(b.episode_num) || 0)
    )
  }
  episodesByKey = byKey
  const seasonKeys = Object.keys(byKey).sort((a, b) => Number(a) - Number(b))
  if (!seasonKeys.includes(currentSeason)) {
    currentSeason = seasonKeys[0] || ""
  }
  renderSeasonTabs(seasonKeys)
  renderEpisodes()
}

function applySeriesInfo(data) {
  seriesInfoRaw = data
  const info = data?.info || {}
  const seasons = Array.isArray(data?.seasons) ? data.seasons : []

  // Poster: prefer the per-item API fields when the list-cache logo is
  // missing. info.cover is the standard Xtream key for series art.
  const apiName = info.name || info.title || ""
  const fallbackName = t("list.seriesFallback", { id: seriesId })
  if (apiName && series && (!series.name || series.name === fallbackName)) {
    series.name = apiName
    if (titleEl) titleEl.textContent = displayTitle(apiName)
  }

  const apiPoster = info.cover || info.cover_big || info.movie_image || null
  const apiBackdropPath = info.backdrop_path
  const apiLogo = apiPoster || (Array.isArray(apiBackdropPath) ? apiBackdropPath[0] : apiBackdropPath) || null
  if (apiLogo && (!series || !series.logo)) {
    if (series) series.logo = apiLogo
    heroPosterUrl = apiLogo
    setAmbient(apiLogo)
  }
  heroProviderBackdropUrl = sanitizeProviderBackdropUrl(apiBackdropPath, heroPosterUrl)
  if (heroProviderBackdropUrl) setAmbient(heroProviderBackdropUrl)
  // Hero stays in its skeleton state - settleHero() at the call site decides when to paint it once.
  let byKey = {}
  if (data?.episodes && typeof data.episodes === "object") {
    if (Array.isArray(data.episodes)) {
      for (const ep of data.episodes) {
        const k = String(ep?.season ?? "1")
        ;(byKey[k] = byKey[k] || []).push(ep)
      }
    } else {
      byKey = data.episodes
    }
  }

  const year = info.releaseDate || info.releasedate || info.year || series?.year || ""
  const rating = info.rating || info.rating_5based || series?.rating || ""
  const genre = info.genre || info.category || ""
  const cast = info.cast || ""
  const plot = info.plot || info.description || series?.plot || ""

  metaYearText = year ? extractDisplayYear(year) : ""
  metaGenreText = genre || ""
  metaRatingText = fmtImdbRating(rating)
  metaSeasonsText = seasons.length ? `${seasons.length} season${seasons.length > 1 ? "s" : ""}` : ""
  renderMetaLine()
  if (detailPlaylistId) noteDetailGenres(detailPlaylistId, "series", seriesId, genre)
  providerPlotApplied = Boolean(plot.trim())
  if (plotEl) {
    plotEl.textContent = plot || (cast ? t("series.castPrefix", { cast }) : t("detail.noDescription"))
  }

  trailerUrl = youtubeUrlFromTrailer(info.youtube_trailer || "")
  if (trailerBtn) {
    if (trailerUrl) trailerBtn.removeAttribute("hidden")
    else trailerBtn.setAttribute("hidden", "")
  }

  if (!isTmdbActive()) {
    renderProviderPeopleChips(providerPeopleNames(parseProviderPeople(info)))
  }

  episodesByKey = byKey
  const seasonKeys = Object.keys(byKey).sort((a, b) => Number(a) - Number(b))
  if (!seasonKeys.includes(currentSeason)) {
    currentSeason = seasonKeys[0] || ""
  }

  // Autoplay handoff from /downloads: find the requested episode, switch
  // to its season, then trigger playback.
  if (autoplayPending && autoplayEpisodeId) {
    let targetEp = null
    let targetSeason = ""
    for (const key of seasonKeys) {
      const ep = (byKey[key] || []).find((e) => Number(e.id) === autoplayEpisodeId)
      if (ep) {
        targetEp = ep
        targetSeason = key
        break
      }
    }
    if (targetEp) {
      currentSeason = targetSeason
      currentPlayingEpisodeId = autoplayEpisodeId
    }

    renderSeasonTabs(seasonKeys)
    renderEpisodes()

    if (targetEp) {
      autoplayPending = false
      try {
        urlParams.delete("autoplay")
        urlParams.delete("episode")
        const next = urlParams.toString()
        history.replaceState(
          null,
          "",
          location.pathname + (next ? `?${next}` : "")
        )
      } catch {}
      playEpisode(targetEp)
    }
    return
  }

  renderSeasonTabs(seasonKeys)
  renderEpisodes()
}

// Genre/rating repeat in the facts column at lg+, so the compact strip hides its own copies there.
function renderMetaLine() {
  if (!metaEl) return
  const bits = []
  if (metaYearText) bits.push(`<span class="meta-item">${escapeDetailText(metaYearText)}</span>`)
  if (metaSeasonsText) bits.push(`<span class="meta-item">${metaSeasonsText}</span>`)
  if (metaGenreText) bits.push(`<span class="meta-item lg:hidden">${escapeDetailText(metaGenreText)}</span>`)
  if (metaRatingText) {
    bits.push(
      '<span class="meta-item inline-flex items-center gap-1 text-fg-2 lg:hidden" aria-label="IMDB rating ' +
        metaRatingText +
        ' out of 10">' +
        '<svg viewBox="0 0 24 24" width="0.95em" height="0.95em" fill="currentColor" aria-hidden="true" class="text-accent">' +
        '<path d="M12 17.75l-6.18 3.25 1.18-6.88L2 9.25l6.91-1L12 2l3.09 6.25 6.91 1-5 4.87 1.18 6.88z"/>' +
        "</svg>" +
        `<span class="font-medium tabular-nums">${metaRatingText}</span>` +
        '<span class="text-fg-3">/10</span>' +
        "</span>"
    )
  }
  metaEl.innerHTML = bits.join("")
  renderFactsColumn()
}

// Facts column at lg+: same module state as the compact meta strip, no extra data reads.
// Year/seasons stay in the strip only - the strip keeps them visible at lg+ too.
function renderFactsColumn() {
  setFactRow("series-detail-fact-genre", metaGenreText)
  setFactRow("series-detail-fact-rating", metaRatingText)
}

// ----------------------------
// TMDb enrichment
// ----------------------------
function resetTmdbEnrichmentUI() {
  resolvedTmdbId = null
  resolvedTvdbId = null
  if (directorEl) {
    directorEl.textContent = ""
    directorEl.setAttribute("hidden", "")
  }
  if (taglineEl) {
    taglineEl.textContent = ""
    taglineEl.setAttribute("hidden", "")
  }
  metaGenreText = ""
  metaRatingText = ""
  metaYearText = ""
  document.getElementById("series-detail-fact-genre")?.setAttribute("hidden", "")
  document.getElementById("series-detail-fact-rating")?.setAttribute("hidden", "")
  if (castSection) castSection.setAttribute("hidden", "")
  castListEl?.replaceChildren()
  if (similarSection) similarSection.setAttribute("hidden", "")
  similarListEl?.replaceChildren()
  document.getElementById("series-detail-provider-people")?.setAttribute("hidden", "")
}

function patchDirector(director, tmdbPersonId) {
  patchDirectorElement(directorEl, director, tmdbPersonId, personFilterHref)
}

function patchTagline(tagline) {
  patchTaglineElement(taglineEl, tagline)
}

function patchGenreFromEnrichment(genres) {
  if (!genres?.length || metaGenreText) return
  metaGenreText = genres.join(", ")
  renderMetaLine()
  if (detailPlaylistId) noteDetailGenres(detailPlaylistId, "series", seriesId, metaGenreText)
}

function patchYearFromEnrichment(year) {
  if (metaYearText || !year) return
  metaYearText = String(year)
  renderMetaLine()
}

function patchRatingFromEnrichment(voteAverage) {
  if (metaRatingText || !voteAverage) return
  const ratingText = fmtImdbRating(voteAverage)
  if (!ratingText) return
  metaRatingText = ratingText
  renderMetaLine()
}

function personFilterHref(name, tmdbPersonId) {
  return buildPersonFilterHref("/series", name, tmdbPersonId)
}

function renderCast(cast) {
  renderCastList({ castSection, castListEl, cast, buildPersonHref: personFilterHref })
}

function renderProviderPeopleChips(names) {
  renderProviderPeopleChipRow({
    row: document.getElementById("series-detail-provider-people"),
    listEl: document.getElementById("series-detail-provider-people-list"),
    names,
    buildPersonHref: personFilterHref,
  })
}

function renderSimilar(matches) {
  renderSimilarRail({
    section: similarSection,
    listEl: similarListEl,
    matches,
    kind: "series",
    playlistId: detailPlaylistId,
    detailHrefBase: "/series/detail",
    fallbackTitleKey: "list.seriesFallback",
  })
}

function patchEpisodeRow(row, tmdbEpisode) {
  const titleEl = row.querySelector('[data-role="ep-title"]')
  const fallbackTitle = t("series.episode.fallback", { n: row.dataset.epNum || "" })
  if (
    titleEl &&
    tmdbEpisode.name &&
    isGenericEpisodeTitle(titleEl.textContent, { seriesName: series?.name, fallbackTitle })
  ) {
    titleEl.textContent = tmdbEpisode.name
  }
  const overviewEl = row.querySelector('[data-role="ep-overview"]')
  if (overviewEl && !overviewEl.textContent && tmdbEpisode.overview) {
    overviewEl.textContent = tmdbEpisode.overview
  }
  const numEl = row.querySelector('[data-role="ep-num"]')
  if (numEl && tmdbEpisode.stillUrl) {
    const safeUrl = String(tmdbEpisode.stillUrl).replace(/\\/g, "\\\\").replace(/"/g, '\\"')
    numEl.style.backgroundImage = `url("${safeUrl}")`
    numEl.classList.add("bg-cover", "bg-center", "text-white")
  }
}

function patchSeasonEpisodes(episodes) {
  if (!episodeList || !episodes.length) return
  const byNumber = new Map(episodes.map((episode) => [episode.episodeNumber, episode]))
  for (const row of episodeList.querySelectorAll(".episode-row")) {
    const tmdbEpisode = byNumber.get(Number(row.dataset.epNum))
    if (tmdbEpisode) patchEpisodeRow(row, tmdbEpisode)
  }
}

// Re-run on every episode render (initial paint, season switch, up-next), since rows are rebuilt each time.
async function refreshSeasonEnrichment() {
  const requestId = ++seasonEnrichRequestId
  if (!detailPlaylistId) return
  if (!resolvedTmdbId && !resolvedTvdbId) return
  const seasonNumber = toIndex(currentSeason)
  if (seasonNumber == null) return

  if (isTmdbActive() && resolvedTmdbId) {
    const season = await fetchSeasonEnrichment(resolvedTmdbId, seasonNumber, {
      providerSeasons: providerSeasonsFromEpisodeMap(episodesByKey),
    })
    if (requestId !== seasonEnrichRequestId) return
    if (season?.episodes?.length) {
      patchSeasonEpisodes(season.episodes)
      return
    }
  }
  // TheTVDB models broadcast seasons that TMDb files as one flat run.
  const tvdbSeason = await fetchTvdbSeason(
    { tvdbId: resolvedTvdbId, tmdbId: resolvedTvdbId ? null : resolvedTmdbId },
    seasonNumber
  )
  if (requestId !== seasonEnrichRequestId || !tvdbSeason?.episodes.length) return
  patchSeasonEpisodes(tvdbSeason.episodes)
}

// A deep link boots from a stub series, so take the fields only the catalog row carries.
function adoptCatalogRow(catalog) {
  if (!series) return
  const row = catalog.find((entry) => Number(entry.id) === seriesId)
  if (!row) return
  if (!series.category) series.category = row.category || null
  if (!series.year) series.year = row.year || ""
}

// The in-memory catalog is empty on a deep link, so load it instead of giving up on the rail.
function loadSeriesCatalog() {
  if (!detailPlaylistId) return Promise.resolve([])
  const cached = getCached(detailPlaylistId, "series")?.data
  if (cached?.length) return Promise.resolve(cached)
  if (!seriesCatalogPromise) {
    seriesCatalogPromise = ensureSeries(creds, detailPlaylistId)
      .then((catalog) => {
        adoptCatalogRow(catalog)
        return catalog
      })
      .catch((err) => {
        log.warn("[xt:series-detail] series catalog load failed:", err)
        return []
      })
  }
  return seriesCatalogPromise
}

const getGroupingIndexFor = createGroupingIndexMemo()

function groupKeyForCatalog(catalog) {
  return sharedGroupKeyForCatalog(detailPlaylistId, catalog, getGroupingIndexFor)
}

function renderLanguagePills(catalog) {
  sharedRenderLanguagePills({
    langsEl,
    item: series,
    kind: "series",
    playlistId: detailPlaylistId,
    catalog,
    getGroupingIndexFor,
    detailHrefBase: "/series/detail",
  })
}

// Shared by the async patch-in and the cache-warm early merge in boot().
function applyEnrichmentPatch(enrichment) {
  if (enrichment.posterUrl) heroPosterUrl = enrichment.posterUrl
  if (enrichment.backdropUrl) {
    heroTmdbBackdropUrl = enrichment.backdropUrl
    if (!heroProviderBackdropUrl) setAmbient(enrichment.backdropUrl)
  }
  if (enrichment.overview && plotEl && (!enrichment.overviewIsFallback || !providerPlotApplied))
    plotEl.textContent = enrichment.overview
  if (enrichment.director) patchDirector(enrichment.director, enrichment.directorPersonId)
  if (enrichment.tagline) patchTagline(enrichment.tagline)
  patchGenreFromEnrichment(enrichment.genres)
  patchRatingFromEnrichment(enrichment.voteAverage)
  patchYearFromEnrichment(enrichment.year)
  if (!trailerUrl && enrichment.trailerYoutubeKey) {
    trailerUrl = `https://www.youtube.com/watch?v=${enrichment.trailerYoutubeKey}`
    trailerBtn?.removeAttribute("hidden")
  }
  if (enrichment.cast?.length) renderCast(enrichment.cast)
  repaintHeroIfArtworkChanged()
}

// Returns whether the similar rail was populated from TMDb recommendations.
async function enrichSeriesDetailFromTmdb(requestId) {
  // No isTmdbActive() gate: the TheTVDB proxy enriches without a user key.
  if (!series || !detailPlaylistId) {
    settleHero()
    return false
  }

  if (series.name === t("list.seriesFallback", { id: seriesId })) {
    settleHero()
    return false
  }

  const info = seriesInfoRaw?.info || {}
  const providerTmdbId = parseProviderTmdbId(info)

  const details = await resolveTitleEnrichmentDetailed({
    kind: "series",
    playlistId: detailPlaylistId,
    itemId: String(series.id),
    name: series.name,
    year: parseInt(String(series.year || info.releaseDate || info.releasedate || info.year), 10) || null,
    providerTmdbId,
  })
  if (requestId !== enrichRequestId) return false

  resolvedTmdbId = details?.tmdbId ?? null
  resolvedTvdbId = details?.tvdbId ?? null
  // The current season already rendered without an id to key on, so back-fill it now.
  refreshSeasonEnrichment()

  const enrichment = details?.enrichment ?? null
  if (!enrichment) {
    settleHero()
    return false
  }

  applyEnrichmentPatch(enrichment)
  settleHero()

  if (enrichment.recommendations?.length) {
    const catalog = await loadSeriesCatalog()
    if (requestId !== enrichRequestId) return false
    renderLanguagePills(catalog)
    const matches = matchRecommendationsToCatalog(enrichment.recommendations, catalog, {
      mediaType: "tv",
      limit: 12,
      sourcePrefix: parseNamePrefix(series.name).tag,
      preferredTags: effectivePreferredTags(getContentLanguage(), getActiveLocale()),
      groupKeyForEntry: groupKeyForCatalog(catalog),
      isCandidateAllowed: (candidate) =>
        categoryVisibleFor(detailPlaylistId, "series", categoryNameOf(candidate, t("stream.uncategorized"))),
    })
    if (matches.length) {
      renderSimilar(matches)
      return true
    }
  }
  return false
}

async function populateLocalSimilarRail(requestId) {
  if (!series || !detailPlaylistId) return
  const catalog = await loadSeriesCatalog()
  if (requestId !== enrichRequestId) return
  renderLanguagePills(catalog)
  const people = parseProviderPeople(seriesInfoRaw?.info)
  const matches = pickLocalSimilar(
    {
      id: series.id,
      category: series.category || null,
      castNames: people.castNames,
      directorName: people.directorName,
    },
    catalog,
    {
      limit: 12,
      infoLookup: (id) => {
        const cached = getCached(detailPlaylistId, `series_info_${id}`)?.data
        return cached ? parseProviderPeople(cached.info) : null
      },
      sourcePrefix: parseNamePrefix(series.name).tag,
      preferredTags: effectivePreferredTags(getContentLanguage(), getActiveLocale()),
      groupKeyForEntry: groupKeyForCatalog(catalog),
    }
  )
  if (matches.length) renderSimilar(matches)
}

async function populateSimilarRail(requestId) {
  // boot() already merged a cache-warm enrichment into the first paint; only the
  // local-similar fallback (when TMDb had no catalog-matching recommendations) is left.
  if (earlyEnrichmentHandled) {
    // The warm paint came from the TMDb cache alone, so it may still have gaps.
    let refilledSimilar = false
    if (earlyEnrichmentNeedsFill) {
      earlyEnrichmentNeedsFill = false
      refilledSimilar = await enrichSeriesDetailFromTmdb(requestId)
    }
    if (!earlyEnrichmentPopulatedSimilar && !refilledSimilar) {
      await populateLocalSimilarRail(requestId)
    }
    return
  }
  const populatedFromTmdb = await enrichSeriesDetailFromTmdb(requestId)
  if (requestId !== enrichRequestId) return
  if (!populatedFromTmdb) await populateLocalSimilarRail(requestId)
}

// ----------------------------
// Playback
// ----------------------------
let vjs = null
let focusKeeperCleanup: (() => void) | null = null
let seriesInsights = null

const inlineTrailer = createInlineTrailer({
  wrapEl: document.getElementById("series-detail-trailer-wrap"),
  frameEl: document.getElementById("series-detail-trailer-frame"),
  closeBtn: document.getElementById("series-detail-trailer-close"),
  externalBtn: document.getElementById("series-detail-trailer-external"),
  posterEl,
  playerWrap,
  onOpen: () => { vjs?.pause?.() },
  onStateChange: (open) => trailerBtn?.setAttribute("aria-pressed", open ? "true" : "false"),
})

function getSeriesInsights() {
  if (!seriesInsights) {
    seriesInsights = attachPlayerInsights({
      getHandle: () => vjs,
      getContainer: () => playerWrap,
      backendLabel: () => getPlayerBackend(),
      sessionKind: "series",
    })
  }
  return seriesInsights
}
let progressListenersBound = false
let currentEpisode = null
/** Resume-or-first-episode pick, kept fresh so "Play on TV" works before any local playback starts. */
let defaultPlayEpisode = null
let pipBtnBound = false
let scaleBtnBound = false
let statsBtnBound = false
let healthBtnBound = false
let playRequestId = 0
let audioSwitcher = null
let audioDiscoveryController = null
/** Tee-proxy session behind the mount that is currently playing, so a later episode can stop it. */
let activeMkvSession = null
/** Detach for the stall-recovery watchdog on the currently mounted src, if any. */
let stallWatchdogDetach = null
/** Detach for the auto-hiding quality chip overlaid on the player edge, if any. */
let qualityChipDetach = null
const RESUME_MIN_SECONDS = 30
const RESUME_MAX_FRACTION = 0.95

const vodPlaybackToasts = createVodPlaybackToasts(() => {
  externalBtnHandle?.refresh()
  playTvBtnHandle?.refresh()
})

function setupPipButton(player) {
  const pipBtn = document.getElementById("series-detail-pip")
  if (!pipBtn) return
  const supported =
    !!window.AndroidPip ||
    (document.pictureInPictureEnabled === true)
  if (!supported) return
  pipBtn.removeAttribute("hidden")
  if (pipBtnBound) return
  pipBtnBound = true
  pipBtn.addEventListener("click", () => togglePip(player))
}

// One display-mode override per series (not per episode) - same mounted
// player and container across episode changes.
const videoScaleController = createVideoScaleController(() => (vjs ? vjs.el() : null), () => vjs)

function resolveVideoScaleMode() {
  if (detailPlaylistId && series) {
    const override = getVideoScaleOverride(detailPlaylistId, "series", series.id)
    if (override) return override
  }
  return getVideoScale()
}

function applyVideoScale() {
  videoScaleController.apply(resolveVideoScaleMode())
}

document.addEventListener(VIDEO_SCALE_EVENT, () => {
  if (series) applyVideoScale()
})

document.addEventListener(CHANNEL_VIDEO_SCALE_CHANGED_EVENT, (e) => {
  const detail = e.detail
  if (!detail || detail.playlistId !== detailPlaylistId || detail.kind !== "series") return
  if (!series) return
  if (detail.itemId === null || detail.itemId === series.id) applyVideoScale()
})

function setupScaleButton() {
  const scaleBtn = document.getElementById("series-detail-scale")
  if (!scaleBtn) return
  scaleBtn.removeAttribute("hidden")
  if (scaleBtnBound) return
  scaleBtnBound = true
  scaleBtn.addEventListener("click", () => openDisplayModeDialog())
}

function setupStatsButton() {
  const statsBtn = document.getElementById("series-detail-stats")
  if (!statsBtn) return
  statsBtn.removeAttribute("hidden")
  if (statsBtnBound) return
  statsBtnBound = true
  statsBtn.addEventListener("click", () => {
    const visible = getSeriesInsights().toggleOverlay()
    statsBtn.setAttribute("aria-pressed", String(visible))
  })
}

function setupHealthButton() {
  const healthBtn = document.getElementById("series-detail-health")
  if (!healthBtn) return
  healthBtn.removeAttribute("hidden")
  if (healthBtnBound) return
  healthBtnBound = true
  healthBtn.addEventListener("click", () => getSeriesInsights().openHealthDialog())
}

async function openDisplayModeDialog() {
  if (!series) return
  const currentMode = resolveVideoScaleMode()
  const result = await openVideoScaleDialog({
    currentMode,
    applyAllLabelKey: "stream.scale.applyAllDefault",
    onPreview: (mode) => videoScaleController.apply(mode),
  })
  applyVideoScale()
  if (!result) return
  if (result.applyToAll) {
    if (detailPlaylistId) clearAllVideoScaleOverrides(detailPlaylistId, "series")
    setVideoScale(result.mode)
    toast({
      title: t("stream.scale.toastDefault", { mode: t(videoScaleModeLabelKey(result.mode)) }),
      duration: 2200,
    })
  } else if (detailPlaylistId) {
    setVideoScaleOverride(detailPlaylistId, "series", series.id, result.mode)
  }
}

function progressExtrasFor(ep) {
  return {
    seriesId: series?.id ?? null,
    season: ep.season ?? currentSeason ?? null,
    episodeNum: ep.episode_num ?? null,
    episodeTitle: ep.title || "",
    seriesName: series?.name || "",
    seriesLogo: series?.logo || null,
  }
}

/** "<Series> · S<n>E<n> · <Episode>", the shared cast title format for series playback. */
function episodeCastTitle(ep) {
  const seasonNum = ep.season || currentSeason
  const epNum = ep.episode_num
  const sxe = seasonNum && epNum ? `S${seasonNum}E${epNum}` : ""
  return [series?.name || "", sxe, ep.title || ""].filter(Boolean).join(" · ")
}

async function ensureEmbeddedPlayer(backend) {
  if (vjs) return vjs
  const videoEl = document.getElementById("series-player")
  if (!videoEl) return null
  const hasNativePipBridge = !!window.AndroidPip
  const mounted = await mountPlayer(videoEl, backend, {
    liveui: false,
    fluid: true,
    preload: "auto",
    autoplay: false,
    aspectRatio: "16:9",
    pictureInPictureToggle: !hasNativePipBridge,
    userAgent: getUserAgent() || null,
    onSubtitleSearch: () => { void openSubtitleSearch() },
    onOpenSubtitles: () => subtitleDelayController.open(),
  })
  if (mounted.kind !== "embedded") return null
  vjs = mounted.handle
  if (mounted.backend === "videojs" || (mounted.backend === "mpv-embedded" && typeof vjs.userActive === "function")) {
    focusKeeperCleanup = attachPlayerFocusKeeper(vjs)
  }
  bindAutoPip(vjs)
  vjs.el()?.addEventListener?.("xt:mpv-retry", () => { if (currentEpisode) playEpisode(currentEpisode) })
  return vjs
}

function markNowPlayingEpisode(epId) {
  currentPlayingEpisodeId = epId == null ? null : Number(epId)
  if (!episodeList) return
  for (const row of episodeList.querySelectorAll(".episode-row")) {
    const rowId = Number(row.dataset.epId)
    if (currentPlayingEpisodeId != null && rowId === currentPlayingEpisodeId) {
      row.dataset.nowPlaying = "true"
    } else {
      delete row.dataset.nowPlaying
    }
  }
}

function findEpisodeById(episodeId) {
  if (!episodesByKey) return null
  for (const episodesInSeason of Object.values(episodesByKey)) {
    const match = (episodesInSeason || []).find((ep) => Number(ep.id) === Number(episodeId))
    if (match) return match
  }
  return null
}

/** Mirrors the poster-badge "resume next episode" pick, falling back to the first episode overall. */
function pickDefaultPlayEpisode() {
  if (!episodesByKey) return null
  if (detailPlaylistId && series) {
    const summary = getSeriesProgressSummary(detailPlaylistId, series.id)
    const resumeEpisode = summary?.lastEpisodeId != null ? findEpisodeById(summary.lastEpisodeId) : null
    if (resumeEpisode) {
      if (!summary.lastWatched?.completed) return resumeEpisode
      return findNextEpisode(resumeEpisode)?.episode || resumeEpisode
    }
  }
  const seasonKeys = Object.keys(episodesByKey).sort((a, b) => Number(a) - Number(b))
  for (const seasonKey of seasonKeys) {
    const episodesInSeason = episodesByKey[seasonKey] || []
    if (episodesInSeason.length) return episodesInSeason[0]
  }
  return null
}

// The remuxed TS pipe has no intrinsic duration; get_series_info's episode.info.duration_secs is
// the source of truth, with episode.info.duration ("HH:MM:SS") as fallback.
function episodeDurationSeconds(episode) {
  const info = episode?.info || {}
  const durationSecs = Number(info.duration_secs || 0)
  if (durationSecs > 0) return durationSecs
  return parseHmsToSeconds(info.duration)
}

// Must run before a new episode's pipeline touches the player: the old switcher's listeners
// still sit on the shared media element and can re-register its own remux (one session at a time) or remount over the new one.
function retirePreviousPlayback() {
  seriesRecentDwell.settle()
  audioSwitcher?.dispose()
  audioSwitcher = null
  audioDiscoveryController?.abort()
  audioDiscoveryController = null
  activeMkvSession?.stop()
  activeMkvSession = null
  stallWatchdogDetach?.()
  stallWatchdogDetach = null
  qualityChipDetach?.()
  qualityChipDetach = null
}

async function playEpisode(episode, options = {}) {
  if (!series || !episode) return
  const mirrorHopsUsed = options.mirrorHopsUsed || 0
  if (isTauri && isCastRoutingActive() && !options.forceLocal) {
    const title = episodeCastTitle(episode)
    await routePlayToCast({
      contentTitle: title || null,
      contentHref: detailHrefFor("series", series.id, { playlistId: detailPlaylistId }),
      stopLocal: () => {
        try { vjs?.pause?.() } catch {}
        try { vjs?.reset?.() } catch {}
        retirePreviousPlayback()
      },
      restoreLocal: () => { void playEpisode(episode, { forceLocal: true }) },
      seriesContext: detailPlaylistId
        ? {
            playlistId: detailPlaylistId,
            seriesId: String(series.id),
            season: Number(episode.season || currentSeason) || 0,
            episodeNum: Number(episode.episode_num) || 0,
          }
        : undefined,
      buildDescriptor: async () => {
        const src = buildEpisodeStreamUrl(episode)
        if (!src || !isCastableSrc(src)) return null
        const saved = detailPlaylistId ? getProgress(detailPlaylistId, "episode", episode.id) : null
        const resumeSeconds =
          saved && !saved.completed && saved.position > RESUME_MIN_SECONDS ? saved.position : 0
        const durationSeconds = episodeDurationSeconds(episode)
        const descriptor = buildVodCastDescriptor({
          src,
          title,
          logo: series?.logo || undefined,
          resumeSeconds,
          durationSeconds: durationSeconds > 0 ? durationSeconds : undefined,
        })
        descriptor.dns = (await getPlaylistDnsOverride(detailPlaylistId))?.raw ?? null
        return descriptor
      },
    })
    return
  }
  inlineTrailer.close()
  const requestId = ++playRequestId
  const episodeSrcBuilder = episode?._directUrl
    ? null
    : (candidate) => buildEpisodeStreamUrl(episode, candidate)

  const tryMirrorHop = createMirrorHopper({
    buildUrl: episodeSrcBuilder,
    entryId: detailPlaylistId,
    isCurrent: () => requestId === playRequestId,
    logTag: "[xt:series-detail]",
    hopsUsed: mirrorHopsUsed,
    onHop: (url, hopsUsed) => {
      retirePreviousPlayback()
      playEpisode(episode, { isAutomaticRetry: true, mirrorHopsUsed: hopsUsed, overrideSrc: url })
    },
  })

  const originalSrc = buildEpisodeStreamUrl(episode)
  const recoverySpec = episodeRecoverySpec(episode, originalSrc)
  const localDownload = recoverySpec ? findDownloadForCatalog(recoverySpec) : null
  if (localDownload?.status === "done" && localDownload.recovery) {
    const { playDownloadedItem, localPlaybackAvailable } = await import("@/scripts/tv/playback-local")
    if (requestId !== playRequestId) return
    if (localPlaybackAvailable() && await playDownloadedItem(localDownload, () => requestId !== playRequestId)) return
    if (requestId !== playRequestId) return
  }
  // Already probed by the mirror hop - re-resolving could re-pin to the primary.
  const src = options.overrideSrc
    ? options.overrideSrc
    : episode?._directUrl
      ? originalSrc
      : await resolveStreamUrl((c) => buildEpisodeStreamUrl(episode, c), { entryId: detailPlaylistId })
  if (!src) return
  if (requestId !== playRequestId) return
  // Ahead of every await that can register a proxy/remux session for this run.
  retirePreviousPlayback()
  dismissUpNext()

  if (detailPlaylistId) {
    seriesRecentDwell.schedule({ playlistId: detailPlaylistId, id: series.id, name: series.name, logo: series.logo || null })
  }

  // Marked before the Android handoff so it survives a return from the native player.
  markNowPlayingEpisode(episode.id)
  if (requestId !== playRequestId) return

  if (nowPlayingEl) {
    nowPlayingEl.textContent =
      `S${episode.season || currentSeason}E${episode.episode_num || "?"} · ${episode.title || ""}`
  }

  currentEpisode = episode
  syncSubsSearchButton()
  externalBtnHandle?.refresh()
  playTvBtnHandle?.refresh()

  const saved = detailPlaylistId
    ? getProgress(detailPlaylistId, "episode", episode.id)
    : null
  const resumePos =
    saved && !saved.completed && saved.position > RESUME_MIN_SECONDS
      ? (() => {
          const dur = saved.duration || 0
          if (dur === 0) return saved.position
          return saved.position / dur < RESUME_MAX_FRACTION ? saved.position : 0
        })()
      : 0

  if (detailPlaylistId) {
    const nativeDns = (await getPlaylistDnsOverride(detailPlaylistId))?.raw ?? null
    if (requestId !== playRequestId) return
    const subtitleContext = buildSubtitleContext(episode)
    const launched = await tryAndroidNativeVodPlayback({
      playlistId: detailPlaylistId,
      kind: "episode",
      id: episode.id,
      contentKey: `ep:${episode.id}`,
      remoteUrl: src,
      title: `${series?.name || ""} - S${episode.season || currentSeason}E${episode.episode_num || "?"}`,
      posterUrl: series?.logo || "",
      startMs: Math.max(0, resumePos) * 1000,
      ua: getUserAgent() || undefined,
      dns: nativeDns,
      subtitleLookup: { context: subtitleContext, pickKey: currentSubtitlePickKey(episode) },
      progressExtras: progressExtrasFor(episode),
      isStale: () => requestId !== playRequestId,
      onCompleted: () => {
        // Trigger the same Up Next overlay the WebView player path uses.
        document.dispatchEvent(new CustomEvent("xt:series-episode-ended", {
          detail: { episodeId: episode.id },
        }))
      },
    })
    if (launched) return
  } else if (await tryAndroidIntentPlayback(src)) {
    return
  }
  if (requestId !== playRequestId) return

  const localSrc = await getLocalPlayableSrc(src)
  const playSrc = localSrc || src
  // The asset.localhost/asset:// mount URL doesn't reliably parse as http(s), so the container
  // decision for a local download uses the download's on-disk path instead.
  const localDownloadPath = localSrc ? await getLocalDownloadPath(src) : null
  if (requestId !== playRequestId) return

  let backend = getPlayerBackend()
  log.debug("[xt:series-detail] playback source", `id=${episode.id} source=${localSrc ? "local" : "remote"} backend=${backend}`)

  if (backend === "mpv" || backend === "vlc" || backend === "iina") {
    try {
      const externalSrc = (await getLocalDownloadPath(src)) || playSrc
      await launchExternalPlayback(backend, externalSrc, resumePos, episode)
      pushEpisodePresence(episode)
      externalPresenceActive = true
      return
    } catch (err) {
      surfaceLaunchErrorFallback(err, backend, "[xt:series-detail]")
      backend = DEFAULT_PLAYER_BACKEND
    }
  }

  await mountVodPlayback({
    logTag: "[xt:series-detail]",
    prematureEndedLogTag: "[xt:series-detail]",
    contentId: episode.id,
    remuxContentKind: "episode",
    playlistId: detailPlaylistId,
    playSrc,
    mimeFallbackSrc: src,
    localDownloadPath,
    savedProgress: saved,
    resumePos,
    nameHintSource: episode.title || series?.name,
    title: `${series?.name || ""} - S${episode.season || currentSeason}E${episode.episode_num || "?"}${episode.title ? ` - ${episode.title}` : ""}`,
    posterEl,
    playerWrap,
    videoElementId: "series-player",
    backend,
    isAutomaticRetry: !!options.isAutomaticRetry,
    ensureEmbeddedPlayer,
    setupPlayerUi: (player) => {
      setupPipButton(player)
      setupScaleButton()
      setupStatsButton()
      setupHealthButton()
      subtitleDelayController.setup()
      setupSubtitleSearch(player, episode)
      // mpv-only signals the generic remux-failure classifier below doesn't recognize.
      player.one?.("error", async () => {
        const errorDetail = player.codecInfo?.()?.errorDetail
        if (typeof errorDetail !== "string") return
        const httpStatus = parseHttpStatusPrefix(errorDetail)
        if (isProviderRejection({ errorDetail, httpStatus })) {
          const hopped = await tryMirrorHop({ errorDetail, httpStatus })
          if (requestId !== playRequestId) return
          if (hopped) return
        }
        if (errorDetail.startsWith("OFFLINE_PLACEHOLDER")) vodPlaybackToasts.showOfflinePlaceholderToast()
        else if (httpStatus != null) vodPlaybackToasts.showHttpErrorToast(httpStatus)
        else if (errorDetail.startsWith("NETWORK:")) vodPlaybackToasts.showNetworkErrorToast()
      })
    },
    applyVideoScale,
    toasts: vodPlaybackToasts,
    recordGiveUp: (kind) => getSeriesInsights().record("giveup", kind),
    endGiveUpSession: () => getSeriesInsights().endSession("giveup"),
    clearAudioSwitcherIfOwn: (own) => { if (audioSwitcher === own) audioSwitcher = null },
    clearActiveMkvSessionIfMatches: (mkvSession) => { if (activeMkvSession === mkvSession) activeMkvSession = null },
    isStale: () => requestId !== playRequestId,
    retirePreviousPlaybackAndRetryRemux: () => {
      retirePreviousPlayback()
      playEpisode(currentEpisode, { isAutomaticRetry: true })
    },
    tryMirrorHop,
    beginInsightsSession: (isAutomaticRetry) => {
      if (isAutomaticRetry) getSeriesInsights().record("fallback", "auto:mkv-remux-fallback")
      else getSeriesInsights().startSession({ label: [series?.name, episode.title].filter(Boolean).join(" - ") })
    },
    getKnownDurationSecondsForSwitcher: () => episodeDurationSeconds(episode),
    getKnownDurationSecondsForEnded: () => episodeDurationSeconds(currentEpisode) || null,
    getAudioSwitcher: () => audioSwitcher,
    setAudioSwitcher: (switcher) => { audioSwitcher = switcher },
    setActiveMkvSession: (session) => { activeMkvSession = session },
    setAudioDiscoveryController: (controller) => { audioDiscoveryController = controller },
    replaceStallWatchdog: (detach) => {
      stallWatchdogDetach?.()
      stallWatchdogDetach = detach
    },
    setQualityChipDetach: (detach) => { qualityChipDetach = detach },
    bindProgressListenersOnce: (registerListeners) => {
      if (progressListenersBound) return
      progressListenersBound = true
      registerListeners()
    },
    hasActiveContent: () => !!detailPlaylistId && !!currentEpisode,
    writeProgress: (pos, dur) => {
      setProgress(detailPlaylistId, "episode", currentEpisode.id, pos, dur, progressExtrasFor(currentEpisode))
    },
    recordPlaybackEndedSession: () => getSeriesInsights().endSession("ended"),
    markContentCompleted: (dur) => {
      markCompleted(detailPlaylistId, "episode", currentEpisode.id, {
        duration: dur,
        ...progressExtrasFor(currentEpisode),
      })
      const nextEp = findNextEpisode(currentEpisode)
      if (nextEp) showUpNextOverlay(nextEp)
    },
    onMounted: () => {
      pushEpisodePresence(episode)
      externalPresenceActive = false
    },
  })
}

function pushEpisodePresence(episode) {
  if (!detailPlaylistId || !series || !episode) return
  setRichPresence({
    playlistId: detailPlaylistId,
    details: series.name || "Watching a series",
    state: `S${episode.season || currentSeason || "?"}E${episode.episode_num || "?"} · ${episode.title || ""}`.trim(),
    largeImage: series.logo || "logo",
    largeText: series.name || "Extreme InfiniTV",
    smallImage: "series",
    smallText: "Series",
    startTimestamp: Date.now(),
  })
}

async function launchExternalPlayback(backend, src, resumeSeconds, episode) {
  const launcher = getExternalLauncher(backend)
  toast({
    title: t("settings.playback.launching", { player: backend.toUpperCase() })
      || `Launching ${backend.toUpperCase()}…`,
    duration: 2000,
  })
  const trackPrefs = detailPlaylistId ? getTrackPrefs(detailPlaylistId, "episode", episode.id) : null
  const subtitleFiles = await resolveExternalSubtitleFiles(currentSubtitlePickKey(episode))
  const result = await launcher.launch(src, {
    resumeSeconds,
    title: `${series?.name || ""} - S${episode.season || currentSeason}E${episode.episode_num || "?"}`,
    tracks: seedSubtitleTrackPrefs(
      trackPrefs
        ? { audioLang: trackPrefs.audioLang, subLang: trackPrefs.subLang, subOff: trackPrefs.subOff }
        : null
    ),
    subtitleFiles: subtitleFiles.length ? subtitleFiles : undefined,
  })
  if (result.sessionId && detailPlaylistId && backend === "mpv") {
    beginExternalSession({
      sessionId: result.sessionId,
      kind: "mpv",
      srcKey: externalSrcKey(result.src),
      playlistId: detailPlaylistId,
      contentKind: "episode",
      contentId: String(episode.id),
      extras: progressExtrasFor(episode),
      startedAt: Date.now(),
    })
  }
}

// ----------------------------
// Subtitle delay
// ----------------------------
const subtitleDelayController = createSubtitleDelayController({
  dialogId: "series-subtitle-delay-dialog",
  button: document.getElementById("series-subtitle-delay-btn"),
  nudge: (deltaSeconds) => vjs?.subtitleDelay?.(deltaSeconds),
  getMediaElement: () => vjs?.getMediaElement?.() ?? null,
  onSearch: () => { void openSubtitleSearch() },
  canSearch: () => !!(currentEpisode && opensubtitlesAvailable()),
})

document.addEventListener("keydown", (event) => subtitleDelayController.handleKeydown(event))

// ----------------------------
// Subtitle search
// ----------------------------
const subsSearchBtn = document.getElementById("subs-search-btn")
let subtitleSearchController = null
let subtitleSearchEpisode = null

function buildSubtitleContext(episode) {
  if (!series || !episode) return null
  const cleaned = cleanSubtitleTitle(series.name)
  const seasonNumber = Number(episode.season || currentSeason) || null
  const episodeNumber = Number(episode.episode_num) || null
  const parentTmdbId = resolvedTmdbId || Number(series.tmdb) || null
  return {
    kind: "episode",
    title: cleaned.title,
    season: seasonNumber,
    episode: episodeNumber,
    parentTmdbId,
  }
}

function currentSubtitlePickKey(episode) {
  return detailPlaylistId && episode ? subtitlePickKey(detailPlaylistId, "episode", episode.id) : undefined
}

function disposeSubtitleSearch() {
  subtitleSearchController?.dispose()
  subtitleSearchController = null
  subtitleSearchEpisode = null
}

function setupSubtitleSearch(player, episode) {
  disposeSubtitleSearch()
  player.removeSubtitleTracks?.()
  const context = buildSubtitleContext(episode)
  if (!context || !opensubtitlesAvailable()) return
  subtitleSearchEpisode = episode
  subtitleSearchController = attachSubtitleSearch(player, context, {
    pickKey: currentSubtitlePickKey(episode),
    autoSearch: getSubtitleAutoSearch(),
  })
}

function syncSubsSearchButton() {
  if (subsSearchBtn) subsSearchBtn.hidden = !(currentEpisode && opensubtitlesAvailable())
}

async function openSubtitleSearch() {
  if (subtitleSearchController && subtitleSearchEpisode === currentEpisode) {
    await subtitleSearchController.openDialog()
    return
  }
  const context = buildSubtitleContext(currentEpisode)
  if (!context) return
  const { openSubtitleSearchDialog } = await import("@/scripts/lib/subtitle-search-dialog.ts")
  await openSubtitleSearchDialog({ context, pickKey: currentSubtitlePickKey(currentEpisode), onPick: async () => {} })
}

subsSearchBtn?.addEventListener("click", () => { void openSubtitleSearch() })

const externalBtnHandle = setupExternalPlayerButton(
  /** @type {HTMLButtonElement|null} */ (document.getElementById("series-detail-open-external")),
  {
    getSrc() {
      if (!currentEpisode) return null
      return buildEpisodeStreamUrl(currentEpisode) || null
    },
    getResumeSeconds() {
      if (!detailPlaylistId || !currentEpisode) return 0
      const saved = getProgress(detailPlaylistId, "episode", currentEpisode.id)
      if (!saved || saved.completed) return 0
      return saved.position > RESUME_MIN_SECONDS ? saved.position : 0
    },
    getTitle() {
      if (!currentEpisode) return series?.name || null
      const seasonNum = currentEpisode.season || currentSeason
      const epNum = currentEpisode.episode_num
      const episodeTitle = currentEpisode.title || ""
      const seriesName = series?.name || ""
      const sxe = seasonNum && epNum ? `S${seasonNum}E${epNum}` : ""
      return [seriesName, sxe, episodeTitle].filter(Boolean).join(" · ") || null
    },
    getSubtitlePickKey: () => currentSubtitlePickKey(currentEpisode) ?? null,
    getTrackPrefs() {
      if (!detailPlaylistId || !currentEpisode) return null
      const prefs = getTrackPrefs(detailPlaylistId, "episode", currentEpisode.id)
      return prefs ? { audioLang: prefs.audioLang, subLang: prefs.subLang, subOff: prefs.subOff } : null
    },
    getProgressTarget() {
      if (!detailPlaylistId || !currentEpisode) return null
      return {
        playlistId: detailPlaylistId,
        kind: "episode",
        id: String(currentEpisode.id),
        extras: progressExtrasFor(currentEpisode),
      }
    },
    beforeLaunch() {
      try { vjs?.pause?.() } catch {}
    },
    releaseLocal() {
      // Same release the cast handoff does: a paused mount can still hold the provider connection.
      try { vjs?.pause?.() } catch {}
      try { vjs?.reset?.() } catch {}
      retirePreviousPlayback()
    },
    restoreLocal() {
      if (currentEpisode) playEpisode(currentEpisode)
    },
    afterLaunch() {
      pushEpisodePresence(currentEpisode)
      externalPresenceActive = true
    },
  }
)

const playTvBtnHandle = setupPlayOnTvButton(
  document.getElementById("series-detail-play-tv"),
  {
    getPlaylistId: () => detailPlaylistId,
    getSrcBuilder() {
      const episode = currentEpisode || defaultPlayEpisode
      return episode ? (c) => buildEpisodeStreamUrl(episode, c) : null
    },
    getSrc() {
      const episode = currentEpisode || defaultPlayEpisode
      return episode ? buildEpisodeStreamUrl(episode) || null : null
    },
    getTitle() {
      const episode = currentEpisode || defaultPlayEpisode
      return episode ? episodeCastTitle(episode) || null : series?.name || null
    },
    getLogo() {
      return series?.logo || null
    },
    getResumeSeconds() {
      const episode = currentEpisode || defaultPlayEpisode
      if (!detailPlaylistId || !episode) return 0
      const saved = getProgress(detailPlaylistId, "episode", episode.id)
      if (!saved || saved.completed) return 0
      return saved.position > RESUME_MIN_SECONDS ? saved.position : 0
    },
    getDurationSeconds() {
      const episode = currentEpisode || defaultPlayEpisode
      if (!episode) return undefined
      const seconds = episodeDurationSeconds(episode)
      return seconds > 0 ? seconds : undefined
    },
    getCastContext() {
      const episode = currentEpisode || defaultPlayEpisode
      if (!detailPlaylistId || !series || !episode) return null
      return {
        seriesContext: {
          playlistId: detailPlaylistId,
          seriesId: String(series.id),
          season: Number(episode.season || currentSeason) || 0,
          episodeNum: Number(episode.episode_num) || 0,
        },
      }
    },
    beforeCast() {
      try { vjs?.pause?.() } catch {}
    },
  }
)

subscribeExternalPlayerExit(() => {
  if (!externalPresenceActive) return
  externalPresenceActive = false
})

window.addEventListener("pagehide", () => {
  closeEpisodeMenu()
  try {
    if (detailPlaylistId && currentEpisode && vjs) {
      const pos = vjs.currentTime?.() || 0
      const dur = vjs.duration?.() || 0
      if (pos > 1) {
        setProgress(
          detailPlaylistId,
          "episode",
          currentEpisode.id,
          pos,
          dur,
          progressExtrasFor(currentEpisode)
        )
      }
    }
    vjs?.pause?.()
    vjs?.dispose?.()
    retirePreviousPlayback()
    disposeSubtitleSearch()
    subtitleDelayController.teardown()
  } catch {}
  clearAmbient(ambientEl)
  externalPresenceActive = false
  clearRichPresence().catch(() => {})
})

// ----------------------------
// Up-next overlay (10s countdown after an episode ends)
// ----------------------------
const UPNEXT_SECONDS = 10
let upNextEl = null
let upNextTimer = null
let upNextKeyHandler = null
let upNextActive = false

function findNextEpisode(currentEp) {
  if (!episodesByKey || !currentEp) return null
  const seasonKeys = Object.keys(episodesByKey).sort(
    (a, b) => Number(a) - Number(b)
  )
  const currentSeasonKey = String(currentEp.season ?? currentSeason ?? "")
  const inSeason = episodesByKey[currentSeasonKey] || []
  const idx = inSeason.findIndex((ep) => Number(ep.id) === Number(currentEp.id))
  if (idx >= 0 && idx + 1 < inSeason.length) {
    return { season: currentSeasonKey, episode: inSeason[idx + 1] }
  }
  const seasonIdx = seasonKeys.indexOf(currentSeasonKey)
  for (let cursor = seasonIdx + 1; cursor < seasonKeys.length; cursor++) {
    const eps = episodesByKey[seasonKeys[cursor]] || []
    if (eps.length) return { season: seasonKeys[cursor], episode: eps[0] }
  }
  return null
}

function dismissUpNext() {
  if (upNextTimer) {
    clearInterval(upNextTimer)
    upNextTimer = null
  }
  if (upNextKeyHandler) {
    document.removeEventListener("keydown", upNextKeyHandler, true)
    upNextKeyHandler = null
  }
  if (upNextEl) {
    upNextEl.remove()
    upNextEl = null
  }
  upNextActive = false
}

function getUpNextHost() {
  // Prefer the Video.js root element so the card travels with the player
  // into fullscreen. Fall back to the outer wrap if Video.js hasn't mounted
  // yet (e.g. user hit the Restart-from-beginning path).
  const vjsRoot = vjs?.el?.()
  return vjsRoot || playerWrap || null
}

function showUpNextOverlay(next) {
  const host = getUpNextHost()
  if (!host || upNextActive) return
  dismissUpNext()
  upNextActive = true

  const seasonLabel = next.season || next.episode.season || ""
  const epNum = next.episode.episode_num || "?"
  const epTitle = next.episode.title || t("series.episode.fallback", { n: epNum })

  upNextEl = document.createElement("div")
  upNextEl.className =
    "up-next-card absolute right-3 bottom-3 z-30 max-w-sm w-[min(22rem,calc(100%-1.5rem))] " +
    "rounded-2xl border border-line bg-surface/95 backdrop-blur-md shadow-2xl " +
    "p-4 flex flex-col gap-3 ring-1 ring-accent/30"
  upNextEl.setAttribute("role", "dialog")
  upNextEl.setAttribute("aria-live", "polite")
  upNextEl.setAttribute("aria-label", t("detail.upNext"))

  const eyebrow = document.createElement("div")
  eyebrow.className =
    "text-eyebrow font-semibold uppercase text-accent tracking-widest"
  eyebrow.textContent = t("detail.upNext")
  upNextEl.appendChild(eyebrow)

  const titleRow = document.createElement("div")
  titleRow.className = "flex flex-col gap-0.5 min-w-0"
  const seasonEl = document.createElement("div")
  seasonEl.className = "text-2xs text-fg-3 tabular-nums"
  seasonEl.textContent = seasonLabel
    ? `S${seasonLabel} · E${epNum}`
    : t("series.episode.fallback", { n: epNum })
  const epTitleEl = document.createElement("div")
  epTitleEl.className = "text-sm font-semibold text-fg truncate"
  epTitleEl.textContent = epTitle
  titleRow.append(seasonEl, epTitleEl)
  upNextEl.appendChild(titleRow)

  const progressTrack = document.createElement("div")
  progressTrack.className = "h-1 rounded-full bg-line/50 overflow-hidden"
  const progressFill = document.createElement("div")
  progressFill.className = "h-full bg-accent transition-[width] duration-200"
  progressFill.style.width = "0%"
  progressTrack.appendChild(progressFill)
  upNextEl.appendChild(progressTrack)

  const actions = document.createElement("div")
  actions.className = "flex items-center justify-between gap-2"
  const countdownEl = document.createElement("span")
  countdownEl.className = "text-xs text-fg-3 tabular-nums"
  const skipBtn = document.createElement("button")
  skipBtn.type = "button"
  skipBtn.className =
    "rounded-lg border border-line px-3 min-h-9 text-xs text-fg-2 " +
    "hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:text-fg " +
    "focus-visible:border-accent outline-none transition-colors"
  skipBtn.textContent = t("common.cancel")
  skipBtn.addEventListener("click", () => dismissUpNext())
  const playNowBtn = document.createElement("button")
  playNowBtn.type = "button"
  playNowBtn.className =
    "rounded-lg bg-accent text-bg px-3 min-h-9 text-xs font-semibold " +
    "hover:brightness-110 focus-visible:brightness-110 outline-none transition-[filter,transform] " +
    "active:scale-[0.97]"
  playNowBtn.textContent = t("detail.action.playNow")
  playNowBtn.addEventListener("click", () => {
    dismissUpNext()
    currentSeason = next.season
    renderSeasonTabs(Object.keys(episodesByKey || {}).sort((a, b) => Number(a) - Number(b)))
    renderEpisodes()
    playEpisode(next.episode)
  })
  actions.append(countdownEl, skipBtn, playNowBtn)
  upNextEl.appendChild(actions)

  if (host === playerWrap) host.classList.add("relative")
  host.appendChild(upNextEl)

  let remaining = UPNEXT_SECONDS
  const tick = () => {
    countdownEl.textContent = t("series.upNext.playingIn", { seconds: remaining })
    progressFill.style.width = `${((UPNEXT_SECONDS - remaining) / UPNEXT_SECONDS) * 100}%`
  }
  tick()
  upNextTimer = setInterval(() => {
    remaining--
    tick()
    if (remaining <= 0) {
      dismissUpNext()
      currentSeason = next.season
      renderSeasonTabs(
        Object.keys(episodesByKey || {}).sort((a, b) => Number(a) - Number(b))
      )
      renderEpisodes()
      playEpisode(next.episode)
    }
  }, 1000)

  upNextKeyHandler = (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return
    if (event.key === "Enter") {
      event.preventDefault()
      playNowBtn.click()
      return
    }
    // Any other key cancels - matches Plex/Netflix UX.
    dismissUpNext()
  }
  document.addEventListener("keydown", upNextKeyHandler, true)
}

// ----------------------------
// Favorites
// ----------------------------
favBtn?.addEventListener("click", () => {
  if (!series || !detailPlaylistId) return
  const isStubName = series.name === t("list.seriesFallback", { id: series.id })
  toggleFavorite(detailPlaylistId, "series", series.id, {
    name: isStubName ? "" : series.name || series.title || "",
    logo: series.logo || series.cover || null,
  })
})

document.addEventListener("xt:favorites-changed", (e) => {
  const detail = e.detail
  if (!detail || detail.playlistId !== detailPlaylistId) return
  if (detail.kind !== "series") return
  if (series?.id === detail.id) syncFavButton()
})

// ----------------------------
// Watchlist
// ----------------------------
watchBtn?.addEventListener("click", () => {
  if (!series || !detailPlaylistId) return
  const isStubName = series.name === t("list.seriesFallback", { id: series.id })
  toggleWatchlist(detailPlaylistId, "series", series.id, {
    name: isStubName ? "" : series.name || series.title || "",
    logo: series.logo || series.cover || null,
  })
})

document.addEventListener("xt:watchlist-changed", (e) => {
  const detail = e.detail
  if (!detail || detail.playlistId !== detailPlaylistId) return
  if (detail.kind !== "series") return
  if (series?.id === detail.id) syncWatchButton()
})

// ----------------------------
// Trailer
// ----------------------------
trailerBtn?.addEventListener("click", () => {
  if (!trailerUrl) return
  if (inlineTrailer.isOpen()) inlineTrailer.close()
  else inlineTrailer.open(trailerUrl, titleEl?.textContent?.trim() || undefined)
})

document.addEventListener("xt:progress-changed", (e) => {
  const detail = e.detail
  if (!detail || detail.playlistId !== detailPlaylistId) return
  if (detail.kind !== "episode") return
  if (!episodeList) return
  const row = episodeList.querySelector(
    `.episode-row[data-ep-id="${CSS.escape(String(detail.id))}"]`
  )
  if (!row) return
  if (detail.completed) row.dataset.watched = "true"
  else delete row.dataset.watched
})

// ----------------------------
// Boot
// ----------------------------
function showDetailSkeleton() {
  setDetailSkeletonVisible({ titleEl, metaEl, plotEl })
}

// Reveals real title/meta/plot and hides the skeleton. Guarantees a non-empty
// title even if the provider gave no name at all, so the numeric-id stub never shows.
// The hero settles here too, but only when TMDb is inactive - active TMDb keeps the
// hero skeleton until the enrichment attempt settles, elsewhere.
function hideDetailSkeleton() {
  document.querySelectorAll("[data-detail-skeleton]").forEach((el) => el.setAttribute("hidden", ""))
  if (titleEl) {
    if (!titleEl.textContent) titleEl.textContent = t("series.error.cantLoad")
    titleEl.removeAttribute("hidden")
  }
  metaEl?.removeAttribute("hidden")
  plotEl?.removeAttribute("hidden")
  if (!isTmdbActive()) settleHero()
}

function showError(msg) {
  if (titleEl) titleEl.textContent = t("series.error.cantLoad")
  if (plotEl) plotEl.textContent = msg
  hideDetailSkeleton()
  settleHero()
}

async function boot() {
  await initI18n()
  if (!seriesId) {
    showError(t("detail.error.noSeriesId"))
    return
  }

  // A playlist switch re-boots: dispose any player from the previous playlist
  // and clear episode/season/up-next state so nothing leaks across.
  playRequestId++
  const enrichRequestIdForThisBoot = ++enrichRequestId
  seasonEnrichRequestId++
  try {
    vjs?.pause?.()
    if (focusKeeperCleanup) {
      focusKeeperCleanup()
      focusKeeperCleanup = null
    }
    await vjs?.dispose?.()
  } catch {}
  vjs = null
  retirePreviousPlayback()
  progressListenersBound = false
  currentEpisode = null
  currentPlayingEpisodeId = null
  currentSeason = ""
  dismissUpNext()
  closeEpisodeMenu()

  series = null
  episodesByKey = null
  seriesCatalogPromise = null
  heroPosterUrl = null
  heroTmdbBackdropUrl = null
  heroProviderBackdropUrl = null
  heroSettled = false
  earlyEnrichmentHandled = false
  earlyEnrichmentPopulatedSimilar = false
  showDetailSkeleton()
  if (metaEl) metaEl.textContent = ""
  if (plotEl) plotEl.textContent = ""
  providerPlotApplied = false
  if (titleEl) titleEl.textContent = ""
  if (langsEl) {
    langsEl.setAttribute("hidden", "")
    langsEl.replaceChildren()
  }
  resetTmdbEnrichmentUI()
  if (seasonTabs) seasonTabs.replaceChildren()
  if (episodeList) episodeList.replaceChildren()

  const requestedEntry = requestedPlaylistId ? await getEntryById(requestedPlaylistId) : null
  if (requestedPlaylistId && !requestedEntry) {
    log.warn("[xt:series-detail] requested playlist not found:", requestedPlaylistId)
  }
  const entry = requestedEntry ?? (await getActiveEntry())
  if (!entry) {
    showError(t("detail.error.noPlaylist"))
    return
  }
  detailPlaylistId = entry._id
  await ensurePrefsLoaded()
  creds = entryToCreds(entry)

  const list = getCached(detailPlaylistId, "series")
  const catalogSeries = list?.data?.find((entry) => Number(entry.id) === seriesId) || null

  const seriesDownloads = listDownloads().filter(
    (d) =>
      d.source?.kind === "episode" &&
      Number(d.source?.seriesId) === seriesId &&
      (!d.source?.playlistId || d.source.playlistId === detailPlaylistId)
  )

  const stubName = t("list.seriesFallback", { id: seriesId })
  const sample = seriesDownloads[0]
  series = catalogSeries || {
    id: seriesId,
    name: sample?.source?.seriesName || stubName,
    logo: sample?.source?.logo || null,
  }

  // The stub id-based name never reaches the DOM - the title stays hidden behind
  // the skeleton until a real name arrives (catalog/download now, or provider below).
  if (titleEl && series.name !== stubName) titleEl.textContent = displayTitle(series.name)
  // Hero stays in its skeleton state - settleHero() below decides when to paint it once.
  heroPosterUrl = series.logo || null
  applyHeroTint(heroPosterUrl)
  setAmbient(series.logo || null)
  syncFavButton()
  syncWatchButton()
  renderLanguagePills(list?.data || [])

  // Both probes are network-free (hydrate + memory read) and run under one bound,
  // so a cold IDB read can never delay first paint past the shared timeout.
  const { enrichment: earlyEnrichment, tmdbId: earlyTmdbId, tvdbId: earlyTvdbId, providerInfo: earlyProviderInfo } =
    await peekEarlyTitleEnrichment("series", detailPlaylistId, String(series.id), detailPlaylistId, `series_info_${seriesId}`)
  if (enrichRequestIdForThisBoot !== enrichRequestId) return

  let providerInfoReady = false
  if (earlyProviderInfo) {
    applySeriesInfo(earlyProviderInfo.data)
    providerInfoReady = true
  } else if (seriesDownloads.length) {
    // Optimistic render: real episode data even before provider info arrives.
    renderDownloadedEpisodes(seriesDownloads)
  }

  if (earlyEnrichment) {
    resolvedTmdbId = earlyTmdbId
    resolvedTvdbId = earlyTvdbId
    applyEnrichmentPatch(earlyEnrichment)
    settleHero()
    earlyEnrichmentHandled = true
    earlyEnrichmentNeedsFill = enrichmentNeedsFill(earlyEnrichment)
    if (earlyEnrichment.recommendations?.length) {
      const matches = matchRecommendationsToCatalog(earlyEnrichment.recommendations, list?.data || [], {
        mediaType: "tv",
        limit: 12,
        sourcePrefix: parseNamePrefix(series.name).tag,
        preferredTags: effectivePreferredTags(getContentLanguage(), getActiveLocale()),
        groupKeyForEntry: groupKeyForCatalog(list?.data || []),
      })
      if (matches.length) {
        renderSimilar(matches)
        earlyEnrichmentPopulatedSimilar = true
      }
    }
    const seasonNumber = toIndex(currentSeason)
    if (seasonNumber != null && earlyTmdbId != null) {
      const seasonEnrichment = await peekCachedSeasonEnrichment(earlyTmdbId, seasonNumber)
      if (enrichRequestIdForThisBoot === enrichRequestId && seasonEnrichment?.episodes?.length) {
        patchSeasonEpisodes(seasonEnrichment.episodes)
      }
    }
  }

  if (providerInfoReady) hideDetailSkeleton()

  // Early autoplay handoff for downloaded episodes
  if (
    autoplayPending &&
    autoplayEpisodeId &&
    !providerInfoReady &&
    seriesDownloads.length
  ) {
    const dl = seriesDownloads.find(
      (d) => Number(d.source?.id) === autoplayEpisodeId
    )
    if (dl) {
      autoplayPending = false
      try {
        urlParams.delete("autoplay")
        urlParams.delete("episode")
        const next = urlParams.toString()
        history.replaceState(
          null,
          "",
          location.pathname + (next ? `?${next}` : "")
        )
      } catch {}
      const extMatch = String(dl.url || "").match(/\.([a-z0-9]{2,5})(?:\?|$)/i)
      const synthEp = {
        id: autoplayEpisodeId,
        season: dl.source.season ?? "1",
        episode_num: dl.source.episode ?? null,
        title: dl.source.seriesName
          ? String(dl.title || "")
              .replace(`${dl.source.seriesName} - `, "")
              .replace(/^S\d+E\d+\s*-\s*/, "")
          : "",
        container_extension: extMatch?.[1] || "mp4",
        _directUrl: dl.url,
      }
      playEpisode(synthEp)
    }
  }

  let infoOk = providerInfoReady
  if (creds.host && creds.user && creds.pass) {
    const seriesInfoFetchStartedAtMs = performance.now()
    log.debug("[xt:series-detail] series info fetch start", `id=${seriesId}`)
    try {
      const r = await xtreamApiFetch(
        "get_series_info",
        { series_id: String(seriesId), series: String(seriesId) },
        { entryId: detailPlaylistId },
      )
      if (!r.ok) throw new Error(await r.text())
      const data = await r.json()
      setCached(detailPlaylistId, `series_info_${seriesId}`, data, SERIES_INFO_TTL_MS)
      log.debug(
        "[xt:series-detail] series info fetch end",
        `id=${seriesId} ok=true ms=${Math.round(performance.now() - seriesInfoFetchStartedAtMs)} seasons=${Array.isArray(data?.seasons) ? data.seasons.length : "unknown"}`
      )
      if (enrichRequestIdForThisBoot === enrichRequestId) {
        applySeriesInfo(data)
        // applySeriesInfo rebuilds meta text and episode rows, wiping the merge; reassert it.
        // settleHero() is a no-op once already settled, so this never repaints with a different image.
        if (earlyEnrichmentHandled) {
          applyEnrichmentPatch(earlyEnrichment)
          settleHero()
          const seasonNumber = toIndex(currentSeason)
          if (seasonNumber != null && earlyTmdbId != null) {
            const seasonEnrichment = await peekCachedSeasonEnrichment(earlyTmdbId, seasonNumber)
            if (seasonEnrichment?.episodes?.length) patchSeasonEpisodes(seasonEnrichment.episodes)
          }
        }
        hideDetailSkeleton()
      }
      infoOk = true
    } catch (e) {
      log.debug("[xt:series-detail] series info fetch end", `id=${seriesId} ok=false ms=${Math.round(performance.now() - seriesInfoFetchStartedAtMs)}`)
      log.error("[xt:series-detail] info fetch failed:", e)
      if (!providerInfoReady && enrichRequestIdForThisBoot === enrichRequestId) {
        if (plotEl) {
          plotEl.textContent = seriesDownloads.length
            ? t("series.error.providerLocal")
            : t("series.error.failedDetails")
        }
        if (!seriesDownloads.length && episodeList) {
          episodeList.replaceChildren()
          const fail = document.createElement("div")
          fail.className = "text-fg-3 text-sm py-3"
          fail.textContent = t("series.error.cantLoadEpisodes")
          episodeList.appendChild(fail)
        }
        hideDetailSkeleton()
      }
    }
  } else if (!providerInfoReady) {
    if (plotEl) {
      plotEl.textContent = seriesDownloads.length
        ? t("series.error.localPlayable")
        : t("detail.error.noPlaylist")
    }
    hideDetailSkeleton()
  }

  populateSimilarRail(enrichRequestIdForThisBoot).catch((err) => {
    log.warn("[xt:series-detail] similar rail population failed:", err)
  })

  if (autoplayPending && autoplayEpisodeId && !infoOk) {
    const dl = seriesDownloads.find(
      (d) => Number(d.source?.id) === autoplayEpisodeId
    )
    if (dl) {
      const extMatch = String(dl.url || "").match(/\.([a-z0-9]{2,5})(?:\?|$)/i)
      const synthEp = {
        id: autoplayEpisodeId,
        season: dl.source.season ?? "1",
        episode_num: dl.source.episode ?? null,
        title: dl.source.seriesName
          ? String(dl.title || "")
              .replace(`${dl.source.seriesName} - `, "")
              .replace(/^S\d+E\d+\s*-\s*/, "")
          : "",
        container_extension: extMatch?.[1] || "mp4",
        _directUrl: dl.url,
      }
      autoplayPending = false
      try {
        urlParams.delete("autoplay")
        urlParams.delete("episode")
        const next = urlParams.toString()
        history.replaceState(
          null,
          "",
          location.pathname + (next ? `?${next}` : "")
        )
      } catch {}
      playEpisode(synthEp)
      return
    }
  }

  setTimeout(() => favBtn?.focus?.(), 0)
}

document.addEventListener("xt:active-changed", () => {
  if (!requestedPlaylistId) boot()
})
document.addEventListener("xt:entries-updated", async () => {
  if (requestedPlaylistId && !(await getEntryById(requestedPlaylistId))) boot()
})

boot()
