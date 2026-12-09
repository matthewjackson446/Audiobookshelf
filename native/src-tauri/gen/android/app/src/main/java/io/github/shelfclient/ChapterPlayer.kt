package io.github.shelfclient

import androidx.annotation.OptIn
import androidx.media3.common.FlagSet
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import java.util.concurrent.CopyOnWriteArraySet

/**
 * The player as the media session shows it on the lock screen, in the notification and in the car: the current
 * chapter is the title (with the book and author beneath), and the position, length and seek bar are the
 * chapter's, as audiobook players do; a whole book's seek bar is too coarse to use. Next and previous (headphone
 * and car buttons) skip back and forward by the page's skip lengths, and play applies [ShelfPlayer]'s rewind.
 * Books without chapters show as one.
 */
@OptIn(UnstableApi::class)
class ChapterPlayer(private val exo: Player, private val shelf: ShelfPlayer) : ForwardingPlayer(exo) {
  private val listeners = CopyOnWriteArraySet<Player.Listener>()
  private var chapter: Chapter? = null

  private fun current(): Chapter? = shelf.book?.chapterAt(shelf.time())
  private fun start() = (chapter?.start ?: 0.0)
  private fun length() = chapter?.let { it.end - it.start } ?: shelf.book?.duration ?: 0.0

  /** Tell the session when playback moves into another chapter, so it shows the new title and length. */
  fun chapterMaybeChanged(force: Boolean = false) {
    val now = current()
    if (!force && now === chapter) return
    chapter = now
    val events = Player.Events(FlagSet.Builder().add(Player.EVENT_MEDIA_METADATA_CHANGED).build())
    for (l in listeners) {
      l.onMediaMetadataChanged(mediaMetadata)
      l.onEvents(this, events)
    }
  }

  override fun addListener(listener: Player.Listener) {
    super.addListener(listener)
    listeners.add(listener)
  }

  override fun removeListener(listener: Player.Listener) {
    super.removeListener(listener)
    listeners.remove(listener)
  }

  override fun getMediaMetadata(): MediaMetadata {
    val b = shelf.book ?: return super.getMediaMetadata()
    val ch = chapter
    val chTitle = ch?.title?.ifEmpty { null }
    // The book is the title with the chapter under it. Android Auto shows the display title and
    // display subtitle; the phone's media controls show the title and artist.
    return super.getMediaMetadata().buildUpon()
      .setTitle(b.title)
      .setDisplayTitle(b.title)
      .setSubtitle(chTitle ?: b.author)
      .setArtist(if (chTitle != null) listOf(chTitle, b.author).filter { it.isNotEmpty() }.joinToString(" · ") else b.author)
      .setAlbumTitle(b.title)
      .build()
  }

  override fun getCurrentPosition(): Long = ((shelf.time() - start()) * 1000).toLong().coerceIn(0, getDuration())
  override fun getContentPosition(): Long = getCurrentPosition()
  override fun getDuration(): Long = (length() * 1000).toLong()
  override fun getContentDuration(): Long = getDuration()
  override fun getBufferedPosition(): Long = ((super.getBufferedPosition() / 1000.0 - start()) * 1000).toLong().coerceIn(0, getDuration())
  override fun getContentBufferedPosition(): Long = getBufferedPosition()

  override fun seekTo(positionMs: Long) = shelf.seek(start() + positionMs / 1000.0)
  override fun seekTo(mediaItemIndex: Int, positionMs: Long) = seekTo(positionMs)
  override fun seekBack() = shelf.skip(-shelf.skipBack.toDouble())
  override fun seekForward() = shelf.skip(shelf.skipForward.toDouble())
  override fun getSeekBackIncrement(): Long = shelf.skipBack * 1000L
  override fun getSeekForwardIncrement(): Long = shelf.skipForward * 1000L
  override fun seekToNext() = seekForward()
  override fun seekToPrevious() = seekBack()
  override fun hasNextMediaItem() = false
  override fun hasPreviousMediaItem() = false

  override fun play() = shelf.play()
  override fun pause() = shelf.pause()
  override fun setPlayWhenReady(playWhenReady: Boolean) = if (playWhenReady) shelf.play() else shelf.pause()
  override fun stop() = shelf.pause()

  /** The session sets the items it was given by playback resumption: [ShelfPlayer] has loaded them already. */
  override fun setMediaItems(mediaItems: MutableList<MediaItem>, startIndex: Int, startPositionMs: Long) {
    if (mediaItems.firstOrNull()?.mediaId != shelf.book?.key) super.setMediaItems(mediaItems, startIndex, startPositionMs)
  }

  override fun setMediaItems(mediaItems: MutableList<MediaItem>, resetPosition: Boolean) = setMediaItems(mediaItems, 0, 0)

  override fun getAvailableCommands(): Player.Commands =
    super.getAvailableCommands().buildUpon()
      .addAll(Player.COMMAND_SEEK_BACK, Player.COMMAND_SEEK_FORWARD, Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_PREVIOUS)
      .removeAll(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM)
      .build()

  override fun isCommandAvailable(command: Int) = availableCommands.contains(command)
}
