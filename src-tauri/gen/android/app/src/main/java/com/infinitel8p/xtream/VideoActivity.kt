package com.infinitel8p.xtream

import android.app.PictureInPictureParams
import android.content.Intent
import android.content.SharedPreferences
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.util.Rational
import android.view.KeyEvent
import android.view.View
import android.view.ViewTreeObserver
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.SeekBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.session.MediaSession
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.DefaultTimeBar
import androidx.media3.ui.PlayerView
import androidx.media3.ui.SubtitleView
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * Native ExoPlayer-backed playback activity.
 *
 * Opt-in path (Settings: "Use native Android video player"). Launched from JS
 * via [AndroidVideoBridge] on [MainActivity]. Two modes:
 *
 *  - VOD: single URL, optional resume position, progress events every 5s.
 *  - Live: ordered channel list (`ChannelLite[]`), in-Activity D-pad-driven
 *    channel switching via [ChannelListAdapter] overlay.
 */
@UnstableApi
class VideoActivity : AppCompatActivity() {

  companion object {
    private const val TAG = "VideoActivity"

    const val EXTRA_MODE = "mode"           // "vod" | "live"
    const val EXTRA_CONTENT_KEY = "contentKey"
    const val EXTRA_URL = "url"
    const val EXTRA_UA = "ua"
    const val EXTRA_REFERER = "referer"
    const val EXTRA_DNS = "dns"
    const val EXTRA_TITLE = "title"
    const val EXTRA_POSTER = "posterUrl"
    const val EXTRA_START_MS = "startMs"
    const val EXTRA_AUDIO_LANG = "audioLang"
    const val EXTRA_SUB_LANG = "subLang"
    const val EXTRA_SUB_ENABLED = "subEnabled"
    const val EXTRA_SUBTITLES = "subtitles"
    const val EXTRA_INITIAL_CHANNEL_ID = "initialChannelId"
    const val EXTRA_TV_OVERSCAN_PERCENT = "tvOverscanPercent"
    const val EXTRA_TV_ACCENT = "tvAccentColor"

    const val MODE_VOD = "vod"
    const val MODE_LIVE = "live"

    private const val PROGRESS_INTERVAL_MS = 2_000L
    // DefaultTimeBar defaults to a 20-step key increment, so a 100-minute movie steps 5
    // minutes per D-pad press; pin a fixed 15s step instead.
    private const val TIME_BAR_KEY_INCREMENT_MS = 15_000L

    // media3 default rebuffer threshold (5s) is the black gap on channel switch.
    private const val LOAD_CONTROL_MIN_BUFFER_MS = 15_000
    private const val LOAD_CONTROL_MAX_BUFFER_MS = 50_000
    private const val LOAD_CONTROL_BUFFER_FOR_PLAYBACK_MS = 1_000
    private const val LOAD_CONTROL_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS = 1_500

    // Live retune: same-url backoff, then hop to the next backup url.
    private val LIVE_RETUNE_BACKOFF_MS = longArrayOf(1_000L, 2_000L, 4_000L)
    private const val LIVE_RETUNE_SAME_URL_MAX = 2
    private const val LIVE_RETUNE_TOTAL_MAX = 8
    private const val LIVE_RETUNE_STABLE_MS = 15_000L
    private val PROVIDER_REJECTION_STATUSES = setOf(401, 403, 407, 429, 458, 509)

    private const val PREF_PLAYER = "xt_native_player"
    private const val KEY_DISPLAY_MODE = "displayMode"

    // Dialog order; labels are index-matched.
    private val DISPLAY_MODES = intArrayOf(
      AspectRatioFrameLayout.RESIZE_MODE_FIT,
      AspectRatioFrameLayout.RESIZE_MODE_ZOOM,
      AspectRatioFrameLayout.RESIZE_MODE_FILL,
    )
    private val DISPLAY_MODE_LABELS = intArrayOf(
      R.string.xt_video_display_fit,
      R.string.xt_video_display_zoom,
      R.string.xt_video_display_stretch,
    )
    private val PLAYBACK_SPEEDS = floatArrayOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f)

    private val SUBTITLE_SIZES = arrayOf("small", "normal", "large", "xlarge", "huge")
    private val SUBTITLE_SIZE_FACTORS = floatArrayOf(0.8f, 1.0f, 1.3f, 1.6f, 2.0f)
    private val SUBTITLE_SIZE_LABELS = intArrayOf(
      R.string.xt_video_subtitle_size_small,
      R.string.xt_video_subtitle_size_normal,
      R.string.xt_video_subtitle_size_large,
      R.string.xt_video_subtitle_size_xlarge,
      R.string.xt_video_subtitle_size_huge,
    )

    private val SUBTITLE_DELAY_STEPS_MS = intArrayOf(-500, -250, -100, 100, 250, 500)
    private const val SUBTITLE_DELAY_DEBOUNCE_MS = 400L
    private const val SUBTITLE_FETCH_TIMEOUT_MS = 15_000
    private const val SUBTITLE_MAX_BYTES = 5 * 1024 * 1024
    private const val SUBTITLE_MAX_DELAY_MS = 60_000
    private const val SUBTITLE_CACHE_DIR = "subs"
  }

  private var playerView: PlayerView? = null
  private var channelOverlay: LinearLayout? = null
  private var channelListView: RecyclerView? = null

  private var controllerTitleView: TextView? = null
  private var timeBarRow: View? = null
  private var channelDownButton: View? = null
  private var channelUpButton: View? = null
  private var muteButton: ImageButton? = null
  private var volumeSeekBar: SeekBar? = null

  private var exoPlayer: ExoPlayer? = null
  private var mediaSession: MediaSession? = null

  private var mode: String = MODE_VOD
  private var contentKey: String = ""
  private var defaultUa: String = ""
  private var defaultReferer: String = ""
  private var defaultDns: String = ""
  private var initialTitle: String = ""
  private var posterUrl: String = ""
  private var resumeMs: Long = 0L
  private var audioLangPref: String = ""
  private var subLangPref: String = ""
  private var subEnabledPref: Boolean = false
  private var sideloadedSubtitles: List<MediaItem.SubtitleConfiguration> = emptyList()
  private var tvOverscanPercent: Int = 0
  private var accentColor: Int = 0
  private var displayMode: Int = AspectRatioFrameLayout.RESIZE_MODE_FIT

  private var subtitleDelayMs: Int = 0
  private val sideloadedSubtitleText = ConcurrentHashMap<String, String>()
  @Volatile private var subtitleFetchGeneration = 0
  private val subtitleDelayHandler = Handler(Looper.getMainLooper())
  private var subtitleDelayRunnable: Runnable? = null
  private var rebuildingSubtitles = false
  private val subtitleCacheDir by lazy { File(File(cacheDir, SUBTITLE_CACHE_DIR), UUID.randomUUID().toString()) }

  private var channels: List<ChannelLite> = emptyList()
  private var currentChannelIndex: Int = -1
  private var channelAdapter: ChannelListAdapter? = null

  // Per-switch rebuilds cost a fresh OkHttp client and a cold DNS cache.
  private var cachedMediaSourceFactory: MediaSource.Factory? = null
  private var cachedFactoryUa: String? = null
  private var cachedFactoryReferer: String? = null
  private var cachedFactoryDns: String? = null

  private data class SelectedTracks(
    val audioLang: String?,
    val audioLabel: String?,
    val subLang: String?,
    val subLabel: String?,
    val subOff: Boolean,
  )
  private var lastEmittedTracks: SelectedTracks? = null

  private var overlayVisible = false
  private var controllerVisible = false
  private var volumeAdjustActive = false
  private var releaseSuppressed = false
  private var finishedEmitted = false
  // Records an onPause()-initiated stop so onResume() resumes without overriding a viewer pause.
  private var resumePlaybackOnReturn = false

  private val retuneHandler = Handler(Looper.getMainLooper())
  private var retuneRunnable: Runnable? = null
  private var retuneSameUrlAttempts = 0
  private var retuneTotalAttempts = 0
  private var retuneCandidateIndex = 0
  private var retuneStableRunnable: Runnable? = null
  private var lastRetuneHttpStatus = 0

  private val progressHandler = Handler(Looper.getMainLooper())
  private val progressTick = object : Runnable {
    override fun run() {
      val player = exoPlayer
      if (player != null && player.isPlaying) emitProgress(player)
      progressHandler.postDelayed(this, PROGRESS_INTERVAL_MS)
    }
  }

  // durationMs is omitted while unknown: C.TIME_UNSET must not reach JS as a zero-length media.
  private fun emitProgress(player: Player) {
    val durationMs = player.duration
    EventQueue.append(
      this,
      "xt:android-native-progress",
      JSONObject().apply {
        put("contentKey", contentKey)
        put("positionMs", player.currentPosition.coerceAtLeast(0))
        if (durationMs != C.TIME_UNSET && durationMs > 0) put("durationMs", durationMs)
      }
    )
  }

  private fun selectedTrackFormat(tracks: Tracks, trackType: Int): Format? {
    val group = tracks.groups.firstOrNull { it.type == trackType && it.isSelected } ?: return null
    for (index in 0 until group.length) {
      if (group.isTrackSelected(index)) return group.getTrackFormat(index)
    }
    return null
  }

  private fun emitTracksIfChanged(tracks: Tracks) {
    val audioFormat = selectedTrackFormat(tracks, C.TRACK_TYPE_AUDIO)
    val subFormat = selectedTrackFormat(tracks, C.TRACK_TYPE_TEXT)
    val current = SelectedTracks(
      audioLang = audioFormat?.language,
      audioLabel = audioFormat?.label,
      subLang = subFormat?.language,
      subLabel = subFormat?.label,
      subOff = subFormat == null,
    )
    if (current == lastEmittedTracks) return
    lastEmittedTracks = current
    EventQueue.append(
      this,
      "xt:android-native-tracks",
      JSONObject().apply {
        put("contentKey", contentKey)
        current.audioLang?.let { put("audioLang", it) }
        current.audioLabel?.let { put("audioLabel", it) }
        current.subLang?.let { put("subLang", it) }
        current.subLabel?.let { put("subLabel", it) }
        put("subOff", current.subOff)
      }
    )
  }

  // ---------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(R.layout.activity_video)
    File(cacheDir, SUBTITLE_CACHE_DIR).deleteRecursively()
    applyImmersiveBars()

    playerView = findViewById(R.id.player_view)
    // A focused PlayerView swallows D-pad into media3's show-controller path and derails
    // focus search, so keys must fall through to onKeyDown.
    playerView?.isFocusable = false
    playerView?.isFocusableInTouchMode = false
    channelOverlay = findViewById(R.id.channel_list_overlay)
    channelListView = findViewById(R.id.channel_list)

    controllerTitleView = playerView?.findViewById(R.id.tv_controller_title)
    timeBarRow = playerView?.findViewById(R.id.tv_time_row)
    channelDownButton = playerView?.findViewById(R.id.tv_channel_down)
    channelUpButton = playerView?.findViewById(R.id.tv_channel_up)
    muteButton = playerView?.findViewById(R.id.tv_mute_button)
    volumeSeekBar = playerView?.findViewById(R.id.tv_volume_seekbar)
    playerView?.findViewById<DefaultTimeBar>(androidx.media3.ui.R.id.exo_progress)
      ?.setKeyTimeIncrement(TIME_BAR_KEY_INCREMENT_MS)
    setupCustomControls()
    applyDisplayMode(storedDisplayMode())

    // Rewire on every show so the chain never points through buttons the control view hid meanwhile;
    // requestFocus is a no-op in touch mode so phone users are unaffected.
    playerView?.setControllerVisibilityListener(PlayerView.ControllerVisibilityListener { visibility ->
      controllerVisible = visibility == View.VISIBLE
      if (controllerVisible) {
        wireControllerFocusChain(mode == MODE_LIVE)
        if (currentFocus == null && !overlayVisible) {
          playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_play_pause)?.requestFocus()
        }
      } else {
        setVolumeAdjustActive(false)
      }
    })

    // Keep the source-rect hint in sync with the player view so the PiP
    // transition animates from the visible video bounds.
    playerView?.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
      updatePictureInPictureParams(autoEnter = true)
    }

    NativePlayerControl.register(this)
    initializeFromIntent(intent)
  }

  private fun setupCustomControls() {
    channelDownButton?.setOnClickListener { switchChannelByDelta(-1) }
    channelUpButton?.setOnClickListener { switchChannelByDelta(+1) }
    muteButton?.setOnClickListener { applyVolume(ReceiverVolumeState.volume, !ReceiverVolumeState.muted) }
    volumeSeekBar?.setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
      override fun onProgressChanged(seekBar: SeekBar, progress: Int, fromUser: Boolean) {
        if (fromUser) applyVolume(progress / 100f, muted = false)
      }
      override fun onStartTrackingTouch(seekBar: SeekBar) {}
      override fun onStopTrackingTouch(seekBar: SeekBar) {}
    })
    volumeSeekBar?.setOnFocusChangeListener { _, hasFocus ->
      if (!hasFocus) setVolumeAdjustActive(false)
    }
    // OK toggles adjust mode; otherwise LEFT/RIGHT traverse so the slider does not trap horizontal focus.
    volumeSeekBar?.setOnKeyListener { seekBar, keyCode, event ->
      val pressed = event.action == KeyEvent.ACTION_DOWN
      when (keyCode) {
        KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
          if (pressed) setVolumeAdjustActive(!volumeAdjustActive)
          true
        }
        KeyEvent.KEYCODE_BACK -> {
          if (!volumeAdjustActive) return@setOnKeyListener false
          if (pressed) setVolumeAdjustActive(false)
          true
        }
        KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> {
          if (volumeAdjustActive) return@setOnKeyListener false
          if (pressed) {
            val direction = if (keyCode == KeyEvent.KEYCODE_DPAD_LEFT) View.FOCUS_LEFT else View.FOCUS_RIGHT
            seekBar.focusSearch(direction)?.requestFocus()
          }
          true
        }
        KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> {
          if (pressed) setVolumeAdjustActive(false)
          false
        }
        else -> false
      }
    }
    // Replaces media3's built-in settings popup: display mode is what a TV viewer reaches for,
    // and the tracks that popup would offer already have their own buttons in this row.
    playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_settings)?.setOnClickListener {
      showPlayerSettings()
    }
    updateVolumeControlsUi(ReceiverVolumeState.volume, ReceiverVolumeState.muted)
  }

  private fun storedDisplayMode(): Int {
    val stored = getSharedPreferences(PREF_PLAYER, 0).getInt(KEY_DISPLAY_MODE, DISPLAY_MODES[0])
    return if (DISPLAY_MODES.contains(stored)) stored else DISPLAY_MODES[0]
  }

  private fun applyDisplayMode(resizeMode: Int) {
    displayMode = resizeMode
    playerView?.resizeMode = resizeMode
    getSharedPreferences(PREF_PLAYER, 0).edit().putInt(KEY_DISPLAY_MODE, resizeMode).apply()
  }

  // Gear-button menu. Speed is VOD-only: a live edge has nowhere to run ahead to.
  private fun showPlayerSettings() {
    val actions = ArrayList<Pair<String, () -> Unit>>()
    actions.add(getString(R.string.xt_video_display_mode) to { showDisplayModeChooser() })
    if (mode == MODE_VOD) {
      actions.add(getString(R.string.xt_video_playback_speed) to { showPlaybackSpeedChooser() })
    }
    actions.add(getString(R.string.xt_video_subtitle_size) to { showSubtitleSizeChooser() })
    if (canShiftSubtitles()) {
      actions.add(getString(R.string.xt_video_subtitle_delay) to { showSubtitleDelayChooser() })
    }
    AlertDialog.Builder(this)
      .setTitle(R.string.xt_video_settings_title)
      .setItems(actions.map { it.first }.toTypedArray()) { _, which -> actions[which].second() }
      .show()
  }

  private fun canShiftSubtitles(): Boolean =
    mode == MODE_VOD &&
      sideloadedSubtitles.isNotEmpty() &&
      sideloadedSubtitleText.isNotEmpty() &&
      sideloadedSubtitles.all { it.mimeType == MimeTypes.APPLICATION_SUBRIP || it.mimeType == MimeTypes.TEXT_VTT }

  private fun applySubtitleScale(size: String) {
    val index = SUBTITLE_SIZES.indexOf(size).coerceAtLeast(0)
    playerView?.subtitleView?.setFractionalTextSize(
      SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * SUBTITLE_SIZE_FACTORS[index]
    )
  }

  private fun showSubtitleSizeChooser() {
    val labels = SUBTITLE_SIZE_LABELS.map { getString(it) }.toTypedArray()
    AlertDialog.Builder(this)
      .setTitle(R.string.xt_video_subtitle_size)
      .setSingleChoiceItems(labels, SUBTITLE_SIZES.indexOf(SubtitleScaleState.size).coerceAtLeast(0)) { dialog, which ->
        val size = SUBTITLE_SIZES[which]
        SubtitleScaleState.size = size
        applySubtitleScale(size)
        EventQueue.append(this, "xt:android-native-subtitle-scale", JSONObject().apply { put("size", size) })
        dialog.dismiss()
      }
      .setOnDismissListener { playerView?.showController() }
      .show()
  }

  private fun formatSubtitleDelay(delayMs: Int): String {
    val sign = if (delayMs > 0) "+" else ""
    return getString(R.string.xt_video_subtitle_delay_step, "$sign$delayMs")
  }

  private fun showSubtitleDelayChooser() {
    val labels = SUBTITLE_DELAY_STEPS_MS.map { formatSubtitleDelay(it) }.toMutableList()
    labels.add(getString(R.string.xt_video_reset))
    AlertDialog.Builder(this)
      .setTitle(getString(R.string.xt_video_subtitle_delay_title, formatSubtitleDelay(subtitleDelayMs)))
      .setItems(labels.toTypedArray()) { _, which ->
        if (which < SUBTITLE_DELAY_STEPS_MS.size) {
          applySubtitleDelay(SUBTITLE_DELAY_STEPS_MS[which])
        } else {
          applySubtitleDelay(-subtitleDelayMs)
        }
        showSubtitleDelayChooser()
      }
      .setOnCancelListener { playerView?.showController() }
      .show()
  }

  private fun applySubtitleDelay(deltaMs: Int) {
    subtitleDelayMs = (subtitleDelayMs + deltaMs).coerceIn(-SUBTITLE_MAX_DELAY_MS, SUBTITLE_MAX_DELAY_MS)
    subtitleDelayRunnable?.let { subtitleDelayHandler.removeCallbacks(it) }
    val runnable = Runnable { rebuildMediaItemWithSubtitleDelay() }
    subtitleDelayRunnable = runnable
    subtitleDelayHandler.postDelayed(runnable, SUBTITLE_DELAY_DEBOUNCE_MS)
  }

  private fun rebuildMediaItemWithSubtitleDelay() {
    val player = exoPlayer ?: return
    if (mode != MODE_VOD || sideloadedSubtitles.isEmpty()) return
    val delayMs = subtitleDelayMs
    val configurations = sideloadedSubtitles.map { original ->
      val url = original.uri.toString()
      val text = sideloadedSubtitleText[url]
      if (delayMs == 0 || text == null) return@map original
      try {
        val extension = if (original.mimeType == MimeTypes.TEXT_VTT) "vtt" else "srt"
        val directory = subtitleCacheDir.apply { mkdirs() }
        val shifted = File(directory, "${sha1Hex(url)}_$delayMs.$extension")
        shifted.writeText(SubtitleTimeShift.shift(text, delayMs, original.mimeType))
        MediaItem.SubtitleConfiguration.Builder(Uri.fromFile(shifted))
          .setMimeType(original.mimeType)
          .setLanguage(original.language)
          .setLabel(original.label)
          .setSelectionFlags(original.selectionFlags)
          .build()
      } catch (error: Throwable) {
        Log.w(TAG, "subtitle shift failed: $error")
        original
      }
    }
    val item = buildMediaItem(intent.getStringExtra(EXTRA_URL) ?: "", initialTitle, posterUrl, configurations)
    val wasPlaying = player.playWhenReady
    val selectedLanguage = selectedTrackFormat(player.currentTracks, C.TRACK_TYPE_TEXT)?.language
    rebuildingSubtitles = true
    player.setMediaItem(item, player.currentPosition.coerceAtLeast(0))
    if (selectedLanguage != null) {
      player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
        .setPreferredTextLanguage(selectedLanguage)
        .build()
    }
    player.prepare()
    player.playWhenReady = wasPlaying
  }

  private fun sha1Hex(value: String): String =
    MessageDigest.getInstance("SHA-1").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

  private fun fetchSideloadedSubtitleText() {
    sideloadedSubtitleText.clear()
    if (mode != MODE_VOD || sideloadedSubtitles.isEmpty()) return
    val generation = ++subtitleFetchGeneration
    val urls = sideloadedSubtitles.map { it.uri.toString() }
    val ua = defaultUa
    val referer = defaultReferer
    thread(name = "xt-subtitle-fetch") {
      for (url in urls) {
        if (generation != subtitleFetchGeneration) return@thread
        val text = readSubtitleText(url, ua, referer) ?: continue
        if (generation == subtitleFetchGeneration) sideloadedSubtitleText[url] = text
      }
    }
  }

  private fun readBounded(stream: InputStream): String? {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
      val read = stream.read(buffer)
      if (read < 0) break
      output.write(buffer, 0, read)
      if (output.size() > SUBTITLE_MAX_BYTES) return null
    }
    return output.toString(Charsets.UTF_8.name())
  }

  private fun readSubtitleText(url: String, ua: String, referer: String): String? = try {
    val scheme = Uri.parse(url).scheme?.lowercase()
    if (scheme == "http" || scheme == "https") {
      val connection = URL(url).openConnection() as HttpURLConnection
      connection.connectTimeout = SUBTITLE_FETCH_TIMEOUT_MS
      connection.readTimeout = SUBTITLE_FETCH_TIMEOUT_MS
      connection.instanceFollowRedirects = true
      if (ua.isNotBlank()) connection.setRequestProperty("User-Agent", ua)
      if (referer.isNotBlank()) connection.setRequestProperty("Referer", referer)
      try {
        connection.inputStream.use { readBounded(it) }
      } finally {
        connection.disconnect()
      }
    } else {
      contentResolver.openInputStream(Uri.parse(url))?.use { readBounded(it) }
    }
  } catch (error: Throwable) {
    Log.w(TAG, "subtitle fetch failed: $error")
    null
  }

  private fun showDisplayModeChooser() {
    val labels = DISPLAY_MODE_LABELS.map { getString(it) }.toTypedArray()
    AlertDialog.Builder(this)
      .setTitle(R.string.xt_video_display_mode)
      .setSingleChoiceItems(labels, DISPLAY_MODES.indexOf(displayMode).coerceAtLeast(0)) { dialog, which ->
        applyDisplayMode(DISPLAY_MODES[which])
        dialog.dismiss()
      }
      .setOnDismissListener { playerView?.showController() }
      .show()
  }

  private fun showPlaybackSpeedChooser() {
    val player = exoPlayer ?: return
    val current = player.playbackParameters.speed
    val labels = PLAYBACK_SPEEDS.map { speed ->
      if (speed == 1f) getString(R.string.xt_video_speed_normal) else "${speed}x"
    }.toTypedArray()
    AlertDialog.Builder(this)
      .setTitle(R.string.xt_video_playback_speed)
      .setSingleChoiceItems(labels, PLAYBACK_SPEEDS.indexOfFirst { kotlin.math.abs(it - current) < 0.01f }) { dialog, which ->
        player.setPlaybackSpeed(PLAYBACK_SPEEDS[which])
        dialog.dismiss()
      }
      .setOnDismissListener { playerView?.showController() }
      .show()
  }

  private fun setVolumeAdjustActive(active: Boolean) {
    volumeAdjustActive = active
    volumeSeekBar?.isSelected = active
  }

  // singleTop delivery for a repeat launchVod/launchLive while this activity is on top.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    progressHandler.removeCallbacks(progressTick)
    cancelLiveRetune()
    hideChannelOverlay()
    releasePlayer()
    finishedEmitted = false
    NativePlayerControl.register(this)
    initializeFromIntent(intent)
    progressHandler.postDelayed(progressTick, PROGRESS_INTERVAL_MS)
  }

  private fun updateControllerTitle(title: String) {
    controllerTitleView?.text = title
  }

  private fun initializeFromIntent(intent: Intent) {
    mode = intent.getStringExtra(EXTRA_MODE) ?: MODE_VOD
    val newContentKey = intent.getStringExtra(EXTRA_CONTENT_KEY) ?: ""
    subtitleDelayMs = 0
    subtitleDelayRunnable?.let { subtitleDelayHandler.removeCallbacks(it) }
    subtitleDelayRunnable = null
    contentKey = newContentKey
    defaultUa = intent.getStringExtra(EXTRA_UA) ?: ""
    defaultReferer = intent.getStringExtra(EXTRA_REFERER) ?: ""
    defaultDns = intent.getStringExtra(EXTRA_DNS) ?: ""
    initialTitle = intent.getStringExtra(EXTRA_TITLE) ?: ""
    posterUrl = intent.getStringExtra(EXTRA_POSTER) ?: ""
    resumeMs = intent.getLongExtra(EXTRA_START_MS, 0L)
    audioLangPref = intent.getStringExtra(EXTRA_AUDIO_LANG) ?: ""
    subLangPref = intent.getStringExtra(EXTRA_SUB_LANG) ?: ""
    subEnabledPref = intent.getBooleanExtra(EXTRA_SUB_ENABLED, false)
    sideloadedSubtitles = parseSideloadedSubtitles(intent.getStringExtra(EXTRA_SUBTITLES))
    applyTvOverscanPadding(intent.getIntExtra(EXTRA_TV_OVERSCAN_PERCENT, 0))
    accentColor = intent.getIntExtra(EXTRA_TV_ACCENT, 0)
    applyAccentColor()
    updateControllerTitle(initialTitle)

    if (mode == MODE_LIVE) {
      cancelLiveRetune()
      retuneSameUrlAttempts = 0
      retuneTotalAttempts = 0
      retuneCandidateIndex = 0
      val json = NativePlayerPayload.takeChannels() ?: "[]"
      channels = ChannelLite.parseList(json)
      // A non-empty payload that parsed to zero channels means ChannelLite.parseList's own
      // catch swallowed a malformed JSON blob - surface it instead of silently starting
      // native playback with an empty channel list.
      if (channels.isEmpty() && json != "[]") {
        Log.w(TAG, "channel list parse yielded zero channels for a non-empty payload")
        EventQueue.append(
          this,
          "xt:android-native-error",
          JSONObject().apply {
            put("contentKey", contentKey)
            put("code", "CHANNEL_LIST_PARSE_FAILED")
            put("message", "native channel list parse failed or was empty")
          }
        )
        finish()
        return
      }
      val initialId = intent.getStringExtra(EXTRA_INITIAL_CHANNEL_ID)
      currentChannelIndex = channels.indexOfFirst { it.id == initialId }
        .takeIf { it >= 0 } ?: 0
      setupChannelList()
    } else {
      channels = emptyList()
      currentChannelIndex = -1
      channelAdapter = null
      channelOverlay?.visibility = View.GONE
    }

    updateControllerForMode()
    initializePlayer()
  }

  // Live has no timeline (hide the time bar); VOD has no channel list (hide the flip buttons).
  private fun updateControllerForMode() {
    val isLive = mode == MODE_LIVE
    timeBarRow?.visibility = if (isLive) View.GONE else View.VISIBLE
    channelDownButton?.visibility = if (isLive) View.VISIBLE else View.GONE
    channelUpButton?.visibility = if (isLive) View.VISIBLE else View.GONE
    wireControllerFocusChain(isLive)
  }

  // Explicit D-pad focus ring since the two modes show a different set of rows.
  private fun wireControllerFocusChain(isLive: Boolean) {
    val rewind = playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_rew)
    val playPause = playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_play_pause)
    val forward = playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_ffwd)
    val progress = playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_progress)
      ?.takeIf { !isLive }
    val subtitle = playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_subtitle)
      ?.also { it.isFocusable = true }
    val audioTrack = playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_audio_track)
      ?.also { it.isFocusable = true }
    val settings = playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_settings)
      ?.also { it.isFocusable = true }
    val mute = muteButton
    val volume = volumeSeekBar
    val channelDown = channelDownButton
    val channelUp = channelUpButton

    // Bottom row (transport), left to right; hidden or disabled members are skipped (e.g. rew/ffwd
    // disabled on live) so the chain still connects across them.
    val transportRow = listOfNotNull(
      channelDown?.takeIf { isLive },
      rewind,
      playPause,
      forward,
      channelUp?.takeIf { isLive },
    ).filter { it.visibility == View.VISIBLE && it.isEnabled }
    for (index in transportRow.indices) {
      val current = transportRow[index]
      current.nextFocusLeftId = transportRow.getOrElse(index - 1) { current }.id
      current.nextFocusRightId = transportRow.getOrElse(index + 1) { current }.id
    }

    // Volume row: hidden or disabled members are skipped so the chain still connects across them.
    val volumeRow = listOfNotNull(mute, volume, subtitle, audioTrack, settings)
      .filter { it.visibility == View.VISIBLE && it.isEnabled }
    for (index in volumeRow.indices) {
      val current = volumeRow[index]
      current.nextFocusLeftId = volumeRow.getOrElse(index - 1) { current }.id
      current.nextFocusRightId = volumeRow.getOrElse(index + 1) { current }.id
    }

    // The volume row never escapes upward; down goes to the time bar (VOD) or transport row (live).
    val belowVolumeRow = progress ?: playPause
    volumeRow.forEach {
      it.nextFocusUpId = it.id
      it.nextFocusDownId = belowVolumeRow?.id ?: it.id
    }

    // Up entry into the transport row: from the time bar in VOD, straight from the volume row in live.
    val aboveTransport = progress ?: volume ?: mute
    transportRow.forEach { it.nextFocusUpId = aboveTransport?.id ?: it.id }

    // DefaultTimeBar can swallow DPAD_UP outright; force the escape to the volume row.
    progress?.let { timeBar ->
      timeBar.nextFocusUpId = volume?.id ?: mute?.id ?: timeBar.id
      timeBar.nextFocusDownId = playPause?.id ?: timeBar.id
      timeBar.setOnKeyListener { _, keyCode, event ->
        if (keyCode == KeyEvent.KEYCODE_DPAD_UP && event.action == KeyEvent.ACTION_DOWN) {
          (volume ?: mute)?.requestFocus()
          true
        } else {
          false
        }
      }
    }
  }

  override fun onStart() {
    super.onStart()
    if (exoPlayer == null) initializePlayer()
  }

  override fun onResume() {
    super.onResume()
    progressHandler.removeCallbacks(progressTick)
    progressHandler.postDelayed(progressTick, PROGRESS_INTERVAL_MS)
    // A transient background (overlay, CEC, assistant) would otherwise leave a cast paused for good.
    if (resumePlaybackOnReturn) {
      resumePlaybackOnReturn = false
      exoPlayer?.playWhenReady = true
    }
  }

  override fun onPause() {
    super.onPause()
    progressHandler.removeCallbacks(progressTick)
    cancelLiveRetune()
    // Keep playing if we're transitioning into PiP. Android pauses the
    // Activity briefly during the PiP transition; we only really stop in
    // onStop().
    if (!isInPictureInPictureMode) {
      resumePlaybackOnReturn = exoPlayer?.playWhenReady == true
      exoPlayer?.playWhenReady = false
    }
  }

  override fun onStop() {
    super.onStop()
    cancelLiveRetune()
    if (!releaseSuppressed && !isInPictureInPictureMode) {
      releasePlayer()
    }
  }

  override fun onDestroy() {
    progressHandler.removeCallbacks(progressTick)
    cancelLiveRetune()
    subtitleDelayRunnable?.let { subtitleDelayHandler.removeCallbacks(it) }
    subtitleFetchGeneration++
    subtitleDelayMs = 0
    subtitleCacheDir.deleteRecursively()
    NativePlayerControl.unregister(this)
    releasePlayer()
    if (!finishedEmitted) {
      EventQueue.append(
        this,
        "xt:android-native-finished",
        JSONObject().apply {
          put("contentKey", contentKey)
          put("mode", mode)
          if (mode == MODE_LIVE) {
            val finalChannel = channels.getOrNull(currentChannelIndex)
            if (finalChannel != null) put("finalChannelId", finalChannel.id)
          }
        }
      )
    }
    super.onDestroy()
  }

  override fun onUserLeaveHint() {
    super.onUserLeaveHint()
    // Pre-API-31 path. On API 31+ Android handles this via setAutoEnterEnabled.
    if (Build.VERSION.SDK_INT in Build.VERSION_CODES.O..Build.VERSION_CODES.R) {
      enterPipNow()
    }
  }

  // windowFullscreen alone is ignored by HyperOS; hide at runtime as well.
  private fun applyImmersiveBars() {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    controller.hide(WindowInsetsCompat.Type.systemBars())
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) applyImmersiveBars()
  }

  // ---------------------------------------------------------------------
  // Player setup
  // ---------------------------------------------------------------------

  private fun initializePlayer() {
    val view = playerView ?: return
    val loadControl = DefaultLoadControl.Builder()
      .setBufferDurationsMs(
        LOAD_CONTROL_MIN_BUFFER_MS,
        LOAD_CONTROL_MAX_BUFFER_MS,
        LOAD_CONTROL_BUFFER_FOR_PLAYBACK_MS,
        LOAD_CONTROL_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS,
      )
      .setPrioritizeTimeOverSizeThresholds(true)
      .build()
    val player = ExoPlayer.Builder(this)
      .setMediaSourceFactory(mediaSourceFactoryFor(defaultUa, defaultReferer, defaultDns))
      .setLoadControl(loadControl)
      .build()
    exoPlayer = player
    view.player = player
    lastEmittedTracks = null
    applySubtitleScale(SubtitleScaleState.size)

    // VOD restores the remembered audio/subtitle choice; subs stay off unless a prior pick
    // enabled them. The controller's CC dialog can still override live.
    val paramsBuilder = player.trackSelectionParameters.buildUpon()
    if (mode == MODE_VOD) {
      if (audioLangPref.isNotEmpty()) paramsBuilder.setPreferredAudioLanguage(audioLangPref)
      if (sideloadedSubtitles.isNotEmpty()) {
        paramsBuilder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
        sideloadedSubtitles.first().language?.let { paramsBuilder.setPreferredTextLanguage(it) }
      } else if (subEnabledPref) {
        paramsBuilder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
        if (subLangPref.isNotEmpty()) paramsBuilder.setPreferredTextLanguage(subLangPref)
      } else {
        paramsBuilder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
      }
    } else {
      paramsBuilder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
    }
    player.trackSelectionParameters = paramsBuilder.build()

    player.addListener(object : Player.Listener {
      override fun onPlayerError(error: PlaybackException) {
        val httpStatus = httpStatusOf(error)
        if (mode == MODE_LIVE) {
          val liveContentKey = channels.getOrNull(currentChannelIndex)?.id?.let { "live:$it" } ?: contentKey
          Log.e(TAG, "playback error ($liveContentKey): ${error.errorCodeName} http=$httpStatus", error)
          scheduleLiveRetune(httpStatus, error.errorCodeName)
          return
        }
        Log.e(TAG, "playback error: ${error.errorCodeName} http=$httpStatus", error)
        EventQueue.append(
          this@VideoActivity,
          "xt:android-native-error",
          JSONObject().apply {
            put("contentKey", contentKey)
            put("code", error.errorCodeName)
            put("message", error.message ?: "")
            if (httpStatus > 0) put("httpStatus", httpStatus)
          }
        )
      }

      override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        updateKeepScreenOn(player)
        // playWhenReady, not isPlaying: a buffer stall must not surface to the sender as a pause.
        EventQueue.append(
          this@VideoActivity,
          "xt:android-native-play-state",
          JSONObject().apply {
            put("contentKey", contentKey)
            put("playing", playWhenReady)
            put("positionMs", player.currentPosition.coerceAtLeast(0))
          }
        )
      }

      // Re-wire after the control view hides trackless buttons, so the chain never points through a GONE view.
      override fun onTracksChanged(tracks: Tracks) {
        playerView?.post { wireControllerFocusChain(mode == MODE_LIVE) }
        if (mode == MODE_VOD && !rebuildingSubtitles) emitTracksIfChanged(tracks)
      }

      override fun onPlaybackStateChanged(state: Int) {
        updateKeepScreenOn(player)
        // STATE_READY knows the timeline; ticks only fire while playing, so report it right away.
        if (state == Player.STATE_READY) rebuildingSubtitles = false
        if (state == Player.STATE_READY && mode == MODE_VOD) emitProgress(player)
        if (state == Player.STATE_READY && mode == MODE_LIVE && player.playWhenReady) {
          scheduleLiveRetuneStableCheck()
        }
        // Provider closed the stream (e.g. connection slot taken elsewhere); mpegts/HLS end
        // without a PlaybackException, so STATE_ENDED is the only signal we get here.
        if (state == Player.STATE_ENDED && mode == MODE_LIVE) {
          scheduleLiveRetune(httpStatus = 0, reason = "ended")
        }
        if (state == Player.STATE_ENDED && mode == MODE_VOD) {
          finishedEmitted = true
          EventQueue.append(
            this@VideoActivity,
            "xt:android-native-finished",
            JSONObject().apply {
              put("contentKey", contentKey)
              put("mode", mode)
              put("completed", true)
              put("finalPosMs", player.currentPosition)
            }
          )
          finish()
        }
      }
    })

    when (mode) {
      MODE_VOD -> {
        val item = buildMediaItem(
          intent.getStringExtra(EXTRA_URL) ?: "", initialTitle, posterUrl, sideloadedSubtitles,
        )
        player.setMediaItem(item, resumeMs)
        player.prepare()
        player.playWhenReady = true
        fetchSideloadedSubtitleText()
      }
      MODE_LIVE -> {
        val channel = channels.getOrNull(currentChannelIndex) ?: return
        if (!loadChannel(channel, fireEvent = false)) {
          finish()
          return
        }
      }
    }

    setupMediaSession(player)
    updateKeepScreenOn(player)
    updatePictureInPictureParams(autoEnter = true)
    applyVolume(ReceiverVolumeState.volume, ReceiverVolumeState.muted)
  }

  private fun updateKeepScreenOn(player: Player) {
    val active = player.playWhenReady &&
      player.playbackState != Player.STATE_IDLE &&
      player.playbackState != Player.STATE_ENDED
    if (active) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  // Digs the HTTP status out of Media3's cause chain; 0 when there was none.
  private fun httpStatusOf(error: Throwable?): Int {
    var cause: Throwable? = error
    var depth = 0
    while (depth < 8) {
      val current = cause ?: return 0
      if (current is HttpDataSource.InvalidResponseCodeException) return current.responseCode
      cause = current.cause
      depth++
    }
    return 0
  }

  private fun mediaSourceFactoryFor(ua: String, referer: String, dns: String): MediaSource.Factory {
    val cached = cachedMediaSourceFactory
    if (cached != null && cachedFactoryUa == ua && cachedFactoryReferer == referer && cachedFactoryDns == dns) {
      return cached
    }
    val factory = buildMediaSourceFactory(ua, referer, dns)
    cachedMediaSourceFactory = factory
    cachedFactoryUa = ua
    cachedFactoryReferer = referer
    cachedFactoryDns = dns
    return factory
  }

  private fun buildMediaSourceFactory(ua: String, referer: String, dns: String): MediaSource.Factory {
    val dataSourceFactory: DataSource.Factory = if (dns.isBlank()) {
      val httpFactory = DefaultHttpDataSource.Factory()
        .setAllowCrossProtocolRedirects(true)
      if (ua.isNotBlank()) httpFactory.setUserAgent(ua)
      if (referer.isNotBlank()) httpFactory.setDefaultRequestProperties(mapOf("Referer" to referer))
      httpFactory
    } else {
      // OkHttp follows cross-protocol redirects by default, matching DefaultHttpDataSource above.
      val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .dns(CustomDns.build(dns))
        .build()
      val okHttpFactory = OkHttpDataSource.Factory(client)
      if (ua.isNotBlank()) okHttpFactory.setUserAgent(ua)
      if (referer.isNotBlank()) okHttpFactory.setDefaultRequestProperties(mapOf("Referer" to referer))
      okHttpFactory
    }
    // Use the existing HTTP factory (including custom DNS, UA and Referer) for
    // network media, but route content:// and file:// to Media3's local sources.
    // Android shared downloads and SAF documents are not HTTP URLs.
    return DefaultMediaSourceFactory(this)
      .setDataSourceFactory(DefaultDataSource.Factory(this, dataSourceFactory))
  }

  private fun parseSideloadedSubtitles(json: String?): List<MediaItem.SubtitleConfiguration> {
    if (json.isNullOrBlank()) return emptyList()
    return try {
      val array = JSONArray(json)
      val out = ArrayList<MediaItem.SubtitleConfiguration>()
      for (i in 0 until array.length()) {
        val entry = array.optJSONObject(i) ?: continue
        val subUrl = entry.optString("url")
        if (subUrl.isBlank()) continue
        val language = entry.optString("language").ifBlank { null }
        val label = entry.optString("label").ifBlank { null }
        val mime = entry.optString("mime").ifBlank { MimeTypes.APPLICATION_SUBRIP }
        out.add(
          MediaItem.SubtitleConfiguration.Builder(Uri.parse(subUrl))
            .setMimeType(mime)
            .setLanguage(language)
            .setLabel(label)
            .setSelectionFlags(0)
            .build(),
        )
      }
      out
    } catch (_: Throwable) {
      emptyList()
    }
  }

  private fun buildMediaItem(
    url: String,
    title: String,
    poster: String,
    subtitles: List<MediaItem.SubtitleConfiguration> = emptyList(),
  ): MediaItem {
    val builder = MediaItem.Builder().setUri(url)
    if (subtitles.isNotEmpty()) builder.setSubtitleConfigurations(subtitles)
    val metaBuilder = MediaMetadata.Builder()
      .setTitle(title.ifBlank { null })
    if (poster.isNotBlank()) {
      try { metaBuilder.setArtworkUri(android.net.Uri.parse(poster)) } catch (_: Throwable) {}
    }
    builder.setMediaMetadata(metaBuilder.build())
    // Mime hint routes DefaultMediaSourceFactory to the right extractor.
    val lower = url.lowercase()
    if (lower.contains(".m3u8")) builder.setMimeType(MimeTypes.APPLICATION_M3U8)
    else if (lower.contains(".mpd")) builder.setMimeType(MimeTypes.APPLICATION_MPD)
    return builder.build()
  }

  private fun setupMediaSession(player: ExoPlayer) {
    try {
      mediaSession = MediaSession.Builder(this, player).build()
    } catch (error: Throwable) {
      Log.w(TAG, "MediaSession.Builder failed: $error")
    }
  }

  private fun releasePlayer() {
    mediaSession?.release()
    mediaSession = null
    exoPlayer?.release()
    exoPlayer = null
    playerView?.player = null
  }

  // ---------------------------------------------------------------------
  // Remote control, called from NativePlayerControl (TV receiver mode).
  // ---------------------------------------------------------------------

  fun applyPlayWhenReady(playing: Boolean) {
    exoPlayer?.playWhenReady = playing
  }

  fun applySeekToMs(positionMs: Long) {
    if (mode != MODE_VOD) return
    exoPlayer?.seekTo(positionMs)
  }

  fun applyVolume(level: Float, muted: Boolean) {
    val clampedLevel = level.coerceIn(0f, 1f)
    exoPlayer?.volume = if (muted) 0f else clampedLevel
    ReceiverVolumeState.volume = clampedLevel
    ReceiverVolumeState.muted = muted
    updateVolumeControlsUi(clampedLevel, muted)
    EventQueue.append(
      this,
      "xt:android-native-volume",
      JSONObject().apply {
        put("contentKey", contentKey)
        put("volume", clampedLevel)
        put("muted", muted)
      }
    )
  }

  // Single UI update path for both the on-screen controls and remote-driven volume changes.
  private fun updateVolumeControlsUi(level: Float, muted: Boolean) {
    val progress = (level * 100).roundToInt().coerceIn(0, 100)
    volumeSeekBar?.let { if (it.progress != progress) it.progress = progress }
    val isMuted = muted || level <= 0f
    muteButton?.setImageResource(if (isMuted) R.drawable.ic_video_volume_mute else R.drawable.ic_video_volume)
    muteButton?.contentDescription = getString(
      if (isMuted) R.string.xt_video_unmute_description else R.string.xt_video_mute_description
    )
  }

  // ---------------------------------------------------------------------
  // Channel list (Live TV only)
  // ---------------------------------------------------------------------

  private fun setupChannelList() {
    val list = channelListView ?: return
    val adapter = ChannelListAdapter(channels, currentChannelIndex, accentColor.takeIf { it != 0 }) { index ->
      switchChannelByIndex(index)
      hideChannelOverlay()
    }
    channelAdapter = adapter
    list.layoutManager = LinearLayoutManager(this)
    list.adapter = adapter
    applyOverlayHeight()
  }

  private fun applyOverlayHeight() {
    val overlay = channelOverlay ?: return
    val target = (resources.displayMetrics.heightPixels * 0.4f).toInt().coerceAtLeast(1)
    val lp = overlay.layoutParams ?: return
    if (lp.height != target) {
      lp.height = target
      overlay.layoutParams = lp
    }
  }

  // Insets the chrome (controller, subtitles, channel overlay) but never the picture: overscan is
  // a safe area for things that must stay readable, and padding the PlayerView pulled the video
  // itself off the screen edges.
  private fun applyTvOverscanPadding(percent: Int) {
    tvOverscanPercent = percent.coerceIn(0, 8)
    val metrics = resources.displayMetrics
    val horizontalPx = metrics.widthPixels * tvOverscanPercent / 100
    val verticalPx = metrics.heightPixels * tvOverscanPercent / 100

    playerView?.setPadding(0, 0, 0, 0)
    playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_controller)
      ?.setPadding(horizontalPx, verticalPx, horizontalPx, verticalPx)
    playerView?.subtitleView?.setPadding(horizontalPx, verticalPx, horizontalPx, verticalPx)

    val overlay = channelOverlay
    val overlayParams = overlay?.layoutParams as? FrameLayout.LayoutParams
    if (overlayParams != null) {
      overlayParams.leftMargin = horizontalPx
      overlayParams.rightMargin = horizontalPx
      overlayParams.bottomMargin = verticalPx
      overlay.layoutParams = overlayParams
    }

    if (tvOverscanPercent > 0) {
      Log.d(TAG, "applied tv overscan safe margin: $tvOverscanPercent% -> ${horizontalPx}x${verticalPx}px")
    }
  }

  // 0 means no accent override; leave every drawable at its default xt_accent tint.
  private fun applyAccentColor() {
    if (accentColor == 0) return
    val accentTint = ColorStateList.valueOf(accentColor)

    val xtControlIds = intArrayOf(
      R.id.tv_mute_button,
      R.id.tv_volume_seekbar,
      R.id.tv_channel_down,
      R.id.tv_channel_up,
    )
    val exoControlIds = intArrayOf(
      androidx.media3.ui.R.id.exo_subtitle,
      androidx.media3.ui.R.id.exo_audio_track,
      androidx.media3.ui.R.id.exo_settings,
      androidx.media3.ui.R.id.exo_progress,
      androidx.media3.ui.R.id.exo_rew,
      androidx.media3.ui.R.id.exo_play_pause,
      androidx.media3.ui.R.id.exo_ffwd,
    )
    for (viewId in xtControlIds + exoControlIds) {
      playerView?.findViewById<View>(viewId)?.backgroundTintList = accentTint
    }

    playerView?.findViewById<DefaultTimeBar>(androidx.media3.ui.R.id.exo_progress)?.apply {
      setPlayedColor(accentColor)
      setScrubberColor(accentColor)
    }
    volumeSeekBar?.progressTintList = accentTint
    volumeSeekBar?.thumbTintList = accentTint
  }

  override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
    super.onConfigurationChanged(newConfig)
    if (mode == MODE_LIVE) applyOverlayHeight()
    applyTvOverscanPadding(tvOverscanPercent)
  }

  private fun showChannelOverlay() {
    if (mode != MODE_LIVE) return
    val overlay = channelOverlay ?: return
    overlay.visibility = View.VISIBLE
    overlayVisible = true
    val list = channelListView ?: return
    val targetIndex = currentChannelIndex.coerceAtLeast(0)
    list.post {
      val rowHeightPx = (56 * resources.displayMetrics.density).toInt()
      val centeringOffsetPx = if (list.height > 0) {
        ((list.height - rowHeightPx) / 2).coerceAtLeast(0)
      } else {
        0
      }
      (list.layoutManager as? LinearLayoutManager)
        ?.scrollToPositionWithOffset(targetIndex, centeringOffsetPx)
      focusChannelRowOnceLaidOut(list, targetIndex)
    }
  }

  // The scroll above needs another layout pass before the target row's holder exists.
  private fun focusChannelRowOnceLaidOut(list: RecyclerView, index: Int) {
    val observer = list.viewTreeObserver
    observer.addOnGlobalLayoutListener(object : ViewTreeObserver.OnGlobalLayoutListener {
      override fun onGlobalLayout() {
        list.viewTreeObserver.removeOnGlobalLayoutListener(this)
        val rowTookFocus = list.findViewHolderForAdapterPosition(index)?.itemView?.requestFocus()
        if (rowTookFocus != true) list.requestFocus()
      }
    })
  }

  private fun hideChannelOverlay() {
    val overlay = channelOverlay ?: return
    overlay.visibility = View.GONE
    overlayVisible = false
    if (controllerVisible) {
      playerView?.findViewById<View>(androidx.media3.ui.R.id.exo_play_pause)?.requestFocus()
    }
  }

  private fun switchChannelByIndex(newIndex: Int) {
    if (newIndex !in channels.indices) return
    if (newIndex == currentChannelIndex) return
    cancelLiveRetune()
    retuneSameUrlAttempts = 0
    retuneTotalAttempts = 0
    retuneCandidateIndex = 0
    val previousIndex = currentChannelIndex
    currentChannelIndex = newIndex
    val channel = channels[newIndex]
    channelAdapter?.updateCurrentIndex(newIndex)
    if (!loadChannel(channel, fireEvent = true)) {
      currentChannelIndex = previousIndex
      channelAdapter?.updateCurrentIndex(previousIndex)
    }
  }

  private fun switchChannelByDelta(delta: Int) {
    if (channels.isEmpty()) return
    val next = ((currentChannelIndex + delta) % channels.size + channels.size) % channels.size
    switchChannelByIndex(next)
  }

  // index 0 = the channel's primary url, index n = backupUrls[n - 1]; null past the end.
  private fun candidateUrl(channel: ChannelLite, index: Int): String? {
    return if (index <= 0) channel.streamUrl else channel.backupUrls.getOrNull(index - 1)
  }

  // Retries the current url on backoff, then hops to the next backupUrls candidate; gives up
  // and finishes the activity after LIVE_RETUNE_TOTAL_MAX attempts or when candidates run out.
  private fun scheduleLiveRetune(httpStatus: Int, reason: String) {
    val channel = channels.getOrNull(currentChannelIndex) ?: return
    if (retuneRunnable != null) return
    lastRetuneHttpStatus = httpStatus
    retuneTotalAttempts++

    val rejected = httpStatus in PROVIDER_REJECTION_STATUSES
    val previousCandidateIndex = retuneCandidateIndex
    if (rejected || retuneSameUrlAttempts >= LIVE_RETUNE_SAME_URL_MAX) {
      retuneCandidateIndex++
      retuneSameUrlAttempts = 0
    } else {
      retuneSameUrlAttempts++
    }

    if (retuneTotalAttempts > LIVE_RETUNE_TOTAL_MAX || candidateUrl(channel, retuneCandidateIndex) == null) {
      failLiveRetune(channel, reason)
      return
    }

    val delay = if (rejected) {
      300L
    } else {
      LIVE_RETUNE_BACKOFF_MS[minOf(retuneSameUrlAttempts - 1, LIVE_RETUNE_BACKOFF_MS.lastIndex).coerceAtLeast(0)]
    }

    playerView?.setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS)
    if (retuneCandidateIndex > previousCandidateIndex && retuneCandidateIndex > 0) {
      Toast.makeText(this, R.string.native_player_backup_server, Toast.LENGTH_SHORT).show()
    }
    Log.i(
      TAG,
      "live retune: reason=$reason http=$httpStatus candidate=$retuneCandidateIndex " +
        "attempt=$retuneTotalAttempts delayMs=$delay"
    )

    val runnable = Runnable {
      retuneRunnable = null
      if (exoPlayer == null) return@Runnable
      if (channels.getOrNull(currentChannelIndex) !== channel) return@Runnable
      val url = candidateUrl(channel, retuneCandidateIndex)
      if (url == null || !loadChannel(channel, fireEvent = false, urlOverride = url)) {
        scheduleLiveRetune(0, "load-failed")
      }
    }
    retuneRunnable = runnable
    retuneHandler.postDelayed(runnable, delay)
  }

  private fun failLiveRetune(channel: ChannelLite, reason: String) {
    val attempts = retuneTotalAttempts
    val candidatesTried = minOf(retuneCandidateIndex + 1, 1 + channel.backupUrls.size)
    val httpStatus = lastRetuneHttpStatus
    cancelLiveRetune()
    EventQueue.append(
      this,
      "xt:android-native-error",
      JSONObject().apply {
        put("contentKey", "live:${channel.id}")
        put("code", "LIVE_RETUNE_EXHAUSTED")
        put("message", reason)
        put("attempts", attempts)
        put("candidatesTried", candidatesTried)
        if (httpStatus > 0) put("httpStatus", httpStatus)
      }
    )
    Toast.makeText(this, R.string.native_player_stream_lost, Toast.LENGTH_SHORT).show()
    Log.w(TAG, "live retune exhausted: reason=$reason attempts=$attempts candidatesTried=$candidatesTried http=$httpStatus")
    finish()
  }

  // Resets the same-url backoff once playback has held steady for LIVE_RETUNE_STABLE_MS.
  private fun scheduleLiveRetuneStableCheck() {
    if (retuneRunnable == null && retuneTotalAttempts == 0) return
    if (retuneStableRunnable != null) return
    val runnable = Runnable {
      retuneStableRunnable = null
      if (exoPlayer?.isPlaying == true) {
        retuneSameUrlAttempts = 0
        retuneTotalAttempts = 0
        retuneCandidateIndex = 0
        playerView?.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING)
      }
    }
    retuneStableRunnable = runnable
    retuneHandler.postDelayed(runnable, LIVE_RETUNE_STABLE_MS)
  }

  private fun cancelLiveRetune() {
    retuneRunnable?.let { retuneHandler.removeCallbacks(it) }
    retuneRunnable = null
    retuneStableRunnable?.let { retuneHandler.removeCallbacks(it) }
    retuneStableRunnable = null
    playerView?.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING)
  }

  private fun loadChannel(channel: ChannelLite, fireEvent: Boolean, urlOverride: String? = null): Boolean {
    val player = exoPlayer ?: return false
    val ua = channel.ua.ifBlank { defaultUa }
    val ref = channel.referer.ifBlank { defaultReferer }
    val url = urlOverride ?: channel.streamUrl
    updateControllerTitle(channel.name)
    try {
      val factory = mediaSourceFactoryFor(ua, ref, defaultDns)
      val item = buildMediaItem(url, channel.name, channel.logo)
      val src = factory.createMediaSource(item)
      player.setMediaSource(src)
      player.prepare()
      player.playWhenReady = true
    } catch (error: Throwable) {
      // A missing codec module (e.g. DASH) throws here, not via onPlayerError.
      Log.e(TAG, "media source unsupported for channel ${channel.id}", error)
      EventQueue.append(
        this,
        "xt:android-native-error",
        JSONObject().apply {
          put("contentKey", "live:${channel.id}")
          put("code", "SOURCE_UNSUPPORTED")
          put("message", error.message ?: "")
        }
      )
      Toast.makeText(this, R.string.native_player_unsupported_stream, Toast.LENGTH_SHORT).show()
      return false
    }

    if (fireEvent) {
      EventQueue.append(
        this,
        "xt:android-native-channel-changed",
        JSONObject().apply {
          put("contentKey", "live:${channel.id}")
          put("channelId", channel.id)
          put("channelName", channel.name)
        }
      )
    }
    return true
  }

  // ---------------------------------------------------------------------
  // Key handling: D-pad + media keys for channel flipping.
  // ---------------------------------------------------------------------

  // Keys only flip channels or open overlays while the controller is hidden; while visible,
  // unhandled D-pad falls through to the framework focus navigation.
  override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
    if (overlayVisible) {
      if (keyCode == KeyEvent.KEYCODE_BACK) {
        hideChannelOverlay()
        return true
      }
      return super.onKeyDown(keyCode, event)
    }
    if (mode == MODE_LIVE) {
      when (keyCode) {
        KeyEvent.KEYCODE_CHANNEL_DOWN -> { switchChannelByDelta(-1); return true }
        KeyEvent.KEYCODE_CHANNEL_UP -> { switchChannelByDelta(+1); return true }
      }
    }
    if (controllerVisible) {
      if (keyCode == KeyEvent.KEYCODE_BACK) {
        playerView?.hideController()
        return true
      }
      return super.onKeyDown(keyCode, event)
    }
    return when (keyCode) {
      KeyEvent.KEYCODE_DPAD_UP -> {
        if (mode == MODE_LIVE) showChannelOverlay() else playerView?.showController()
        true
      }
      KeyEvent.KEYCODE_DPAD_LEFT -> {
        if (mode == MODE_LIVE) switchChannelByDelta(-1) else playerView?.showController()
        true
      }
      KeyEvent.KEYCODE_DPAD_RIGHT -> {
        if (mode == MODE_LIVE) switchChannelByDelta(+1) else playerView?.showController()
        true
      }
      KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
        playerView?.showController()
        true
      }
      else -> super.onKeyDown(keyCode, event)
    }
  }

  // ---------------------------------------------------------------------
  // Picture-in-Picture
  // ---------------------------------------------------------------------

  private fun updatePictureInPictureParams(autoEnter: Boolean) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    try {
      val builder = PictureInPictureParams.Builder()
        .setAspectRatio(Rational(16, 9))
      val rect = android.graphics.Rect()
      if (playerView?.getGlobalVisibleRect(rect) == true && !rect.isEmpty) {
        builder.setSourceRectHint(rect)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        builder.setAutoEnterEnabled(autoEnter)
      }
      setPictureInPictureParams(builder.build())
    } catch (error: Throwable) {
      Log.w(TAG, "setPictureInPictureParams failed: $error")
    }
  }

  private fun enterPipNow() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    try {
      val params = PictureInPictureParams.Builder()
        .setAspectRatio(Rational(16, 9))
        .build()
      enterPictureInPictureMode(params)
    } catch (error: Throwable) {
      Log.w(TAG, "enterPictureInPictureMode failed: $error")
    }
  }

  override fun onPictureInPictureModeChanged(isInPip: Boolean, newConfig: android.content.res.Configuration) {
    super.onPictureInPictureModeChanged(isInPip, newConfig)
    releaseSuppressed = isInPip
    val controls = playerView ?: return
    if (isInPip) {
      controls.useController = false
      hideChannelOverlay()
    } else {
      controls.useController = true
      applyImmersiveBars()
    }
  }
}

// ---------------------------------------------------------------------
// ChannelLite payload schema. Built JS-side by `channel-lite.ts`.
// ---------------------------------------------------------------------

data class ChannelLite(
  val id: String,
  val name: String,
  val logo: String,
  val streamUrl: String,
  val ua: String,
  val referer: String,
  val nowProgramme: String,
  val backupUrls: List<String> = emptyList(),
) {
  companion object {
    fun parseList(json: String): List<ChannelLite> {
      return try {
        val arr = JSONArray(json)
        (0 until arr.length()).map { i ->
          val obj = arr.getJSONObject(i)
          ChannelLite(
            id = obj.optString("id"),
            name = obj.optString("name"),
            logo = obj.optString("logo"),
            streamUrl = obj.optString("streamUrl"),
            ua = obj.optString("ua"),
            referer = obj.optString("referer"),
            nowProgramme = obj.optString("nowProgramme"),
            backupUrls = parseBackupUrls(obj.optJSONArray("backupUrls")),
          )
        }.filter { it.id.isNotBlank() && it.streamUrl.isNotBlank() }
      } catch (error: Throwable) {
        Log.w("ChannelLite", "parse failed: $error")
        emptyList()
      }
    }

    private fun parseBackupUrls(arr: JSONArray?): List<String> {
      if (arr == null) return emptyList()
      return (0 until arr.length()).mapNotNull { i -> arr.optString(i).takeIf { it.isNotBlank() } }
    }
  }
}

// ---------------------------------------------------------------------
// Event queue: SharedPreferences-backed FIFO drained by MainActivity on
// resume and turned into DOM CustomEvents on the WebView. Simpler than
// bidirectional JNI; safe because progress is non-critical.
// ---------------------------------------------------------------------

// Process-local hand-off for the Live TV channel list. We can't pass the JSON
// blob through Intent extras: large playlists serialize to tens of MB which
// exceeds the binder transaction cap (~1 MB) and throws
// TransactionTooLargeException at startActivity. Same-process singleton has no
// such limit.
object NativePlayerPayload {
  @Volatile
  private var pendingChannelsJson: String? = null

  fun setChannels(json: String) {
    pendingChannelsJson = json
  }

  fun takeChannels(): String? {
    val payload = pendingChannelsJson
    pendingChannelsJson = null
    return payload
  }

  fun clearChannels() {
    pendingChannelsJson = null
  }
}

// Current TV safe-area overscan percent (0-8), pushed from JS via
// AndroidVideoBridge.setTvOverscan and read by tryLaunch for every launch intent.
object TvOverscanState {
  @Volatile
  var percent: Int = 0
}

// Subtitle size (small|normal|large|xlarge|huge), pushed from JS via
// AndroidVideoBridge.setSubtitleScale and updated by the in-player size chooser.
val SUBTITLE_SCALE_SIZES = setOf("small", "normal", "large", "xlarge", "huge")

object SubtitleScaleState {
  @Volatile
  var size: String = "normal"
}

// Current TV accent colour override, pushed from JS via AndroidVideoBridge.setTvAccent
// and read by tryLaunch for every launch intent. 0 means no override.
object TvAccentState {
  @Volatile
  var color: Int = 0
}

// Remembered receiver volume/mute level, re-applied by initializePlayer() so a
// relaunch (channel switch, onNewIntent) doesn't reset the level a remote set.
object ReceiverVolumeState {
  @Volatile
  var volume: Float = 1f
  @Volatile
  var muted: Boolean = false
}

// In-process remote control for the TV receiver mode: AndroidVideoBridge
// routes xt:receiver-control commands here instead of round-tripping through
// an Intent/broadcast, since both live in the same process.
object NativePlayerControl {
  @Volatile
  private var activeActivity: VideoActivity? = null

  fun register(activity: VideoActivity) {
    activeActivity = activity
  }

  fun unregister(activity: VideoActivity) {
    if (activeActivity === activity) activeActivity = null
  }

  fun isActive(): Boolean = activeActivity != null

  fun setPlayWhenReady(playing: Boolean) {
    val activity = activeActivity ?: return
    activity.runOnUiThread { activity.applyPlayWhenReady(playing) }
  }

  fun seekToMs(positionMs: Long) {
    val activity = activeActivity ?: return
    activity.runOnUiThread { activity.applySeekToMs(positionMs) }
  }

  fun setVolume(level: Float, muted: Boolean) {
    val activity = activeActivity ?: return
    activity.runOnUiThread { activity.applyVolume(level, muted) }
  }

  fun finishPlayback() {
    val activity = activeActivity ?: return
    activity.runOnUiThread { activity.finish() }
  }
}

object EventQueue {
  private const val PREF_NAME = "xt_native_events"
  private const val KEY_QUEUE = "queue"
  private const val MAX_ENTRIES = 200

  // Installed by AndroidVideoBridge.receiverSessionStart(); returning false falls back to the queue below.
  @Volatile
  var pushListener: ((String, JSONObject) -> Boolean)? = null

  @Synchronized
  fun append(activity: android.content.Context, type: String, payload: JSONObject) {
    // Seen regardless of pushListener: MainActivity's WebView is suspended behind VideoActivity.
    NativeReportMirror.onEvent(type, payload)
    val listener = pushListener
    if (listener != null && listener(type, payload)) return
    try {
      val prefs = prefs(activity)
      val raw = prefs.getString(KEY_QUEUE, "[]") ?: "[]"
      val arr = JSONArray(raw)
      val entry = JSONObject()
        .put("type", type)
        .put("ts", System.currentTimeMillis())
        .put("payload", payload)
      val lastIndex = arr.length() - 1
      if (lastIndex >= 0 && shouldCoalesce(type, payload, arr.optJSONObject(lastIndex))) {
        arr.put(lastIndex, entry)
        prefs.edit().putString(KEY_QUEUE, arr.toString()).apply()
        return
      }
      arr.put(entry)
      while (arr.length() > MAX_ENTRIES) arr.remove(0)
      prefs.edit().putString(KEY_QUEUE, arr.toString()).apply()
    } catch (error: Throwable) {
      Log.w("EventQueue", "append failed: $error")
    }
  }

  private fun shouldCoalesce(type: String, payload: JSONObject, last: JSONObject?): Boolean {
    if (last == null || last.optString("type") != type) return false
    val lastPayload = last.optJSONObject("payload") ?: return false
    return when (type) {
      "xt:android-native-progress" ->
        lastPayload.optString("contentKey") == payload.optString("contentKey")
      "xt:android-native-volume" ->
        lastPayload.optString("contentKey") == payload.optString("contentKey")
      "xt:android-native-channel-changed" ->
        lastPayload.optString("channelId") == payload.optString("channelId")
      else -> false
    }
  }

  @Synchronized
  fun drain(activity: android.content.Context): String {
    val prefs = prefs(activity)
    val raw = prefs.getString(KEY_QUEUE, "[]") ?: "[]"
    if (raw != "[]") prefs.edit().putString(KEY_QUEUE, "[]").apply()
    return raw
  }

  private fun prefs(context: android.content.Context): SharedPreferences =
    context.getSharedPreferences(PREF_NAME, 0)
}
