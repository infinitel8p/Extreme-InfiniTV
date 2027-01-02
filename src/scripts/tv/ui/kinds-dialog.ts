import { t } from "@/scripts/lib/i18n"
import { getEntryById, setEntryKindEnabled } from "@/scripts/lib/creds.js"
import { CONTENT_KINDS, isKindEnabled, type ContentKind } from "@/scripts/lib/entry-kinds.ts"
import { attachDialogSpatialNav } from "@/scripts/lib/dialog-spatial-nav.ts"
import { ICON_X } from "@/scripts/lib/icons.js"

const KIND_LABEL_KEYS: Record<ContentKind, string> = {
  live: "nav.livetv",
  vod: "nav.movies",
  series: "nav.series",
}

export interface KindSwitchRow {
  el: HTMLButtonElement
  setChecked(checked: boolean): void
}

export function buildKindSwitchRow(kind: ContentKind, checked: boolean, onClick: () => void): KindSwitchRow {
  const button = document.createElement("button")
  button.type = "button"
  button.setAttribute("role", "switch")
  button.dataset.kind = kind
  button.dataset.focusKey = `kind:${kind}`
  button.className =
    "flex min-h-11 w-full items-center gap-4 rounded-2xl bg-surface-2 px-5 py-3 text-start outline-none transition-colors hover:bg-surface-3 tv-focus-inset"
  const track = document.createElement("span")
  track.setAttribute("aria-hidden", "true")
  track.className = "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors"
  const knob = document.createElement("span")
  knob.className = "inline-block size-5 rounded-full bg-white shadow transition-transform"
  track.appendChild(knob)
  const label = document.createElement("span")
  label.className = "text-sm font-medium text-fg"
  label.dataset.i18n = KIND_LABEL_KEYS[kind]
  label.textContent = t(KIND_LABEL_KEYS[kind])
  button.append(track, label)

  const setChecked = (next: boolean): void => {
    button.setAttribute("aria-checked", String(next))
    track.classList.toggle("bg-accent", next)
    track.classList.toggle("bg-surface-3", !next)
    knob.classList.toggle("translate-x-5", next)
    knob.classList.toggle("translate-x-0.5", !next)
  }
  setChecked(checked)
  button.addEventListener("click", onClick)
  return { el: button, setChecked }
}

let dialog: HTMLDialogElement | null = null

function ensureDialog(): HTMLDialogElement {
  if (dialog?.isConnected) return dialog
  const el = document.createElement("dialog")
  el.id = "tv-kinds-dialog"
  el.setAttribute("aria-labelledby", "tv-kinds-dialog-title")
  el.className =
    "m-auto w-[26rem] max-w-[90vw] max-h-[85vh] rounded-2xl border border-line bg-surface p-0 text-fg open:flex flex-col backdrop:bg-black/70"
  el.innerHTML = `
    <div class="shrink-0 flex items-center justify-between gap-4 border-b border-line px-5 py-4">
      <h2 id="tv-kinds-dialog-title" data-role="title" class="min-w-0 flex-1 truncate text-base font-semibold"></h2>
      <button type="button" data-role="close" class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-fg-3 outline-none tv-focus-inset hover:bg-surface-2 hover:text-fg" aria-label="${t("common.close")}">
        <span class="inline-flex text-base">${ICON_X}</span>
      </button>
    </div>
    <div class="flex flex-col gap-3 p-4">
      <p data-role="hint" class="text-xs text-fg-3 leading-relaxed"></p>
      <div data-role="rows" class="flex flex-col gap-2"></div>
      <p data-role="note" role="status" class="min-h-4 text-xs text-warn"></p>
    </div>
  `
  document.body.appendChild(el)
  el.querySelector('[data-role="close"]')?.addEventListener("click", () => el.close())
  el.addEventListener("click", (event) => {
    if (event.target === el) el.close()
  })
  attachDialogSpatialNav(el)
  dialog = el
  return el
}

export async function openKindsDialog(entryId: string, onChanged?: () => void | Promise<void>): Promise<void> {
  const entry = await getEntryById(entryId)
  if (!entry || entry.type !== "xtream") return
  const el = ensureDialog()
  el.querySelector<HTMLElement>('[data-role="title"]')!.textContent = `${t("kinds.content")} - ${entry.title}`
  el.querySelector<HTMLElement>('[data-role="hint"]')!.textContent = t("kinds.hint")
  const rowsEl = el.querySelector<HTMLElement>('[data-role="rows"]')!
  const noteEl = el.querySelector<HTMLElement>('[data-role="note"]')!
  noteEl.textContent = ""
  rowsEl.replaceChildren()
  const rows = new Map<ContentKind, KindSwitchRow>()
  for (const kind of CONTENT_KINDS) {
    const row = buildKindSwitchRow(kind, isKindEnabled(entry, kind), () => void toggle(kind))
    rows.set(kind, row)
    rowsEl.appendChild(row.el)
  }

  async function toggle(kind: ContentKind): Promise<void> {
    const row = rows.get(kind)
    if (row) row.el.disabled = true
    const current = await getEntryById(entryId)
    if (!current) {
      if (row) row.el.disabled = false
      return
    }
    const result = await setEntryKindEnabled(entryId, kind, !isKindEnabled(current, kind))
    if (row) row.el.disabled = false
    if (!result.ok) {
      if (result.reason === "last-kind") noteEl.textContent = t("kinds.lastOne")
      return
    }
    noteEl.textContent = ""
    const refreshed = await getEntryById(entryId)
    for (const [rowKind, row] of rows) row.setChecked(isKindEnabled(refreshed, rowKind))
    await onChanged?.()
  }

  if (typeof el.showModal === "function" && !el.open) el.showModal()
  rowsEl.querySelector<HTMLButtonElement>("button")?.focus()
}
