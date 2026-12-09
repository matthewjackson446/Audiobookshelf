package io.github.shelfclient

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerRulesTest {
  private fun book(chapters: List<Chapter> = emptyList(), episodeId: String? = null, sessionId: String = "s1") =
    Book(sessionId, "li1", episodeId, "Leviathan Wakes", "James S. A. Corey", null, 3600.0, emptyList(), chapters, null, null)

  private val chapters = listOf(Chapter("Prologue", 0.0, 600.0), Chapter("Chapter 1", 600.0, 1800.0), Chapter("Chapter 2", 1800.0, 3600.0))

  // ---- Rewind on resume ----

  @Test fun resumeRewindFollowsThePauseLength() {
    assertEquals(0.0, PlayerRules.resumeRewind(0.0), 0.0)
    assertEquals(0.0, PlayerRules.resumeRewind(9.9), 0.0)
    assertEquals(3.0, PlayerRules.resumeRewind(10.0), 0.0)
    assertEquals(3.0, PlayerRules.resumeRewind(299.0), 0.0)
    assertEquals(10.0, PlayerRules.resumeRewind(300.0), 0.0)
    assertEquals(10.0, PlayerRules.resumeRewind(3599.0), 0.0)
    assertEquals(30.0, PlayerRules.resumeRewind(3600.0), 0.0)
    assertEquals(30.0, PlayerRules.resumeRewind(86400.0 * 3), 0.0)
  }

  @Test fun rewindGoesBackWithinTheChapter() {
    assertEquals(990.0, PlayerRules.rewindTarget(1000.0, 10.0, 600.0), 0.0)
  }

  @Test fun rewindStopsAtTheChapterStart() {
    assertEquals(600.0, PlayerRules.rewindTarget(605.0, 30.0, 600.0), 0.0)
  }

  @Test fun rewindStopsAtTheBookStart() {
    assertEquals(0.0, PlayerRules.rewindTarget(2.0, 10.0, null), 0.0)
    assertEquals(0.0, PlayerRules.rewindTarget(2.0, 10.0, 0.0), 0.0)
  }

  @Test fun rewindNeverMovesForward() {
    // A chapter start after now (a gap between chapters) mustn't jump ahead.
    assertEquals(500.0, PlayerRules.rewindTarget(500.0, 10.0, 600.0), 0.0)
  }

  // ---- Sync ----

  @Test fun firstSyncAfterTwentySecondsThenEveryTen() {
    assertFalse(PlayerRules.syncDue(19.9, syncedBefore = false))
    assertTrue(PlayerRules.syncDue(20.0, syncedBefore = false))
    assertFalse(PlayerRules.syncDue(9.9, syncedBefore = true))
    assertTrue(PlayerRules.syncDue(10.0, syncedBefore = true))
  }

  @Test fun syncBodyHasTimeListenedAndDuration() {
    val body = PlayerRules.syncBody(123.5, 10, 3600.0)
    assertEquals(123.5, body.getDouble("currentTime"), 0.0)
    assertEquals(10, body.getInt("timeListened"))
    assertEquals(3600.0, body.getDouble("duration"), 0.0)
  }

  @Test fun pendingProgressKeepsOneEntryPerBook() {
    val b = book()
    var pending = PlayerRules.addPending(null, b, 100.0, false, 1000L)
    pending = PlayerRules.addPending(pending, b, 200.0, true, 2000L)
    val all = JSONObject(pending)
    assertEquals(1, all.length())
    val e = all.getJSONObject("li1")
    assertEquals("li1", e.getString("itemId"))
    assertTrue(e.isNull("episodeId"))
    assertEquals(200.0, e.getDouble("currentTime"), 0.0)
    assertTrue(e.getBoolean("isFinished"))
    assertEquals(2000L, e.getLong("lastUpdate"))
  }

  @Test fun pendingProgressKeepsEpisodesApart() {
    var pending = PlayerRules.addPending(null, book(episodeId = "ep1"), 10.0, false, 1L)
    pending = PlayerRules.addPending(pending, book(episodeId = "ep2"), 20.0, false, 2L)
    pending = PlayerRules.addPending(pending, book(), 30.0, false, 3L)
    val all = JSONObject(pending)
    assertEquals(setOf("li1:ep1", "li1:ep2", "li1"), all.keys().asSequence().toSet())
    assertEquals("ep2", all.getJSONObject("li1:ep2").getString("episodeId"))
  }

  // ---- Sleep timer ----

  @Test fun sleepRemainingCountsDownOrRunsToTheChapterEnd() {
    assertEquals(300.0, PlayerRules.sleepRemaining(300.0, null, 1000.0, 1.0)!!, 0.0)
    assertEquals(800.0, PlayerRules.sleepRemaining(null, 1800.0, 1000.0, 1.0)!!, 0.0)
    // At 2× the chapter's last 800 s of audio take 400 s.
    assertEquals(400.0, PlayerRules.sleepRemaining(null, 1800.0, 1000.0, 2.0)!!, 0.0)
    assertNull(PlayerRules.sleepRemaining(null, null, 1000.0, 1.0))
  }

  @Test fun sleepFadesOutOverTheLastTenSeconds() {
    assertEquals(1f, PlayerRules.sleepVolume(60.0), 0f)
    assertEquals(1f, PlayerRules.sleepVolume(10.0), 0f)
    assertEquals(0.5f, PlayerRules.sleepVolume(5.0), 0.0001f)
    assertEquals(0f, PlayerRules.sleepVolume(-1.0), 0f)
  }

  @Test fun sleepExpiresInTheLastHalfSecond() {
    assertFalse(PlayerRules.sleepExpired(0.6))
    assertTrue(PlayerRules.sleepExpired(0.5))
    assertTrue(PlayerRules.sleepExpired(-3.0))
  }

  @Test fun shakeRestartsTheTimerAtItsLength() {
    assertEquals(900.0, PlayerRules.extendedSleep(12.0, null, 900.0)!!, 0.0)
  }

  @Test fun shakeOnEndOfChapterGivesTenMinutes() {
    assertEquals(600.0, PlayerRules.extendedSleep(null, 1800.0, 0.0)!!, 0.0)
  }

  @Test fun shakeWithNoTimerDoesNothing() {
    assertNull(PlayerRules.extendedSleep(null, null, 900.0))
  }

  @Test fun sleepLabelForTheCar() {
    assertEquals("Sleep: 15 min", PlayerRules.sleepLabel(400.0, null, 900.0))
    assertEquals("Sleep: end of chapter", PlayerRules.sleepLabel(null, 1800.0, 0.0))
    assertNull(PlayerRules.sleepLabel(null, null, 900.0))
  }

  @Test fun carSleepButtonCycles() {
    // Off → 15 → 30 → 60 → end of chapter → off.
    var step = -1
    val seen = mutableListOf<Int?>()
    repeat(6) {
      step = PlayerRules.nextSleepStep(step, timerOn = step >= 0)
      seen.add(if (step < 0) null else PlayerRules.SLEEPS[step])
    }
    assertEquals(listOf(15, 30, 60, -1, null, 15), seen)
  }

  @Test fun carSleepButtonStartsAgainAfterTheTimerRanOut() {
    // The timer was on 30 minutes and expired, so the next press is 15 again, not 60.
    assertEquals(0, PlayerRules.nextSleepStep(1, timerOn = false))
  }

  // ---- Speed ----

  @Test fun carSpeedButtonCycles() {
    var r = 1.0
    val seen = mutableListOf<Double>()
    repeat(6) { r = PlayerRules.nextSpeed(r); seen.add(r) }
    assertEquals(listOf(1.25, 1.5, 1.75, 2.0, 0.8, 1.0), seen)
  }

  @Test fun unlistedSpeedGoesToNormal() {
    assertEquals(1.0, PlayerRules.nextSpeed(1.1), 0.0)
  }

  @Test fun speedLabels() {
    assertEquals("1×", PlayerRules.formatRate(1.0))
    assertEquals("1.5×", PlayerRules.formatRate(1.5))
    assertEquals("1.25×", PlayerRules.formatRate(1.25))
    assertEquals("0.8×", PlayerRules.formatRate(0.8))
  }

  // ---- What the lock screen and car show ----

  @Test fun bookIsTheTitleWithTheChapterUnder() {
    val n = PlayerRules.nowPlaying("Leviathan Wakes", "James S. A. Corey", "Chapter 49 — Naomi")
    assertEquals("Leviathan Wakes", n.title)
    assertEquals("Chapter 49 — Naomi", n.subtitle)
    assertEquals("Chapter 49 — Naomi · James S. A. Corey", n.artist)
  }

  @Test fun bookWithoutChaptersShowsTheAuthor() {
    for (chapter in listOf(null, "")) {
      val n = PlayerRules.nowPlaying("Leviathan Wakes", "James S. A. Corey", chapter)
      assertEquals("James S. A. Corey", n.subtitle)
      assertEquals("James S. A. Corey", n.artist)
    }
  }

  @Test fun missingAuthorLeavesNoDot() {
    assertEquals("Chapter 1", PlayerRules.nowPlaying("Book", "", "Chapter 1").artist)
  }

  // ---- Books ----

  @Test fun chapterAtFindsTheChapter() {
    val b = book(chapters)
    assertEquals("Prologue", b.chapterAt(0.0)?.title)
    assertEquals("Chapter 1", b.chapterAt(600.0)?.title)
    assertEquals("Chapter 1", b.chapterAt(1799.9)?.title)
    assertEquals("Chapter 2", b.chapterAt(1800.0)?.title)
    assertNull(b.chapterAt(3600.0))
    assertNull(book().chapterAt(10.0))
  }

  @Test fun keysAndLocalSessions() {
    assertEquals("li1", book().key)
    assertEquals("li1:ep1", book(episodeId = "ep1").key)
    assertTrue(book(sessionId = "local:li1").isLocal)
    assertFalse(book().isLocal)
  }

  @Test fun streamedBooksPlayFromTheServer() {
    fun withTracks(vararg uris: String, sessionId: String = "s1") =
      Book(sessionId, "li1", null, "T", "A", null, 60.0, uris.mapIndexed { i, u -> Track(i, 0.0, 30.0, u) }, emptyList(), null, null)
    assertTrue(withTracks("https://shelf.example/public/session/s1/track/1").streamed)
    assertFalse(withTracks("file:///data/1", "file:///data/2").streamed)
    assertFalse(withTracks("file:///data/1", sessionId = "local:li1").streamed)
  }

  // ---- A stream that fails ----

  @Test fun aClosedSessionIsOpenedAgainOnce() {
    for (status in listOf(400, 401, 403, 404, 410)) assertTrue("$status", PlayerRules.reopenAfterError(status, streamed = true, alreadyReopened = false))
    assertFalse(PlayerRules.reopenAfterError(404, streamed = true, alreadyReopened = true))
  }

  @Test fun otherFailuresAreNotRetried() {
    assertFalse(PlayerRules.reopenAfterError(404, streamed = false, alreadyReopened = false)) // a download
    assertFalse(PlayerRules.reopenAfterError(500, streamed = true, alreadyReopened = false))
    assertFalse(PlayerRules.reopenAfterError(null, streamed = true, alreadyReopened = false)) // no connection, bad file
  }

  @Test fun carItemIds() {
    assertEquals("li1" to null, PlayerRules.parseItemId("item:li1"))
    assertEquals("li1" to "ep1", PlayerRules.parseItemId("item:li1:ep1"))
    assertNull(PlayerRules.parseItemId("series:lib1:abc"))
    assertNull(PlayerRules.parseItemId("item:"))
  }

  @Test fun tracksPlayFromTheDownloadThenHlsThenTheSession() {
    val server = "https://shelf.example"
    assertEquals("file:///data/1", PlayerRules.trackUri(server, "s1", 1, "/hls/s1/output.m3u8", "file:///data/1"))
    assertEquals("$server/hls/s1/output.m3u8", PlayerRules.trackUri(server, "s1", 1, "/hls/s1/output.m3u8", null))
    assertEquals("$server/public/session/s1/track/2", PlayerRules.trackUri(server, "s1", 2, "/api/items/li1/file/abc", null))
  }

  @Test fun downloadFolderNames() {
    assertEquals("li1_ep1", safe("li1:ep1"))
    assertEquals("a.b-c_d", safe("a.b-c_d"))
    assertEquals("a_b_c", safe("a/b c"))
  }
}
