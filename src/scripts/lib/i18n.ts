// Tiny i18n runtime. English is the source of truth - any missing key in a
// non-English locale falls back to English so a half-finished translation
// still works in production.
//
// Locale JSONs live in `src/i18n/<locale>.json`. To add a new language, copy
// `en.json` to `<code>.json`, translate values, and register the loader in
// the `LOCALE_LOADERS` table below. See `docs/src/pages/translations.md`.

import enMessages from "@/i18n/en.json"

export type LocaleCode =
  | "en"
  | "es"
  | "de"
  | "fr"
  | "pt-BR"
  | "it"
  | "ru"
  | "zh"
  | "ja"
  | "tr"
  | "ar"
  | "ur"
  | "nl"
  | "hi"
  | "id"
  | "pl"

export type LocaleMessages = Record<string, string>

interface LocaleMeta {
  code: string
  name: string
  nativeName: string
}

const LOCALE_LOADERS: Record<LocaleCode, () => Promise<LocaleMessages>> = {
  en: async () => enMessages as unknown as LocaleMessages,
  es: async () => (await import("@/i18n/es.json")).default as unknown as LocaleMessages,
  de: async () => (await import("@/i18n/de.json")).default as unknown as LocaleMessages,
  fr: async () => (await import("@/i18n/fr.json")).default as unknown as LocaleMessages,
  "pt-BR": async () => (await import("@/i18n/pt-BR.json")).default as unknown as LocaleMessages,
  it: async () => (await import("@/i18n/it.json")).default as unknown as LocaleMessages,
  ru: async () => (await import("@/i18n/ru.json")).default as unknown as LocaleMessages,
  zh: async () => (await import("@/i18n/zh.json")).default as unknown as LocaleMessages,
  ja: async () => (await import("@/i18n/ja.json")).default as unknown as LocaleMessages,
  tr: async () => (await import("@/i18n/tr.json")).default as unknown as LocaleMessages,
  ar: async () => (await import("@/i18n/ar.json")).default as unknown as LocaleMessages,
  ur: async () => (await import("@/i18n/ur.json")).default as unknown as LocaleMessages,
  nl: async () => (await import("@/i18n/nl.json")).default as unknown as LocaleMessages,
  hi: async () => (await import("@/i18n/hi.json")).default as unknown as LocaleMessages,
  id: async () => (await import("@/i18n/id.json")).default as unknown as LocaleMessages,
  pl: async () => (await import("@/i18n/pl.json")).default as unknown as LocaleMessages,
}

const RTL_LOCALES: ReadonlySet<LocaleCode> = new Set(["ar", "ur"])

const LOCALE_META_FALLBACK: Record<LocaleCode, { name: string; nativeName: string }> = {
  en: { name: "English", nativeName: "English" },
  es: { name: "Spanish", nativeName: "Español" },
  de: { name: "German", nativeName: "Deutsch" },
  fr: { name: "French", nativeName: "Français" },
  "pt-BR": { name: "Portuguese (Brazil)", nativeName: "Português (Brasil)" },
  it: { name: "Italian", nativeName: "Italiano" },
  ru: { name: "Russian", nativeName: "Русский" },
  zh: { name: "Chinese (Simplified)", nativeName: "中文（简体）" },
  ja: { name: "Japanese", nativeName: "日本語" },
  tr: { name: "Turkish", nativeName: "Türkçe" },
  ar: { name: "Arabic", nativeName: "العربية" },
  ur: { name: "Urdu", nativeName: "اردو" },
  nl: { name: "Dutch", nativeName: "Nederlands" },
  hi: { name: "Hindi", nativeName: "हिन्दी" },
  id: { name: "Indonesian", nativeName: "Bahasa Indonesia" },
  pl: { name: "Polish", nativeName: "Polski" },
}

function isLocaleCode(code: string): code is LocaleCode {
  return code in LOCALE_LOADERS
}

const LOCALE_STORAGE_KEY = "xt_locale"
// Bumped from v2 to v3 in 1.6.0 to invalidate stale pre-paint caches
const LOCALE_MESSAGES_STORAGE_KEY = "xt_locale_messages_v3"
// Small pre-paint-only subset for TvLayout.astro's static nav markup, so its inline <head>
// script parses a handful of keys instead of the full locale blob. Keep this list in sync
// with the data-i18n / data-i18n-attr keys in TvLayout.astro that render before hydration.
const LOCALE_PREPAINT_STORAGE_KEY = "xt_locale_prepaint"
const PREPAINT_KEYS = [
  "sidebar.mainLabel",
  "nav.home",
  "nav.livetv",
  "nav.movies",
  "nav.series",
  "nav.search",
  "nav.downloads",
  "nav.settings",
  "tv.nav.playlist",
  "tv.nav.cast",
] as const
const LOCALE_CHANGED_EVENT = "xt:locale-changed"

const cache = new Map<string, LocaleMessages>()
cache.set("en", enMessages as unknown as LocaleMessages)

let activeCode = "en"
let activeMessages: LocaleMessages = enMessages as unknown as LocaleMessages

/**
 * Translate a key with optional `{name}` placeholders. Returns English when
 * the active locale lacks the key, and returns the key itself as a last
 * resort so missing strings stay visible (rather than rendering as empty).
 */
export function t(key: string, params?: Record<string, string | number>): string {
  const template =
    activeMessages[key] ??
    (enMessages as unknown as LocaleMessages)[key] ??
    key
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name]
    return value == null ? match : String(value)
  })
}

/** Picks `${baseKey}One`/`${baseKey}Other` by count (English-only plural rule; other locales share the same two keys). */
export function tCount(baseKey: string, count: number, params?: Record<string, string | number>): string {
  const suffix = count === 1 ? "One" : "Other"
  return t(`${baseKey}${suffix}`, { count, ...params })
}

export function getActiveLocale(): string {
  return activeCode
}

export function getAvailableLocales(): LocaleMeta[] {
  return (Object.keys(LOCALE_LOADERS) as LocaleCode[]).map((code) => {
    const fallback = LOCALE_META_FALLBACK[code]
    return {
      code,
      name: fallback?.name ?? code,
      nativeName: fallback?.nativeName ?? code,
    }
  })
}

function readPersistedLocale(): string | null {
  try {
    return typeof localStorage !== "undefined"
      ? localStorage.getItem(LOCALE_STORAGE_KEY)
      : null
  } catch {
    return null
  }
}

function writePersistedLocale(code: string | null): void {
  try {
    if (typeof localStorage === "undefined") return
    if (code) localStorage.setItem(LOCALE_STORAGE_KEY, code)
    else localStorage.removeItem(LOCALE_STORAGE_KEY)
  } catch {
    /* ignore quota / privacy-mode errors */
  }
}

// Build-time stamp from the layouts; a version compare replaces diffing ~150KB of JSON.
function getAppVersionStamp(): string | null {
  try {
    if (typeof document === "undefined") return null
    return document.querySelector('meta[name="x-app-version"]')?.getAttribute("content") || null
  } catch {
    return null
  }
}

function writeCachedMessages(
  code: string,
  messages: LocaleMessages,
  serializedMessages?: string
): void {
  try {
    if (typeof localStorage === "undefined") return
    if (code === "en") {
      localStorage.removeItem(LOCALE_MESSAGES_STORAGE_KEY)
      return
    }
    // Reuse the caller's stringified messages instead of re-serializing them
    const messagesJson = serializedMessages ?? JSON.stringify(messages)
    const appVersion = getAppVersionStamp()
    localStorage.setItem(
      LOCALE_MESSAGES_STORAGE_KEY,
      `{"code":${JSON.stringify(code)},"appVersion":${JSON.stringify(appVersion)},"messages":${messagesJson}}`
    )
  } catch {
    /* ignore quota / privacy-mode errors */
  }
}

function writePrepaintMessages(code: string, messages: LocaleMessages): void {
  try {
    if (typeof localStorage === "undefined") return
    if (code === "en") {
      localStorage.removeItem(LOCALE_PREPAINT_STORAGE_KEY)
      return
    }
    const subset: Record<string, string> = {}
    for (const key of PREPAINT_KEYS) {
      const value = messages[key]
      if (value != null) subset[key] = value
    }
    localStorage.setItem(
      LOCALE_PREPAINT_STORAGE_KEY,
      `{"code":${JSON.stringify(code)},"messages":${JSON.stringify(subset)}}`
    )
  } catch {
    /* ignore quota / privacy-mode errors */
  }
}

function readCachedMessages(): { code: LocaleCode; messages: LocaleMessages; appVersion: string | null } | null {
  try {
    if (typeof localStorage === "undefined") return null
    const raw = localStorage.getItem(LOCALE_MESSAGES_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (
      parsed &&
      typeof parsed.code === "string" &&
      isLocaleCode(parsed.code) &&
      parsed.messages &&
      typeof parsed.messages === "object"
    ) {
      return {
        code: parsed.code,
        messages: parsed.messages as LocaleMessages,
        appVersion: typeof parsed.appVersion === "string" ? parsed.appVersion : null,
      }
    }
  } catch {
    /* corrupt cache - bundled async loader will recover */
  }
  return null
}

// Lowercased BCP-47 tag -> canonical locale key, so mixed-case keys like
// "pt-BR" match a lowercased navigator tag ("pt-br") instead of falling
// through to English. Region-suffixed tags resolve via the base segment.
const LOWER_TO_LOCALE: Record<string, LocaleCode> = (() => {
  const map: Record<string, LocaleCode> = {}
  for (const code of Object.keys(LOCALE_LOADERS) as LocaleCode[]) {
    map[code.toLowerCase()] = code
  }
  return map
})()

function resolveNavigatorTag(tag: string): LocaleCode | null {
  if (!tag) return null
  const lower = tag.toLowerCase()
  if (LOWER_TO_LOCALE[lower]) return LOWER_TO_LOCALE[lower]
  const base = lower.split("-")[0]!
  return LOWER_TO_LOCALE[base] || null
}

function detectLocale(): LocaleCode {
  const persisted = readPersistedLocale()
  if (persisted && isLocaleCode(persisted)) return persisted
  if (typeof navigator === "undefined") return "en"
  for (const tag of navigator.languages || [navigator.language || ""]) {
    const resolved = resolveNavigatorTag(tag)
    if (resolved) return resolved
  }
  return "en"
}

export async function setLocale(input: string | null): Promise<void> {
  // null means "reset to auto-detect": clear the override first so detectLocale
  // picks from navigator.languages, then resolve and proceed with that.
  let code: LocaleCode
  if (input === null) {
    writePersistedLocale(null)
    code = detectLocale()
  } else {
    code = isLocaleCode(input) ? input : "en"
  }
  if (!cache.has(code)) {
    const loader = LOCALE_LOADERS[code]
    cache.set(code, await loader())
  }
  activeCode = code
  activeMessages = cache.get(code)!
  writeCachedMessages(code, activeMessages)
  writePrepaintMessages(code, activeMessages)
  const matchesAutoDetect = code === detectLocale() && !readPersistedLocale()
  writePersistedLocale(matchesAutoDetect ? null : code)
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("lang", code)
    document.documentElement.setAttribute("dir", RTL_LOCALES.has(code) ? "rtl" : "ltr")
    applyI18nDOM()
    document.dispatchEvent(new CustomEvent(LOCALE_CHANGED_EVENT, { detail: { code } }))
  }
}

/**
 * Replace text content of any `[data-i18n="key"]` element with the translated
 * string. Also handles `[data-i18n-html="key"]` (inserts raw HTML, for strings
 * that need inline tags like `<a>` or `<strong>`) and
 * `[data-i18n-attr="attrName:key;attrName:key"]` for attributes (aria-label,
 * title, placeholder). Astro pages render at build time so they ship the
 * English string baked in - this hook swaps the visible text after hydration
 * and on every locale change.
 *
 * Trust contract for `data-i18n-html`: locale JSON values are author-controlled
 * (committed to this repo by maintainers / translators reviewing PRs), not
 * end-user input, so `innerHTML =` is safe here. Translators must keep values
 * limited to plain text plus the inline markup needed for layout (e.g. `<a>`,
 * `<strong>`, `<br>`). Never accept locale data from a runtime source - if
 * that ever changes, replace this with a sanitizer.
 */
export function applyI18nDOM(root: ParentNode = document): void {
  if (typeof document === "undefined") return
  const selector = "[data-i18n], [data-i18n-html], [data-i18n-attr]"
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    const textKey = el.dataset.i18n
    if (textKey) el.textContent = t(textKey)
    const htmlKey = el.dataset.i18nHtml
    if (htmlKey) el.innerHTML = t(htmlKey)
    const attrSpec = el.dataset.i18nAttr
    if (attrSpec) {
      for (const pair of attrSpec.split(";")) {
        const [attr, key] = pair.split(":").map((part) => part.trim())
        if (attr && key) el.setAttribute(attr, t(key))
      }
    }
  }
}

let _initPromise: Promise<void> | null = null

// Locale + messages the in-memory cache was seeded from at boot (persisted
// storage snapshot). Kept around so the background refresh below can compare
// the bundled JSON against what was actually served, and only touch that one
// locale.
let seededLocaleCode: LocaleCode | null = null
let seededAppVersion: string | null = null

/** True when the cached locale should be reloaded from the bundle: a version mismatch, or no stamp recorded at all. */
export function shouldRefreshLocaleCache(seededVersion: string | null, currentVersion: string | null): boolean {
  if (!seededVersion || !currentVersion) return true
  return seededVersion !== currentVersion
}

// Initialise i18n at app boot
export function initI18n(): Promise<void> {
  if (!_initPromise) {
    const cached = readCachedMessages()
    if (cached && !cache.has(cached.code)) cache.set(cached.code, cached.messages)
    if (cached) {
      seededLocaleCode = cached.code
      seededAppVersion = cached.appVersion
    }
    const code = detectLocale()
    // setLocale can dispatch synchronously, so assign the promise first
    let settle!: (pending: Promise<void>) => void
    _initPromise = new Promise<void>((resolve) => { settle = resolve })
    settle(setLocale(code === "en" ? "en" : code).then(() => {
      // Fire-and-forget: refresh the persisted snapshot from the bundled JSON
      // so keys added by an app update reach users who already have a cached
      // translation blob (setLocale skips the loader once cache.has(code)).
      // Not awaited here so initI18n() keeps resolving right after the
      // initial setLocale - the cached strings are already on screen.
      void refreshSeededLocale()
    }))
  }
  return _initPromise
}

async function refreshSeededLocale(): Promise<void> {
  const code = seededLocaleCode
  if (!code || code === "en") return
  // Dev builds keep one version across edits, so they always refresh.
  if (!import.meta.env.DEV && !shouldRefreshLocaleCache(seededAppVersion, getAppVersionStamp())) return
  try {
    const fresh = await LOCALE_LOADERS[code]()
    // Always replace the in-memory entry so a later locale round-trip can't
    // resurrect the stale snapshot.
    cache.set(code, fresh)
    if (code === activeCode) {
      activeMessages = fresh
      writeCachedMessages(code, fresh)
      writePrepaintMessages(code, fresh)
      if (typeof document !== "undefined") {
        applyI18nDOM()
        document.dispatchEvent(new CustomEvent(LOCALE_CHANGED_EVENT, { detail: { code } }))
      }
    }
  } catch {
    /* keep the cached messages - the bundled loader will catch up next time */
  }
}

export const LOCALE_EVENT = LOCALE_CHANGED_EVENT
