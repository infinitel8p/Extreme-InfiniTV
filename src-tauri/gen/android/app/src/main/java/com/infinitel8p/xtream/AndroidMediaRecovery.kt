package com.infinitel8p.xtream

import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

/** Shared-file recovery never requests access to the whole storage. A SAF tree must be granted by the user. */
object AndroidMediaRecovery {
  private const val TAG = "AndroidMediaRecovery"
  private const val MAX_ENTRIES = 10000
  private const val MAX_DEPTH = 16
  private val videoExtensions = setOf("mp4", "mkv", "avi", "mov", "m4v", "webm", "ts", "m2ts", "mpg", "mpeg", "wmv", "flv", "3gp")
  private data class Entry(val uri: Uri, val name: String, val bytes: Long, val modified: Long, val folder: String)

  private fun entriesInTree(context: Context, tree: Uri): List<Entry> {
    require(tree.scheme == "content" && DocumentsContract.isTreeUri(tree)) { "Choose a download folder first." }
    val resolver = context.contentResolver
    val entries = mutableListOf<Entry>()
    val seen = mutableSetOf<String>()
    var visited = 0
    fun walk(parent: String, depth: Int) {
      if (depth > MAX_DEPTH || !seen.add(parent)) return
      val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
      val columns = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED)
      resolver.query(children, columns, null, null, null)?.use { cursor ->
        while (cursor.moveToNext()) {
          if (++visited > MAX_ENTRIES) throw IllegalStateException("Folder contains too many entries. Choose a smaller download folder.")
          val id = cursor.getString(0) ?: continue
          val name = cursor.getString(1) ?: continue
          if (cursor.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) {
            if (!name.startsWith(".")) walk(id, depth + 1)
          } else if (name.substringAfterLast('.', "").lowercase() in videoExtensions) {
            entries.add(Entry(DocumentsContract.buildDocumentUriUsingTree(tree, id), name, cursor.getLong(3), cursor.getLong(4), parent))
          }
        }
      } ?: throw IllegalStateException("Unable to read this folder. Select it again.")
    }
    walk(DocumentsContract.getTreeDocumentId(tree), 0)
    return entries
  }

  private fun defaultEntries(context: Context): List<Entry> {
    if (Build.VERSION.SDK_INT < 29) return emptyList()
    val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI
    val results = mutableListOf<Entry>()
    val columns = arrayOf(android.provider.BaseColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME,
      MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED, MediaStore.MediaColumns.RELATIVE_PATH)
    // Scoped storage may return no rows after reinstall. Never bypass it; the user can grant the folder instead.
    context.contentResolver.query(collection, columns,
      "${MediaStore.MediaColumns.RELATIVE_PATH} = ? AND ${MediaStore.MediaColumns.IS_PENDING} = 0",
      arrayOf("Download/Extreme InfiniTV/"), null)?.use { cursor ->
      while (cursor.moveToNext() && results.size < MAX_ENTRIES) {
        val name = cursor.getString(1) ?: continue
        if (name.substringAfterLast('.', "").lowercase() in videoExtensions) {
          results.add(Entry(ContentUris.withAppendedId(collection, cursor.getLong(0)), name, cursor.getLong(2), cursor.getLong(3) * 1000, cursor.getString(4) ?: ""))
        }
      }
    }
    return results
  }

  fun scan(context: Context, tree: String): JSONArray {
    val entries = if (tree.isBlank()) defaultEntries(context) else entriesInTree(context, Uri.parse(tree))
    val output = JSONArray()
    for (entry in entries) {
      if (entry.bytes <= 0 || entry.name.substringAfterLast('.', "").lowercase() !in videoExtensions) continue
      val accessible = try {
        context.contentResolver.openFileDescriptor(entry.uri, "r")?.use { true } ?: false
      } catch (_: Exception) { false }
      if (!accessible) continue
      val obj = JSONObject().put("uri", entry.uri.toString()).put("name", entry.name)
        .put("bytes", entry.bytes).put("modified", entry.modified).put("folder", entry.folder)
      output.put(obj)
    }
    return output
  }
}

/** Runs filesystem queries away from the WebView and delivers only a structured result. */
class AndroidMediaBridge(private val activity: MainActivity, private val hostedWebViewRef: () -> WebView?) {
  companion object { private val executor = Executors.newSingleThreadExecutor() }

  @JavascriptInterface
  fun scan(tree: String, requestId: String): Boolean {
    if (!requestId.matches(Regex("[a-zA-Z0-9_-]{1,100}"))) return false
    executor.execute {
      val payload = JSONObject().put("id", requestId)
      try {
        payload.put("files", AndroidMediaRecovery.scan(activity.applicationContext, tree))
      } catch (error: Exception) {
        Log.w("AndroidMediaRecovery", "Scan failed", error)
        payload.put("error", "Unable to read the download folder. Choose it again.")
      }
      val js = "document.dispatchEvent(new CustomEvent('xt:media-scan',{detail: " + payload.toString() + "}));"
      activity.runOnUiThread { hostedWebViewRef()?.evaluateJavascript(js, null) }
    }
    return true
  }
}
