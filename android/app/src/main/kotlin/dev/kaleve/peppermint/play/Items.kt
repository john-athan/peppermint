package dev.kaleve.peppermint.play

import android.net.Uri
import dev.kaleve.peppermint.data.Episode
import java.io.File

/** One thing the player plays. [id] is the episode id; edition parts start with "edition", so no position is kept. */
data class Track(val id: String, val uri: Uri, val title: String, val artist: String, val durationMs: Long?)

/** The downloaded file when there is one, else the publisher's stream. */
fun episodeTrack(ep: Episode, file: File?) =
    Track(ep.id.toString(), file?.let { Uri.fromFile(it) } ?: Uri.parse(ep.audio), ep.title, ep.show, ep.duration?.times(1000))

/** The edition's recorded parts, one title for all of them. */
fun editionTracks(files: List<File>, title: String): List<Track> =
    files.mapIndexed { i, f -> Track("edition-$i", Uri.fromFile(f), title, "peppermint", null) }
