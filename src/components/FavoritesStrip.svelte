<script>
  // Hub "Favorites" strip - cross-kind favorites for the active playlist.
  // Pass `kind` to filter to a single content kind ("live" / "vod" / "series").
  import { onMount } from "svelte"
  import { t, LOCALE_EVENT } from "@/scripts/lib/i18n.js"
  import { getMergedEntries } from "@/scripts/lib/creds.js"
  import { detailHrefFor } from "@/scripts/lib/detail-href.ts"
  import { dragScroll } from "@/scripts/lib/drag-scroll.ts"
  import { hubCardMenu } from "@/scripts/lib/hub-card-menu.ts"
  import {
    ensureLoaded as ensurePrefsLoaded,
    getGlobalFavorites,
    getFavoriteMeta,
    setFavoriteMeta,
  } from "@/scripts/lib/preferences.js"
  import { getCached, hydrate as hydrateCache } from "@/scripts/lib/cache.js"
  import { readCachedLiveChannels, hasCachedLiveChannels } from "@/scripts/lib/live-catalog.ts"
  import { isKindEnabledFor } from "@/scripts/lib/kind-ready.ts"
  import { kindLabel, isKindFallbackName, KIND_ICON_SVG } from "@/scripts/lib/kinds.js"
  import { cachedImg } from "@/scripts/lib/img-cache.ts"
  import { interleaveByPlaylist } from "@/scripts/lib/grid-filter.ts"

  /** @type {{ kind?: "all" | "live" | "vod" | "series" }} */
  let { kind: filterKind = "all" } = $props()

  /** @type {Array<{ kind: "live"|"vod"|"series", id: number, name: string, logo: string|null, href: string }>} */
  let entries = $state([])
  let locale = $state(0)
  // Wrappers read the locale rune so {tr(...)} / {kl(...)} template effects
  // track it and re-evaluate on LOCALE_EVENT.
  const tr = (key, params) => (locale, t(key, params))
  const kl = (kind) => (locale, kindLabel(kind))

  const titleKey = $derived(
    filterKind === "all" ? "nav.favorites" : `hub.strip.favorites.${filterKind}`,
  )
  const viewAllHref = $derived(
    filterKind === "all" ? "/favorites" : `/favorites?kind=${filterKind}`,
  )
  /** @type {Map<string, { live: Map<number, any>, vod: Map<number, any>, series: Map<number, any> }>} */
  let lookupsByPlaylist = new Map()

  function buildEntry(playlistId, { kind, id }, lookups) {
    const meta = getFavoriteMeta(playlistId, kind, id)
    const item = lookups[kind]?.get(Number(id))
    if (item?.isHeader) return null
    // Hidden-channel favorites and unresolved custom-playlist channels both
    // miss the live lookup once the catalog is cached - can't tune either.
    const unavailable = kind === "live" && !item && !!lookups.liveCacheAvailable
    const isStoredNameFallback = !!meta?.name && isKindFallbackName(kind, id, meta.name)
    const effectiveStoredName = isStoredNameFallback ? "" : meta?.name
    // `kindLabel(kind)` here is build-time fallback for items without meta;
    // the badge in the template uses the locale-tracking wrapper so it stays
    // current without rebuilding the array.
    const name = effectiveStoredName || item?.name || `${kindLabel(kind)} ${id}`
    const logo = meta?.logo ?? item?.logo ?? null
    if (!meta && (item?.name || item?.logo)) {
      setFavoriteMeta(playlistId, kind, id, {
        name: item.name || "",
        logo: item.logo || null,
      })
    } else if (isStoredNameFallback && item?.name) {
      setFavoriteMeta(playlistId, kind, id, {
        name: item.name,
        logo: meta?.logo ?? item?.logo ?? null,
      })
    }
    let href = "#"
    if (kind === "live") {
      href = `/livetv?channel=${encodeURIComponent(id)}&pl=${encodeURIComponent(playlistId)}`
    } else if (kind === "vod" || kind === "series") {
      href = detailHrefFor(kind, id, { playlistId })
    }
    return { kind, id, playlistId, name, logo, href, unavailable }
  }

  function buildLookupsFromCache(playlistId) {
    return {
      live: new Map(
        readCachedLiveChannels(playlistId).map((channel) => [Number(channel.id), channel])
      ),
      vod: new Map(
        (getCached(playlistId, "vod")?.data || []).map((movie) => [Number(movie.id), movie])
      ),
      series: new Map(
        (getCached(playlistId, "series")?.data || []).map((series) => [
          Number(series.id),
          series,
        ])
      ),
      liveCacheAvailable: hasCachedLiveChannels(playlistId) || !isKindEnabledFor(playlistId, "live"),
    }
  }

  function buildEntries(playlistIds) {
    const groups = []
    for (const playlistId of playlistIds) {
      const out = []
      const raw = getGlobalFavorites(playlistId)
      const filtered = filterKind === "all" ? raw : raw.filter((row) => row.kind === filterKind)
      const playlistLookups = lookupsByPlaylist.get(playlistId) || {}
      for (const row of filtered) {
        const built = buildEntry(playlistId, row, playlistLookups)
        if (built !== null) out.push(built)
      }
      groups.push(out)
    }
    return interleaveByPlaylist(groups, 12)
  }

  let reloadGeneration = 0

  async function reload() {
    const generation = ++reloadGeneration
    const [mergedEntries] = await Promise.all([getMergedEntries(), ensurePrefsLoaded()])
    if (generation !== reloadGeneration) return
    const playlistIds = mergedEntries.map((entry) => entry._id)
    if (!playlistIds.length) {
      entries = []
      lookupsByPlaylist = new Map()
      return
    }
    const missing = playlistIds.filter((playlistId) => !lookupsByPlaylist.has(playlistId))
    if (missing.length) {
      // Paint with whatever's cached in memory now, hydration upgrades after.
      for (const playlistId of missing) {
        lookupsByPlaylist.set(playlistId, buildLookupsFromCache(playlistId))
      }
      const hydrations = []
      for (const playlistId of missing) {
        for (const cacheKind of ["live", "m3u", "vod", "series"]) {
          hydrations.push(hydrateCache(playlistId, cacheKind))
        }
      }
      void Promise.allSettled(hydrations).then(() => {
        if (generation !== reloadGeneration) return
        for (const playlistId of missing) {
          lookupsByPlaylist.set(playlistId, buildLookupsFromCache(playlistId))
        }
        entries = buildEntries(playlistIds)
      }).catch(() => {})
    }
    entries = buildEntries(playlistIds)
  }

  onMount(() => {
    reload()
    // Catalog-changing events: invalidate lookup Maps before reloading.
    // `xt:catalog-warmed` fires once per kind, so up to 4 events arrive in
    // rapid succession; rAF dedupe collapses them into a single reload.
    let pendingCatalog = false
    function onCatalogChanged() {
      if (pendingCatalog) return
      pendingCatalog = true
      requestAnimationFrame(async () => {
        pendingCatalog = false
        lookupsByPlaylist = new Map()
        await reload()
      })
    }
    // Favorites-only events: keep lookups, just rebuild the entries list.
    const onLocaleChange = () => { locale++ }
    const handlers = {
      "xt:active-changed": onCatalogChanged,
      "xt:merged-changed": onCatalogChanged,
      "xt:catalog-warmed": onCatalogChanged,
      "xt:favorites-changed": reload,
      "xt:favorites-order-changed": reload,
      [LOCALE_EVENT]: onLocaleChange,
    }
    for (const [eventName, handler] of Object.entries(handlers)) {
      document.addEventListener(eventName, handler)
    }
    return () => {
      for (const [eventName, handler] of Object.entries(handlers)) {
        document.removeEventListener(eventName, handler)
      }
    }
  })
</script>

{#if entries.length}
  <section
    aria-label={tr(titleKey)}
    class="fav-section flex flex-col gap-3 shrink-0">
    <div class="hub-section-head px-1">
      <div class="hub-section-head__title">
        <h2 class="hub-section-head__heading">{tr(titleKey)}</h2>
      </div>
      <a
        href={viewAllHref}
        class="hub-section-head__count text-fg-3 hover:text-accent focus-visible:text-accent transition-colors">
        {tr("strip.viewAll")}
        <svg viewBox="0 0 24 24" width="0.85em" height="0.85em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="ml-0.5 inline-block align-[-1px]">
          <path d="m9 18 6-6-6-6" />
        </svg>
      </a>
    </div>

    <ul
      use:dragScroll
      class="fav-strip flex gap-3 sm:gap-4 overflow-x-auto custom-scroll
             snap-x snap-mandatory py-3 -my-2 -mx-2 px-2">
      {#each entries as entry, idx (entry.playlistId + ":" + entry.kind + ":" + entry.id)}
        <li class="fav-item shrink-0 snap-start" data-kind={entry.kind} style:--enter-delay={Math.min(idx, 8) * 28 + "ms"}>
          <a
            href={entry.href}
            onclick={(event) => { if (entry.unavailable) event.preventDefault() }}
            aria-label={tr("favorites.itemAriaLabel", { name: entry.name })}
            aria-disabled={entry.unavailable}
            use:hubCardMenu={{
              kind: entry.kind,
              id: entry.id,
              name: entry.name,
              logo: entry.logo,
              playlistId: entry.playlistId,
            }}
            class="fav-card group relative block rounded-xl overflow-hidden
                   bg-surface-2 ring-1 ring-line
                   transition-[transform,box-shadow] duration-150
                   hover:ring-[3px] hover:ring-accent
                   outline-none focus-visible:ring-1 focus-visible:ring-accent
                   hover:transform-[translateY(-2px)]
                   focus-visible:transform-[translateY(-2px)]"
            class:opacity-50={entry.unavailable}>
            <div class="fav-thumb w-full aspect-2-3 overflow-hidden bg-surface-2 relative">
              {#if entry.logo}
                {#if entry.kind === "live"}
                  <img
                    use:cachedImg={{ url: entry.logo, kind: "logo" }}
                    alt=""
                    aria-hidden="true"
                    loading="lazy" fetchpriority="low"
                    decoding="async"
                    referrerpolicy="no-referrer"
                    width="200" height="300"
                    class="absolute inset-0 h-full w-full object-cover scale-110 saturate-150 brightness-75 opacity-60 blur-2xl pointer-events-none" />
                  <div class="absolute inset-0 flex items-center justify-center p-3">
                    <img
                      use:cachedImg={{ url: entry.logo, kind: "logo" }}
                      alt=""
                      loading="lazy" fetchpriority="low"
                      decoding="async"
                      referrerpolicy="no-referrer"
                      width="200" height="200"
                      class="relative max-h-full max-w-full object-contain transition-transform duration-300 group-hover:scale-[1.03]" />
                  </div>
                {:else}
                  <img
                    use:cachedImg={{ url: entry.logo, kind: "poster" }}
                    alt=""
                    loading="lazy" fetchpriority="low"
                    decoding="async"
                    referrerpolicy="no-referrer"
                    width="200" height="300"
                    class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
                {/if}
              {:else}
                <div
                  class="h-full w-full flex flex-col items-center justify-center gap-2 px-3
                         text-fg-3 bg-linear-to-br from-surface-2 to-surface-3">
                  <span class="size-7 opacity-60 inline-flex items-center justify-center" aria-hidden="true">{@html KIND_ICON_SVG[entry.kind]}</span>
                  <span class="text-2xs text-center truncate max-w-full">{entry.name}</span>
                </div>
              {/if}

              <span
                class="absolute top-1.5 left-1.5 text-label font-medium uppercase tracking-wide
                       rounded-md px-1.5 py-0.5 bg-black/55 text-white/85 backdrop-blur-sm ring-1 ring-white/10">
                {kl(entry.kind)}
              </span>
            </div>

            <div class="px-2 py-2 min-w-0">
              <div class="truncate text-sm font-medium text-fg">
                {entry.name}
              </div>
            </div>
          </a>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .fav-item {
    width: 8rem;
    animation: fav-enter 320ms cubic-bezier(0.16, 1, 0.3, 1) both;
    animation-delay: var(--enter-delay, 0ms);
  }
  @media (min-width: 40em) {
    .fav-item {
      width: 9.5rem;
    }
  }
  @media (min-width: 64em) {
    .fav-item {
      width: 11rem;
    }
  }

  @keyframes fav-enter {
    from { opacity: 0; transform: translateY(6px); }
    to   { opacity: 1; transform: translateY(0); }
  }

  .aspect-2-3 { aspect-ratio: 2 / 3; }

  :global(html[data-first-run="true"]) .fav-section { display: none; }

  @media (prefers-reduced-motion: reduce) {
    .fav-item { animation: none; }
  }
</style>
