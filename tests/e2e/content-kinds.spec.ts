// Per-playlist content kinds: a kind that is off is never requested, hidden from navigation, and re-enabling it fetches just that kind.
import { test, expect, type Page } from "@playwright/test"

const HOST_SUFFIX = "fixtures.invalid"
const PLAYLIST_ID = "pl-kinds"

interface SeedOptions {
  ui: "classic" | "tv"
  disabledKinds?: string[]
}

async function seed(page: Page, options: SeedOptions): Promise<{ actions: string[]; delays: { vodMs: number } }> {
  const actions: string[] = []
  const delays = { vodMs: 0 }
  const entry: Record<string, unknown> = {
    _id: PLAYLIST_ID,
    type: "xtream",
    title: "Kinds",
    serverUrl: `https://a.${HOST_SUFFIX}`,
    username: "user",
    password: "pass",
    addedAt: 1,
    lastUsedAt: 1,
  }
  if (options.disabledKinds) entry.disabledKinds = options.disabledKinds
  const playlists = { entries: [entry], selectedId: PLAYLIST_ID }

  await page.context().addInitScript(
    ({ state, mode }) => {
      try {
        localStorage.setItem("xt_locale", "en")
        localStorage.setItem("xt_theme", "dark")
        localStorage.setItem("xt_perf_mode", "1")
        localStorage.setItem("xt_last_seen_version", "99.0.0")
        if (mode === "tv") {
          localStorage.setItem("xt_ui_mode", "tv")
          localStorage.setItem("xt_receiver_boot", "0")
        } else {
          localStorage.setItem("xt_ui_mode", "desktop")
        }
        if (!localStorage.getItem("xt_playlists")) localStorage.setItem("xt_playlists", JSON.stringify(state))
      } catch {}
      try {
        sessionStorage.setItem("xt_splash_done", "1")
      } catch {}
    },
    { state: playlists, mode: options.ui }
  )

  await page.context().route("https://api.github.com/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }))
  await page.context().route(/^https:\/\/a\.fixtures\.invalid\//, async (route) => {
    const url = new URL(route.request().url())
    const action = url.searchParams.get("action") || ""
    actions.push(action)
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
    if (action === "get_live_categories") return json([{ category_id: "1", category_name: "News", parent_id: 0 }])
    if (action === "get_live_streams") {
      return json([1, 2, 3].map((id) => ({ num: id, name: `Chan ${id}`, stream_type: "live", stream_id: id, stream_icon: "", epg_channel_id: "", added: "1700000000", category_id: "1" })))
    }
    if (action === "get_vod_categories") return json([{ category_id: "1", category_name: "Action", parent_id: 0 }])
    if (action === "get_vod_streams") {
      if (delays.vodMs) await new Promise((resolve) => setTimeout(resolve, delays.vodMs))
      return json([1, 2, 3].map((id) => ({ num: id, name: `Movie ${id}`, stream_id: id, category_id: "1", container_extension: "mp4", added: "1700000000", rating: "7", year: "2020" })))
    }
    if (action === "get_series_categories") return json([{ category_id: "1", category_name: "Drama", parent_id: 0 }])
    if (action === "get_series") {
      return json([1, 2, 3].map((id) => ({ num: id, name: `Show ${id}`, series_id: id, cover: "", category_id: "1", rating: "7", last_modified: "1700000000" })))
    }
    return json({ user_info: { auth: 1, status: "Active", max_connections: "1" }, server_info: {} })
  })
  return { actions, delays }
}

async function openHealthPanel(page: Page, kind: string): Promise<void> {
  await expect(async () => {
    const toggle = page.locator(`[data-role="kind-toggle"][data-kind="${kind}"]`)
    if (!(await toggle.isVisible())) await page.locator('button[aria-controls^="playlist-health-"]').first().click()
    await expect(toggle).toBeVisible({ timeout: 1000 })
  }).toPass({ timeout: 10000 })
}

const countOf = (actions: string[], action: string) => actions.filter((candidate) => candidate === action).length
const vodRequests = (actions: string[]) => actions.filter((action) => action.includes("vod")).length

test("classic: Movies off means no vod request, no nav item, no hub tile, and no stuck loading state", async ({ page }) => {
  const harness = await seed(page, { ui: "classic", disabledKinds: ["vod"] })
  await page.goto("/", { waitUntil: "domcontentloaded" })
  expect(await page.evaluate(() => document.documentElement.getAttribute("data-kind-off-vod"))).toBe("1")
  await expect(page.locator('#sidebar a[href="/movies"]')).toBeHidden()
  await expect(page.locator('#hub-tiles a[href="/movies"]')).toBeHidden()
  await expect(page.locator('#sidebar a[href="/series"]')).toBeVisible()
  await expect.poll(() => countOf(harness.actions, "get_series")).toBeGreaterThan(0)

  await page.goto("/search?q=Chan")
  await expect(page.getByText("Loading catalog…")).toHaveCount(0)
  await expect(page.getByText("Chan 2").first()).toBeVisible()

  await page.goto("/favorites")
  await page.waitForTimeout(1500)
  await expect(page.locator("div.px-1", { hasText: /^Loading…$/ })).toHaveCount(0)

  await page.goto("/movies")
  await expect(page.locator("#movie-list-status")).toContainText("Movies are turned off for this playlist")
  await expect(page.locator("#movie-update-btn")).toBeHidden()

  expect(vodRequests(harness.actions)).toBe(0)
})

test("classic: turning Movies back on in Settings downloads only vod and restores the nav item", async ({ page }) => {
  const harness = await seed(page, { ui: "classic", disabledKinds: ["vod"] })
  await page.goto("/settings")
  await expect(page.locator('#sidebar a[href="/movies"]')).toBeHidden()
  await openHealthPanel(page, "vod")
  const toggle = page.locator('[data-role="kind-toggle"][data-kind="vod"]')
  await expect(toggle).toHaveAttribute("aria-checked", "false")
  const liveBefore = countOf(harness.actions, "get_live_streams")
  const seriesBefore = countOf(harness.actions, "get_series")

  await toggle.click()

  await expect.poll(() => countOf(harness.actions, "get_vod_streams")).toBe(1)
  await expect(page.locator('#sidebar a[href="/movies"]')).toBeVisible()
  await page.waitForTimeout(500)
  expect(countOf(harness.actions, "get_vod_streams")).toBe(1)
  expect(countOf(harness.actions, "get_live_streams")).toBe(liveBefore)
  expect(countOf(harness.actions, "get_series")).toBe(seriesBefore)
})

test("classic: Settings refuses to turn off the last enabled kind", async ({ page }) => {
  await seed(page, { ui: "classic", disabledKinds: ["vod", "series"] })
  await page.goto("/settings")
  await expect(async () => {
    await openHealthPanel(page, "live")
    await page.locator('[data-role="kind-toggle"][data-kind="live"]').click({ timeout: 1500 })
    await expect(page.locator(".xt-toast--error").first()).toContainText("At least one type has to stay on.", { timeout: 1500 })
  }).toPass({ timeout: 15000 })
})

test("classic: Update on /movies refreshes only vod", async ({ page }) => {
  const harness = await seed(page, { ui: "classic" })
  await page.goto("/movies")
  await expect(page.locator("#movie-grid [data-skeleton]")).toHaveCount(0)
  await expect.poll(() => countOf(harness.actions, "get_vod_streams")).toBeGreaterThan(0)
  await page.waitForTimeout(800)
  const vodBefore = countOf(harness.actions, "get_vod_streams")
  const liveBefore = countOf(harness.actions, "get_live_streams")
  const seriesBefore = countOf(harness.actions, "get_series")

  await expect(page.locator("#movie-update-btn")).toBeVisible()
  await page.locator("#movie-update-btn").click()

  await expect(page.locator(".xt-toast")).toContainText("Movie list updated · 3 movies")
  expect(countOf(harness.actions, "get_vod_streams")).toBe(vodBefore + 1)
  expect(countOf(harness.actions, "get_live_streams")).toBe(liveBefore)
  expect(countOf(harness.actions, "get_series")).toBe(seriesBefore)
  await expect(page.locator("#movie-list-status")).not.toContainText("Updating")
  await expect(page.locator("#movie-list-status")).toContainText("3")
})

test("classic: Update on /series refreshes only series", async ({ page }) => {
  const harness = await seed(page, { ui: "classic" })
  await page.goto("/series")
  await expect.poll(() => countOf(harness.actions, "get_series")).toBeGreaterThan(0)
  await page.waitForTimeout(800)
  const vodBefore = countOf(harness.actions, "get_vod_streams")
  const seriesBefore = countOf(harness.actions, "get_series")

  await expect(page.locator("#series-update-btn")).toBeVisible()
  await page.locator("#series-update-btn").click()

  await expect(page.locator(".xt-toast")).toContainText("Series list updated · 3 series")
  expect(countOf(harness.actions, "get_series")).toBe(seriesBefore + 1)
  expect(countOf(harness.actions, "get_vod_streams")).toBe(vodBefore)
})

test("TV: Series off in the action sheet hides the nav item and the home still mounts", async ({ page }) => {
  const harness = await seed(page, { ui: "tv" })
  await page.goto("/tv/settings")
  await page.waitForSelector("#tv-settings-rows [data-focus-key]")
  await expect(page.locator('#tv-nav a[data-nav-kind="series"]')).toBeVisible()

  await page.locator('[data-row-id="playlists"]').click()
  const dialog = page.locator("#tv-settings-playlists-dialog")
  await expect(dialog).toBeVisible()
  await dialog.locator(`[data-entry-id="${PLAYLIST_ID}"] button:not([data-role="main"])`).click()
  await page.getByRole("button", { name: "Content" }).click()

  const kindsDialog = page.locator("#tv-kinds-dialog")
  await expect(kindsDialog).toBeVisible()
  await kindsDialog.locator('[data-kind="series"]').click()
  await expect(kindsDialog.locator('[data-kind="series"]')).toHaveAttribute("aria-checked", "false")
  await expect(page.locator('#tv-nav a[data-nav-kind="series"]')).toBeHidden()

  await kindsDialog.locator('[data-kind="vod"]').click()
  await kindsDialog.locator('[data-kind="live"]').click()
  await expect(kindsDialog.locator('[data-role="note"]')).toContainText("At least one type has to stay on.")
  await expect(kindsDialog.locator('[data-kind="live"]')).toHaveAttribute("aria-checked", "true")

  await page.keyboard.press("Escape")
  const seriesBefore = countOf(harness.actions, "get_series")
  await page.goto("/tv")
  await expect(page.locator("#tv-main")).not.toBeEmpty()
  await expect(page.locator('#tv-nav a[data-nav-kind="series"]')).toBeHidden()
  await page.waitForTimeout(800)
  expect(countOf(harness.actions, "get_series")).toBe(seriesBefore)
})

test("TV: the movies grid has an Update chip that refreshes only vod", async ({ page }) => {
  const harness = await seed(page, { ui: "tv" })
  await page.goto("/tv/movies")
  await expect.poll(() => countOf(harness.actions, "get_vod_streams")).toBeGreaterThan(0)
  await page.waitForTimeout(800)
  const vodBefore = countOf(harness.actions, "get_vod_streams")
  const liveBefore = countOf(harness.actions, "get_live_streams")

  const updateChip = page.locator('[data-focus-key="filter:update"]')
  await expect(updateChip).toBeVisible()
  await updateChip.click()

  await expect(page.locator(".xt-toast")).toContainText("Movie list updated · 3 movies")
  expect(countOf(harness.actions, "get_vod_streams")).toBe(vodBefore + 1)
  expect(countOf(harness.actions, "get_live_streams")).toBe(liveBefore)
})

test("TV: a direct visit to a grid whose kind is off shows the off message", async ({ page }) => {
  const harness = await seed(page, { ui: "tv", disabledKinds: ["vod"] })
  await page.goto("/tv/movies")
  await expect(page.locator("#tv-main")).toContainText("Movies are turned off for this playlist")
  await expect(page.locator('#tv-nav a[data-nav-kind="vod"]')).toBeHidden()
  expect(vodRequests(harness.actions)).toBe(0)
})

test("classic: Live off means /epg shows the off state and makes no live request", async ({ page }) => {
  const harness = await seed(page, { ui: "classic", disabledKinds: ["live"] })
  await page.goto("/epg")
  await expect(page.locator("#epg-status")).toContainText("Live TV is turned off for this playlist")
  await page.waitForTimeout(1500)
  expect(harness.actions.filter((action) => action.includes("live")).length).toBe(0)
})

test("classic: Movies and Series off hides Recently added and its page stays calm", async ({ page }) => {
  const harness = await seed(page, { ui: "classic", disabledKinds: ["vod", "series"] })
  await page.goto("/recently-added")
  expect(await page.evaluate(() => document.documentElement.getAttribute("data-kind-off-recent"))).toBe("1")
  await expect(page.locator('#sidebar a[href="/recently-added"]')).toBeHidden()
  await expect(page.locator("[data-kinds-off]")).toContainText("Movies and series are both turned off")
  await page.waitForTimeout(3000)
  expect(vodRequests(harness.actions)).toBe(0)
  expect(countOf(harness.actions, "get_series")).toBe(0)
})

test("classic: a live favorite renders dimmed when Live is off", async ({ page }) => {
  await seed(page, { ui: "classic", disabledKinds: ["live"] })
  await page.context().addInitScript(
    ({ playlistId }) => {
      try {
        if (!localStorage.getItem("xt_prefs")) {
          localStorage.setItem("xt_prefs", JSON.stringify({ [playlistId]: { favLive: [1], favMetaLive: { "1": { name: "Chan 1", logo: null } } } }))
        }
      } catch {}
    },
    { playlistId: PLAYLIST_ID }
  )
  await page.goto("/")
  const card = page.locator('.fav-strip a[aria-disabled="true"]').first()
  await expect(card).toBeVisible()
  await expect(card).toHaveClass(/opacity-50/)
})

test("classic: merged view drops a playlist's Movies on an already-open page", async ({ page }) => {
  const harness = await seed(page, { ui: "classic" })
  await page.context().route(/^https:\/\/b\.fixtures\.invalid\//, (route) => {
    const action = new URL(route.request().url()).searchParams.get("action") || ""
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
    if (action === "get_vod_categories") return json([{ category_id: "1", category_name: "Other", parent_id: 0 }])
    if (action === "get_vod_streams") return json([{ num: 1, name: "Other Movie", stream_id: 77, category_id: "1", container_extension: "mp4", added: "1700000000", rating: "7", year: "2020" }])
    if (action.startsWith("get_")) return json([])
    return json({ user_info: { auth: 1, status: "Active", max_connections: "1" }, server_info: {} })
  })
  await page.context().addInitScript(() => {
    try {
      const state = JSON.parse(localStorage.getItem("xt_playlists") || "{}")
      if (state.entries && state.entries.length === 1) {
        state.entries[0].mergedVisible = true
        state.entries.push({ _id: "pl-other", type: "xtream", title: "Other", serverUrl: "https://b.fixtures.invalid", username: "user", password: "pass", addedAt: 2, lastUsedAt: 2, mergedVisible: true })
        localStorage.setItem("xt_playlists", JSON.stringify(state))
      }
    } catch {}
  })
  await page.goto("/movies")
  await expect(page.getByText("Movie 2").first()).toBeVisible()
  await expect(page.getByText("Other Movie").first()).toBeVisible()

  await page.evaluate(async () => {
    const scriptUrls = performance.getEntriesByType("resource").map((entry) => entry.name).filter((url) => url.endsWith(".js"))
    for (const url of scriptUrls) {
      const source = await (await fetch(url)).text()
      const match = source.match(/(\w+) as setEntryKindEnabled/)
      if (!match) continue
      const mod = await import(/* @vite-ignore */ url)
      await mod.setEntryKindEnabled("pl-other", "vod", false)
      return
    }
    throw new Error("creds module not found")
  })

  await expect(page.getByText("Other Movie")).toHaveCount(0)
  await expect(page.getByText("Movie 2").first()).toBeVisible()
  await expect(page.locator("[data-playlist-id=\"pl-other\"][data-status=\"loading\"], [data-playlist-id=\"pl-other\"][data-status=\"error\"]")).toHaveCount(0)
  expect(harness.actions.length).toBeGreaterThan(0)
})

test("classic: the open health panel and the toggle focus survive a kind switch", async ({ page }) => {
  await seed(page, { ui: "classic" })
  await page.goto("/settings")
  await openHealthPanel(page, "vod")
  const panel = page.locator('[id^="playlist-health-"]').first()
  const vodToggle = page.locator('[data-role="kind-toggle"][data-kind="vod"]')
  await vodToggle.focus()
  await vodToggle.press("Enter")

  await expect(vodToggle).toHaveAttribute("aria-checked", "false")
  await expect(panel).toBeVisible()
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.kind || "")).toBe("vod")

  await page.locator('[data-role="kind-toggle"][data-kind="vod"]').press("Enter")
  await expect(page.locator('[data-role="kind-toggle"][data-kind="vod"]')).toHaveAttribute("aria-checked", "true")
  await page.waitForTimeout(1500)
  await expect(panel).toBeVisible()
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.kind || "")).toBe("vod")
})

test("TV: the Content dialog stays open across several switches and remounts once it closes", async ({ page }) => {
  await seed(page, { ui: "tv" })
  await page.goto("/tv/settings")
  await page.waitForSelector("#tv-settings-rows [data-focus-key]")
  await page.locator('[data-row-id="playlists"]').click()
  const dialog = page.locator("#tv-settings-playlists-dialog")
  await dialog.locator(`[data-entry-id="${PLAYLIST_ID}"] button:not([data-role="main"])`).click()
  await page.getByRole("button", { name: "Content" }).click()
  const kindsDialog = page.locator("#tv-kinds-dialog")
  await expect(kindsDialog).toBeVisible()

  await kindsDialog.locator('[data-kind="series"]').click()
  await expect(kindsDialog.locator('[data-kind="series"]')).toHaveAttribute("aria-checked", "false")
  await kindsDialog.locator('[data-kind="vod"]').click()
  await expect(kindsDialog.locator('[data-kind="vod"]')).toHaveAttribute("aria-checked", "false")
  await page.waitForTimeout(500)
  await expect(kindsDialog).toBeVisible()

  await page.keyboard.press("Escape")
  await expect(page.locator('#tv-nav a[data-nav-kind="vod"]')).toBeHidden()
  await expect(page.locator('#tv-nav a[data-nav-kind="series"]')).toBeHidden()
  await expect(page.locator("#tv-main")).not.toBeEmpty()
})

test("TV: a running Movies refresh does not show as a Live TV refresh", async ({ page }) => {
  const harness = await seed(page, { ui: "tv" })
  await page.goto("/tv/movies")
  await expect.poll(() => countOf(harness.actions, "get_vod_streams")).toBeGreaterThan(0)
  await page.waitForTimeout(800)
  harness.delays.vodMs = 4000
  await page.locator('[data-focus-key="filter:update"]').click()
  await expect(page.locator('[data-focus-key="filter:update"]')).toHaveAttribute("aria-busy", "true")

  await page.locator('#tv-nav a[href="/tv/live"]').click()
  await expect(page.locator('#tv-live-channels [data-role="update"]')).toBeVisible()
  await expect(page.locator('#tv-live-channels [data-role="update"]')).toHaveAttribute("aria-busy", "false")
  await expect(page.locator('#tv-live-channels [data-role="channels-status"]')).not.toContainText("Updating channels")
  await expect(page.locator("#tv-main")).toContainText("Chan 1")
})
