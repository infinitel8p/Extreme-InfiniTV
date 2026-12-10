import { navigate } from "astro:transitions/client"
import { MERGED_CHANGED_EVENT } from "@/scripts/lib/creds.js"
import { KINDS_CHANGED_EVENT } from "@/scripts/lib/entry-kinds.ts"

const KINDS_DIALOG_ID = "tv-kinds-dialog"

function remount(): void {
  navigate(location.pathname + location.search, { history: "replace" }).catch(() => location.reload())
}

export function remountOnMergedChange(): () => void {
  let deferredKindsDialog: HTMLDialogElement | null = null
  const onDeferredClose = (): void => {
    deferredKindsDialog = null
    remount()
  }
  const onKindsChanged = () => {
    const kindsDialog = document.getElementById(KINDS_DIALOG_ID) as HTMLDialogElement | null
    if (kindsDialog?.open) {
      if (deferredKindsDialog !== kindsDialog) {
        deferredKindsDialog = kindsDialog
        kindsDialog.addEventListener("close", onDeferredClose, { once: true })
      }
      return
    }
    remount()
  }
  document.addEventListener(MERGED_CHANGED_EVENT, remount)
  document.addEventListener(KINDS_CHANGED_EVENT, onKindsChanged)
  return () => {
    document.removeEventListener(MERGED_CHANGED_EVENT, remount)
    document.removeEventListener(KINDS_CHANGED_EVENT, onKindsChanged)
    deferredKindsDialog?.removeEventListener("close", onDeferredClose)
    deferredKindsDialog = null
  }
}
