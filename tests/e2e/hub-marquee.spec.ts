import { test, expect, type Page } from "@playwright/test"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const playlistText = readFileSync(join(here, "../visual/fixtures/playlist.m3u"), "utf8")

const POSTER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="#334"/></svg>`
const POSTER_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(POSTER_SVG).toString("base64")}`

async function mockProvider(page: Page) {
  await page.route("https://fixtures.invalid/**", (route) => {
    const url = route.request().url()
    if (url.includes("playlist.m3u")) {
      return route.fulfill({ status: 200, contentType: "audio/x-mpegurl", body: playlistText })
    }
    if (url.includes("epg.xml")) {
      return route.fulfill({ status: 200, contentType: "application/xml", body: '<?xml version="1.0"?><tv></tv>' })
    }
    return route.fulfill({ status: 404, contentType: "text/plain", body: "not found" })
  })
  await page.route("https://api.github.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
  )
}

async function seedState(page: Page, options: { tv?: boolean; marquee?: "0" | "1" | null }) {
  await page.context().addInitScript(
    (seed) => {
      try {
        if (seed.tv) localStorage.setItem("xt_ui_mode", "tv")
        else localStorage.setItem("xt_ui_mode", "desktop")
        localStorage.setItem("xt_receiver_boot", "0")
        localStorage.setItem("xt_locale", "en")
        localStorage.setItem("xt_theme", "dark")
        localStorage.setItem("xt_perf_mode", "1")
        localStorage.setItem("xt_last_seen_version", "99.0.0")
        if (seed.marquee !== null) localStorage.setItem("xt_hub_marquee", seed.marquee)
        localStorage.setItem(
          "xt_playlists",
          JSON.stringify({
            entries: [
              {
                _id: "fixture",
                type: "m3u",
                url: "https://fixtures.invalid/playlist.m3u",
                title: "Fixture TV",
                addedAt: 1,
                lastUsedAt: 1,
              },
            ],
            selectedId: "fixture",
          })
        )
      } catch {}
      try {
        sessionStorage.setItem("xt_splash_done", "1")
      } catch {}
    },
    { tv: options.tv ?? false, marquee: options.marquee ?? null }
  )
}

async function seedVodCache(page: Page) {
  await page.evaluate(async (poster) => {
    const movies = Array.from({ length: 6 }, (_, index) => ({
      id: 500 + index,
      name: `Fixture Movie ${index + 1}`,
      logo: poster,
      year: "2024",
      rating: "7.0",
      category: "Drama",
      added: 1700000000 - index,
      tmdb: null,
    }))
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("xt_cache", 4)
      request.onupgradeneeded = () => {
        const database = request.result
        const store = database.objectStoreNames.contains("entries")
          ? request.transaction!.objectStore("entries")
          : database.createObjectStore("entries")
        if (!store.indexNames.contains("fetchedAt")) store.createIndex("fetchedAt", "fetchedAt")
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("entries", "readwrite")
      tx.objectStore("entries").put(
        { data: movies, fetchedAt: Date.now(), ttl: 7 * 24 * 60 * 60 * 1000 },
        "xt_cache:fixture:vod"
      )
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  }, POSTER_DATA_URL)
}

async function openSeeded(page: Page, route: string) {
  await mockProvider(page)
  await page.goto(route)
  await seedVodCache(page)
  await page.goto(route)
}

test.describe("classic home banner", () => {
  test("shows the banner when the setting is unset", async ({ page }) => {
    await seedState(page, { marquee: null })
    await openSeeded(page, "/")
    await expect(page.locator("#hub-marquee")).toBeVisible({ timeout: 10_000 })
  })

  test("keeps the banner hidden when xt_hub_marquee=0", async ({ page }) => {
    await seedState(page, { marquee: "0" })
    await openSeeded(page, "/")
    await page.waitForLoadState("load")
    await page.waitForTimeout(2500)
    await expect(page.locator("#hub-marquee")).toBeHidden()
    expect(await page.locator("#hub-marquee").evaluate((el) => (el as HTMLElement).hidden)).toBe(true)
  })
})

test("classic settings toggle writes xt_hub_marquee", async ({ page }) => {
  await seedState(page, { marquee: null })
  await mockProvider(page)
  await page.goto("/settings")

  const group = page.locator("#settings-hub-marquee")
  const onButton = group.locator('[data-marquee="on"]')
  const offButton = group.locator('[data-marquee="off"]')
  await expect(onButton).toHaveAttribute("aria-pressed", "true")
  await expect(offButton).toHaveAttribute("aria-pressed", "false")

  await offButton.click()
  await expect(offButton).toHaveAttribute("aria-pressed", "true")
  await expect(onButton).toHaveAttribute("aria-pressed", "false")
  expect(await page.evaluate(() => localStorage.getItem("xt_hub_marquee"))).toBe("0")

  await onButton.click()
  await expect(onButton).toHaveAttribute("aria-pressed", "true")
  expect(await page.evaluate(() => localStorage.getItem("xt_hub_marquee"))).toBe("1")
})

test("TV home without the banner renders no hero and Right from the nav rail reaches the first rail card", async ({ page }) => {
  const consoleErrors: string[] = []
  page.on("pageerror", (error) => consoleErrors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource|net::ERR/.test(message.text())) {
      consoleErrors.push(message.text())
    }
  })

  await seedState(page, { tv: true, marquee: "0" })
  await openSeeded(page, "/tv")

  const railCards = page.locator('[data-tv-view-root] [data-focus-key]:not([data-focus-key="hero"])')
  await expect(railCards.first()).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('[data-focus-key="hero"]')).toHaveCount(0)
  await expect(page.locator("[data-tv-view-root] h1")).toHaveCount(0)
  const firstKey = await railCards.first().getAttribute("data-focus-key")
  await page.keyboard.press("ArrowRight")
  await expect
    .poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.focusKey ?? ""), {
      timeout: 5000,
    })
    .toBe(firstKey)
  expect(consoleErrors).toEqual([])
})
