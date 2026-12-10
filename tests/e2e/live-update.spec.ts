// "Update channel list": live-only refresh on /livetv and the TV live view, plus main-thread budgets.
import { test, expect, type Page } from "@playwright/test"

const HOST_SUFFIX = "fixtures.invalid"
const HOST = `a.${HOST_SUFFIX}`
const PLAYLIST_ID = "pl-update"

const HLS_MANIFEST = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-TARGETDURATION:10", "#EXTINF:10,", `https://${HOST}/seg0.ts`, "#EXT-X-ENDLIST", ""].join("\n")

interface FixtureChannel {
  id: number
  name: string
  categoryId: number
}

interface Fixture {
  channels: FixtureChannel[]
  categoryCount: number
}

function smallFixture(version: 1 | 2): Fixture {
  const base: FixtureChannel[] = [1, 2, 3, 4, 5].map((id) => ({ id, name: `Chan ${id}`, categoryId: 1 }))
  const channels = version === 1 ? base : [...base.filter((channel) => channel.id !== 4), { id: 6, name: "Chan 6 New", categoryId: 1 }]
  return { channels, categoryCount: 1 }
}

function largeFixture(version: 1 | 2): Fixture {
  const channels: FixtureChannel[] = []
  for (let id = 1; id <= 30000; id++) channels.push({ id, name: `Large Channel ${id}`, categoryId: (id % 300) + 1 })
  if (version === 2) {
    channels.splice(100, 50)
    for (let id = 30001; id <= 30050; id++) channels.push({ id, name: `Large Channel ${id}`, categoryId: (id % 300) + 1 })
  }
  return { channels, categoryCount: 300 }
}

interface Harness {
  fixture: Fixture
  liveDelayMs: number
  actions: string[]
}

interface SeedOptions {
  source?: "xtream" | "m3u"
  mergedPlaylists?: number
  localOnly?: boolean
}

function m3uText(fixture: Fixture): string {
  const lines = ["#EXTM3U"]
  for (const channel of fixture.channels) {
    lines.push(`#EXTINF:-1 tvg-id="c${channel.id}" group-title="Category ${channel.categoryId}",${channel.name}`, `https://${HOST}/live/${channel.id}.m3u8`)
  }
  return lines.join("\n")
}

function buildEntries(options: SeedOptions) {
  if (options.localOnly) return [{ _id: "pl-local", type: "local-m3u", sourceName: "local.m3u", title: "Local", addedAt: 1, lastUsedAt: 1 }]
  const hosts = ["a", "b", "c"]
  const count = options.mergedPlaylists ?? 1
  return hosts.slice(0, count).map((letter, index) => {
    const id = index === 0 ? PLAYLIST_ID : `pl-${letter}`
    const base = { _id: id, title: `Updatable ${letter}`, addedAt: 1, lastUsedAt: 1, ...(index > 0 ? { mergedVisible: true } : {}) }
    return options.source === "m3u"
      ? { ...base, type: "m3u", url: `https://${letter}.${HOST_SUFFIX}/playlist.m3u` }
      : { ...base, type: "xtream", serverUrl: `https://${letter}.${HOST_SUFFIX}`, username: "user", password: "pass" }
  })
}

async function seed(page: Page, ui: "classic" | "tv", fixture: Fixture, options: SeedOptions = {}): Promise<Harness> {
  const harness: Harness = { fixture, liveDelayMs: 0, actions: [] }
  const playlists = { entries: buildEntries(options), selectedId: PLAYLIST_ID }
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
        }
        if (!localStorage.getItem("xt_playlists")) localStorage.setItem("xt_playlists", JSON.stringify(state))
      } catch {}
      try {
        sessionStorage.setItem("xt_splash_done", "1")
      } catch {}
    },
    { state: playlists, mode: ui }
  )

  await page.context().route("https://api.github.com/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }))
  await page.context().route(/^https:\/\/[abc]\.fixtures\.invalid\//, async (route) => {
    const url = new URL(route.request().url())
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
    if (/^\/live\/.+\.m3u8$/.test(url.pathname)) {
      return route.fulfill({ status: 200, contentType: "application/vnd.apple.mpegurl", body: HLS_MANIFEST })
    }
    if (url.pathname === "/seg0.ts") return route.fulfill({ status: 200, contentType: "video/mp2t", body: Buffer.from([0]) })
    if (url.pathname === "/playlist.m3u") {
      harness.actions.push("playlist")
      if (harness.liveDelayMs) await new Promise((resolve) => setTimeout(resolve, harness.liveDelayMs))
      return route.fulfill({ status: 200, contentType: "audio/x-mpegurl", body: m3uText(harness.fixture) })
    }
    const action = url.searchParams.get("action") || ""
    harness.actions.push(action)
    if (action === "get_live_categories") {
      return json(Array.from({ length: harness.fixture.categoryCount }, (_, index) => ({ category_id: String(index + 1), category_name: `Category ${index + 1}`, parent_id: 0 })))
    }
    if (action === "get_live_streams") {
      if (harness.liveDelayMs) await new Promise((resolve) => setTimeout(resolve, harness.liveDelayMs))
      return json(
        harness.fixture.channels.map((channel) => ({
          num: channel.id,
          name: channel.name,
          stream_type: "live",
          stream_id: channel.id,
          stream_icon: "",
          epg_channel_id: "",
          added: "1700000000",
          category_id: String(channel.categoryId),
        }))
      )
    }
    if (action === "get_vod_categories" || action === "get_vod_streams" || action === "get_series_categories" || action === "get_series") return json([])
    return json({ user_info: { auth: 1, status: "Active", max_connections: "1" }, server_info: {} })
  })
  return harness
}

async function settleWarmup(harness: Harness, page: Page, source: "xtream" | "m3u" = "xtream"): Promise<void> {
  if (source === "xtream") await expect.poll(() => harness.actions.includes("get_series")).toBe(true)
  await page.waitForTimeout(source === "xtream" ? 800 : 1500)
}

function mediaRequestCount(harness: Harness): number {
  return harness.actions.filter((action) => /vod|series/.test(action)).length
}

const classicRows = (page: Page) => page.locator(".channel-row")

test("classic: Update swaps in the changed list, keeps playing, requests live only", async ({ page }) => {
  const harness = await seed(page, "classic", smallFixture(1))
  await page.goto("/livetv")
  await expect(classicRows(page)).toHaveCount(5)
  await settleWarmup(harness, page)

  await classicRows(page).filter({ hasText: "Chan 2" }).locator('button[data-role="play"]').click()
  await expect(page.locator("#current")).toContainText("Chan 2")
  await expect(classicRows(page).filter({ hasText: "Chan 2" })).toHaveAttribute("data-now-playing", "true")

  harness.fixture = smallFixture(2)
  harness.liveDelayMs = 600
  const mediaBefore = mediaRequestCount(harness)
  const liveBefore = harness.actions.filter((action) => action === "get_live_streams").length

  await page.locator("#channel-update-btn").click()
  await expect(page.locator("#list-status")).toContainText("Updating channels")
  await expect(page.locator("#channel-update-btn")).toHaveAttribute("aria-busy", "true")
  await expect(classicRows(page)).toHaveCount(5)

  await expect(classicRows(page).filter({ hasText: "Chan 6 New" })).toHaveCount(1)
  await expect(classicRows(page).filter({ hasText: "Chan 4" })).toHaveCount(0)
  await expect(page.locator(".xt-toast")).toContainText("Channel list updated · 5 channels")
  await expect(page.locator("#list-status")).not.toContainText("Updating channels")
  await expect(page.locator("#channel-update-btn")).toHaveAttribute("aria-busy", "false")

  await expect(page.locator("#current")).toContainText("Chan 2")
  await expect(classicRows(page).filter({ hasText: "Chan 2" })).toHaveAttribute("data-now-playing", "true")
  expect(mediaRequestCount(harness)).toBe(mediaBefore)
  expect(harness.actions.filter((action) => action === "get_live_streams").length).toBe(liveBefore + 1)
})

test("classic: a failed update keeps the saved list and says so", async ({ page }) => {
  const harness = await seed(page, "classic", smallFixture(1))
  await page.goto("/livetv")
  await expect(classicRows(page)).toHaveCount(5)
  await settleWarmup(harness, page)

  await page.context().route(new RegExp(`^https://${HOST.replace(/\./g, "\\.")}/player_api\\.php\\?.*get_live_streams`), (route) =>
    route.fulfill({ status: 403, contentType: "text/plain", body: "denied" })
  )
  await page.locator("#channel-update-btn").click()

  await expect(page.locator(".xt-toast--error")).toContainText("Couldn't update the channel list. Your saved list is still shown.")
  await expect(classicRows(page)).toHaveCount(5)
  await expect(classicRows(page).filter({ hasText: "Chan 4" })).toHaveCount(1)
})

test("classic: keyboard focus stays on the same channel row across the repaint", async ({ page }) => {
  const harness = await seed(page, "classic", smallFixture(1))
  await page.goto("/livetv")
  await expect(classicRows(page)).toHaveCount(5)
  await settleWarmup(harness, page)

  const thirdRowButton = classicRows(page).filter({ hasText: "Chan 3" }).locator('button[data-role="play"]')
  await thirdRowButton.focus()
  harness.fixture = smallFixture(2)
  await page.evaluate(() => (document.getElementById("channel-update-btn") as HTMLButtonElement).click())

  await expect(classicRows(page).filter({ hasText: "Chan 6 New" })).toHaveCount(1)
  await expect(page.locator(".xt-toast")).toContainText("Channel list updated")
  const focusedRowText = await page.evaluate(() => document.activeElement?.closest(".channel-row")?.textContent || "")
  expect(focusedRowText).toContain("Chan 3")
})

test("classic: focus outside the list is left alone", async ({ page }) => {
  const harness = await seed(page, "classic", smallFixture(1))
  await page.goto("/livetv")
  await expect(classicRows(page)).toHaveCount(5)
  await settleWarmup(harness, page)

  await page.locator("#search").focus()
  harness.fixture = smallFixture(2)
  await page.evaluate(() => (document.getElementById("channel-update-btn") as HTMLButtonElement).click())
  await expect(classicRows(page).filter({ hasText: "Chan 6 New" })).toHaveCount(1)
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("search")
})

const tvRows = (page: Page) => page.locator("#tv-live-channels [data-channel-key]")

test("TV: Update keeps D-pad focus and the selected group, swaps the list, requests live only", async ({ page }) => {
  const harness = await seed(page, "tv", smallFixture(1))
  await page.goto("/tv/live")
  await expect(tvRows(page)).toHaveCount(5)
  await settleWarmup(harness, page)

  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowDown")
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.channelKey || "")).toBe("3")
  const activeGroupBefore = await page.locator('#tv-live-groups [data-active="true"]').getAttribute("data-group-key")

  harness.fixture = smallFixture(2)
  harness.liveDelayMs = 400
  const mediaBefore = mediaRequestCount(harness)
  await page.evaluate(() => (document.querySelector('#tv-live-channels [data-role="update"]') as HTMLButtonElement).click())
  await expect(page.locator('#tv-live-channels [data-role="update"]')).toHaveAttribute("aria-busy", "true")
  await expect(page.locator('#tv-live-channels [data-role="channels-status"]')).toContainText("Updating channels")
  await expect(tvRows(page)).toHaveCount(5)

  await expect(tvRows(page).filter({ hasText: "Chan 6 New" })).toHaveCount(1)
  await expect(tvRows(page).filter({ hasText: "Chan 4" })).toHaveCount(0)
  await expect(page.locator(".xt-toast")).toContainText("Channel list updated · 5 channels")
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.channelKey)).toBe("3")
  expect(await page.locator('#tv-live-groups [data-active="true"]').getAttribute("data-group-key")).toBe(activeGroupBefore)
  expect(mediaRequestCount(harness)).toBe(mediaBefore)
})

test("TV: the update button is reachable from the search field with the D-pad", async ({ page }) => {
  const harness = await seed(page, "tv", smallFixture(1))
  await page.goto("/tv/live")
  await expect(tvRows(page)).toHaveCount(5)
  await settleWarmup(harness, page)

  // On a TV device tv-input-guard stamps inputmode=none, which lets Left/Right leave the field.
  await page.locator('#tv-live-channels input[data-role="search"]').evaluate((input) => input.setAttribute("inputmode", "none"))
  await page.locator('#tv-live-channels input[data-role="search"]').focus()
  await page.keyboard.press("ArrowRight")
  await expect(page.locator('#tv-live-channels [data-role="update"]')).toBeFocused()
  await expect(page.locator('#tv-live-channels [data-role="update"]')).toHaveAttribute("aria-label", "Update channel list")
})

interface LongTaskReport {
  maxMs: number
  totalMs: number
  count: number
  durations: number[]
}

// Rate 4 approximates a slow TV box; XT_CPU_THROTTLE=1 disables it.
async function applyCpuThrottle(page: Page): Promise<void> {
  const rate = Number(process.env.XT_CPU_THROTTLE || 4)
  if (rate <= 1) return
  const session = await page.context().newCDPSession(page)
  await session.send("Emulation.setCPUThrottlingRate", { rate })
}

async function startLongTaskRecording(page: Page): Promise<void> {
  await page.evaluate(() => {
    const store = ((window as any).__longTasks = [] as number[])
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) store.push(entry.duration)
    }).observe({ entryTypes: ["longtask"] })
  })
}

async function readLongTasks(page: Page): Promise<LongTaskReport> {
  return page.evaluate(() => {
    const durations: number[] = (window as any).__longTasks || []
    return { maxMs: Math.max(0, ...durations), totalMs: durations.reduce((sum, value) => sum + value, 0), count: durations.length, durations: durations.map((value) => Math.round(value)) }
  })
}

// Budgets assume --workers=1; parallel workers contend for CPU, so they are relaxed.
// At rate 4 measured max: Xtream ~165ms, M3U ~340ms (bigger rows make the single IndexedDB write heavier).
const LONG_TASK_BUDGETS_MS = { xtream: 250, m3u: 450 }

async function countRepaints(page: Page, selector: string): Promise<void> {
  await page.evaluate((target) => {
    ;(window as any).__repaints = 0
    new MutationObserver((records) => {
      if (records.some((record) => record.removedNodes.length > 0)) (window as any).__repaints++
    }).observe(document.querySelector(target)!, { childList: true })
  }, selector)
}

const readRepaints = (page: Page) => page.evaluate(() => (window as any).__repaints as number)

test("classic: refreshing 3 merged playlists repaints the list once", async ({ page }) => {
  const harness = await seed(page, "classic", smallFixture(1), { mergedPlaylists: 3 })
  await page.goto("/livetv")
  await expect(classicRows(page).first()).toBeVisible()
  await settleWarmup(harness, page)

  harness.fixture = smallFixture(2)
  harness.liveDelayMs = 300
  await countRepaints(page, "#viewport")
  await page.evaluate(() => (document.getElementById("channel-update-btn") as HTMLButtonElement).click())
  await expect(page.locator(".xt-toast")).toContainText("Channel list updated")
  await page.waitForTimeout(500)
  console.log(`[repaints classic merged x3] ${await readRepaints(page)}`)
  expect(await readRepaints(page)).toBeLessThanOrEqual(1)
  await expect(classicRows(page).filter({ hasText: "Chan 6 New" }).first()).toBeVisible()
})

test("TV: refreshing 3 merged playlists repaints the list once", async ({ page }) => {
  const harness = await seed(page, "tv", smallFixture(1), { mergedPlaylists: 3 })
  await page.goto("/tv/live")
  await expect(tvRows(page).first()).toBeVisible()
  await settleWarmup(harness, page)

  harness.fixture = smallFixture(2)
  harness.liveDelayMs = 300
  await countRepaints(page, "#tv-live-channels [data-role='channels-track']")
  await page.evaluate(() => (document.querySelector('#tv-live-channels [data-role="update"]') as HTMLButtonElement).click())
  await expect(page.locator(".xt-toast")).toContainText("Channel list updated")
  await page.waitForTimeout(500)
  console.log(`[repaints tv merged x3] ${await readRepaints(page)}`)
  expect(await readRepaints(page)).toBeLessThanOrEqual(1)
})

test("TV: focus clamps to the new list when its channel vanished, and an emptied list is handled", async ({ page }) => {
  const harness = await seed(page, "tv", smallFixture(1))
  await page.goto("/tv/live")
  await expect(tvRows(page)).toHaveCount(5)
  await settleWarmup(harness, page)

  for (let press = 0; press < 4; press++) await page.keyboard.press("ArrowDown")
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.channelKey || "")).toBe("5")

  harness.fixture = { channels: smallFixture(1).channels.slice(0, 2), categoryCount: 1 }
  await page.evaluate(() => (document.querySelector('#tv-live-channels [data-role="update"]') as HTMLButtonElement).click())
  await expect(tvRows(page)).toHaveCount(2)
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.channelKey || "")).toBe("2")

  harness.fixture = { channels: [], categoryCount: 1 }
  await page.evaluate(() => (document.querySelector('#tv-live-channels [data-role="update"]') as HTMLButtonElement).click())
  await expect(tvRows(page)).toHaveCount(0)
  await expect(page.locator('#tv-live-channels [data-role="channels-status"]')).toBeVisible()
  await expect(page.locator('#tv-live-channels [data-role="update"]')).toBeFocused()
})

test("TV: a list that was empty at mount fills in after an update", async ({ page }) => {
  const harness = await seed(page, "tv", { channels: [], categoryCount: 1 })
  await page.goto("/tv/live")
  await expect(page.locator('#tv-live-channels [data-role="update"]')).toBeVisible()
  await expect(page.locator('#tv-live-channels [data-role="channels-status"]')).toBeVisible()
  await settleWarmup(harness, page)

  harness.fixture = smallFixture(1)
  await page.locator('#tv-live-channels [data-role="update"]').click()
  await expect(tvRows(page)).toHaveCount(5)
  await expect(page.locator('#tv-live-channels [data-role="update"]')).toHaveAttribute("aria-busy", "false")
  await expect(page.locator('#tv-live-channels [data-role="channels-status"]')).toBeHidden()
})

test("TV: the update control is hidden when only local files are in view", async ({ page }) => {
  await seed(page, "tv", smallFixture(1), { localOnly: true })
  await page.goto("/tv/live")
  await expect(page.locator('#tv-live-channels [data-role="update"]')).toBeHidden()
})

async function runPerf(page: Page, ui: "classic" | "tv", source: "xtream" | "m3u", workers: number): Promise<void> {
  const harness = await seed(page, ui, largeFixture(1), { source })
  await page.goto(ui === "tv" ? "/tv/live" : "/livetv")
  const firstRow = ui === "tv" ? tvRows(page).first() : classicRows(page).first()
  await expect(firstRow).toBeVisible({ timeout: 60_000 })
  await settleWarmup(harness, page, source)

  const updateSelector = ui === "tv" ? '#tv-live-channels [data-role="update"]' : "#channel-update-btn"
  if (ui === "classic") await classicRows(page).first().locator('button[data-role="play"]').focus()
  harness.fixture = largeFixture(2)
  harness.liveDelayMs = 300
  await applyCpuThrottle(page)
  await startLongTaskRecording(page)
  await page.evaluate((selector) => (document.querySelector(selector) as HTMLButtonElement).click(), updateSelector)

  let navigated = 0
  const startedAt = Date.now()
  while (Date.now() - startedAt < 30_000) {
    const busy = await page.locator(updateSelector).getAttribute("aria-busy")
    if (busy !== "true" && navigated > 3) break
    await page.keyboard.press("ArrowDown")
    navigated++
    await page.waitForTimeout(40)
  }
  await expect(page.locator(".xt-toast")).toContainText("Channel list updated · 30,000 channels", { timeout: 60_000 })
  const report = await readLongTasks(page)
  console.log(`[perf ${ui} ${source}] long tasks: max=${Math.round(report.maxMs)}ms total=${Math.round(report.totalMs)}ms count=${report.count} [${report.durations.join(",")}] keypresses=${navigated}`)
  expect(navigated).toBeGreaterThan(3)
  const contention = workers > 1 ? 2.5 : 1
  expect(report.maxMs).toBeLessThan(Number(process.env.XT_LONG_TASK_BUDGET_MS || LONG_TASK_BUDGETS_MS[source] * contention))
}

for (const source of ["xtream", "m3u"] as const) {
  test(`perf (classic, ${source}): updating a 30k-channel list stays under the long-task budget`, async ({ page }, testInfo) => {
    test.setTimeout(180_000)
    await runPerf(page, "classic", source, testInfo.config.workers)
  })

  test(`perf (TV, ${source}): updating a 30k-channel list stays under the long-task budget`, async ({ page }, testInfo) => {
    test.setTimeout(180_000)
    await runPerf(page, "tv", source, testInfo.config.workers)
  })
}
