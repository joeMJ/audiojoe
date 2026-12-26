# Manual

*This page describes the current release. For an older version, see the same page under that
version's tag on GitHub (`https://github.com/joeMJ/audiojoe/tree/vX.Y.Z/docs`). The help pages
built into your server under `/docs/` always match the installed version.*

audiojoe has five areas: **Continue**, **Podcasts**, **Audiobooks**, **Music** and **Radio**. The
app shows them at the bottom (phone) or on the left (desktop, web player). At the top are the state
of the connection and of the positions, the button for offline titles, light/dark and the settings.
The screenshots show the German interface.

## State at the top

- **● Server** green: the server is reachable. **Offline · cache** yellow: no connection; the app
  plays what is saved offline and remembers the positions. When the connection breaks while
  playing, the app continues from the saved copy at the same position; without a copy it waits at
  the position and continues by itself as soon as the server answers again (pause ends the
  waiting). Since 0.1.9.
- **✓ Position** green: all positions are with the server. Red with **✕** only when a position
  could not be saved for more than 30 seconds; it is sent as soon as the server is reachable again.

## Continue

Started episodes and audiobooks come to the top by themselves; with **Next** (list-with-plus icon)
you append episodes, audiobooks or whole albums at the end. At the end of a title the next entry of
the same list plays. Drag to change the order; the bin takes an entry out (for episodes and
audiobooks: **Mark as heard**).

**Likes:** music titles you mark with the heart (**Like**) in the player. A second tap on the heart
takes the title out again. A like stays in the list when heard; at the end of a title the next like
plays. From 0.2.6.

## Podcasts

**New** shows the latest episodes of all subscriptions, **Subscribed** the podcasts themselves.
Per episode: play, **Next**, save offline. Show notes and chapters are in the player under
**Details** and **Chapters**.

<p align="center">
  <img src="screenshots/podcasts.webp" alt="Podcasts: subscribed podcasts" width="270">
  &nbsp;
  <img src="screenshots/kapitel.webp" alt="Chapters of an episode with time marks" width="270">
  <br>
  <em>Subscribed podcasts · chapters of an episode</em>
</p>

## Radio

Search for stations, keep them as favourites with the star, drag the favourites into order. Radio
plays live; it cannot be saved offline.

<p align="center">
  <img src="screenshots/radio.webp" alt="Radio: favourites with logos and quality" width="270">
  <br>
  <em>Radio favourites (station directory: Radio Browser)</em>
</p>

## Audiobooks and music

- **Audiobooks** (Audiobookshelf, Jellyfin, Emby, Plex): by author, series ("heard x of y", next
  volume), title or recently added; search by title, author, series and narrator. With Jellyfin
  ("Books" library), Emby ("Audiobooks") and Plex (a music library with the Audnexus agent or
  "Audiobooks" in its name) a folder is a book and the album artist the author; these sources
  know no series or narrators.
- **Music** (Jellyfin, Emby, Plex): albums, artists, samplers, genres, years, recently added and
  labels; search by title, artist, genre and label. **Play album** plays the whole album; ⏮ ⏭ jump
  between its titles.

## Player

<p align="center">
  <img src="screenshots/player.webp" alt="Player with chapter, quality, controls and volume" width="270">
  <br>
  <em>Player of a podcast episode with chapters</em>
</p>

- **Title and place:** in an album "(3 of 14)" follows the title; for episodes and audiobooks with
  chapters "(1 of 21)" follows the chapter. A title too long for the line flows through.
- **Quality:** codec, bit rate, bit depth and sample rate. Lossless formats (FLAC, ALAC, PCM) are
  yellow at 16 bit and red from 24 bit. Conversion or playback from the cache is shown too.
- **Up next:** small below the quality – in an album the next title, in an audiobook the next
  chapter, for podcasts the next episode of **Continue**. Nothing for radio and the last entry.
  Also in the web player. From 0.2.5.
- **Controls:** 15 seconds back, 30 seconds forward. With chapters ⏮ ⏭ jump to the previous or
  next chapter (⏮ within the first 3 seconds of a chapter to the previous one, otherwise to its
  start), otherwise to the previous or next title. Lock screen and notification do the same.
- **At the bottom:** **Sleep timer** (5 to 60 minutes, end of chapter, end of title), **Speed**
  (for episodes and audiobooks; for music the heart **Like** is there, music always plays at 1.0×),
  **Output** (this device or a Sonos room) and **Offline**.
- **Volume:** the device's, with Sonos the room's or group's, with − and + in steps of 1; rooms can be added
  to or taken out of the group. When playback starts on a Sonos room, audiojoe sets it – with a group each
  room – to the **Start volume** (Settings → Sonos, 8 by default). From 0.3.1.
- **Snooze** (Sonos, in the output overlay next to Here, Stop and Group, and with Sonos output through
  **Sleep timer** at the bottom of the player): sets the sleep timer of the speaker or group to 5 to 60
  minutes; the button shows the time left. The speaker stops by itself, even when the app or server is off;
  it does not know the end of a title or chapter. From 0.1.9, through Sleep timer from 0.3.1.

## Continue on other devices

Every position goes to the server at once; the other devices follow as long as they are not
playing themselves. At the next start a device continues where you listened last – also when that
was on another device – and briefly shows "Taken over from …". If an album was playing there, the
whole album comes along, with ⏮ ⏭ and the next title.

When another device or a Sonos room begins to play while nothing plays in the app, the app shows it
at once and controls it – as at the start, also after the connection was interrupted. In the output
overlay a Sonos room that another device started shows what plays there and "started by …", with
**Control** and **Here**. From 0.2.5.

## Offline

Episodes, audiobooks and albums are saved with the down arrow. In the apps **Downloads** (from
**Storage** at the top or **Settings → Storage → Open downloads**) shows what is loading, waiting,
partly or fully loaded, with a filter for podcasts, audiobooks and music. At most two downloads
run at a time. An album and an audiobook are one entry each and are deleted whole; for a started
album **Load rest** fetches the other titles.

Under **Settings → Storage**:
- **Keep at least free** (from 5 GB): below it no download starts; waiting ones load once there
  is room again.
- **Delete after listening** for podcasts (on by default) and audiobooks (off by default): a
  finished episode or audiobook is deleted once it no longer plays. Music stays until you delete
  it.
- Linux and Windows: the **storage folder** (by default `audiojoe` in the home folder) with the
  sub-folders `podcasts`, `audiobooks` and `music`. **Change …** puts new downloads into another
  folder, saved ones stay where they are. **Move to …** takes everything along: on the same drive
  it renames, otherwise it copies, checks the size and only then deletes the original; cancelling
  stops after the current file. While downloads run or wait, moving is blocked. Android keeps the
  downloads in the app storage.

The web player's **Offline** button shows what is saved and how much space it takes. The web
player saves hi-res FLAC as 48 kHz so that it plays in the car. In the web player **Remove played
media from the cache** tidies up after listening.

## In the car (web player)

The web player is built for the in-car browser (large buttons, controls docked at the bottom).
Instead of the sleep timer it has **Next podcast** or **Next album**: the episode counts as heard
(the album leaves the list) and the next entry of **Continue** starts. Audiobooks have no such
button. On screens narrower than the Tesla's (less than 420 px right of the cover) the three
buttons stack under the cover; the controls stay at the bottom right. Links in show notes are
shown as text only.

With Tesla software 2026.44.25.4 the web player can for the first time be fully controlled with the
steering wheel buttons: ⏭ and ⏮ change the title, or the chapter in episodes and audiobooks with
chapters. With older software only pause/play arrived from the music bar.

With music the web player loads the next title into the cache in advance, so that it also starts while
the browser is minimised, and removes it again after playing. What you save yourself stays. In other
browsers this applies only to titles up to 48 kHz. From 0.3.6.

<p align="center">
  <img src="screenshots/web-player.webp" alt="Web player in the size of the car screen" width="580">
  <br>
  <em>Web player in the size of the Tesla screen: episode with chapters, just taken over from the phone (the note shows only briefly)</em>
  <br><br>
  <img src="screenshots/web-radio.webp" alt="Web player: radio favourites" width="580">
  <br>
  <em>Radio favourites in the web player</em>
</p>

## Sync with other podcast apps

audiojoe speaks the gpodder.net API that AntennaPod, Kasts, gPodder and other podcast apps use
for syncing: subscriptions and listening positions are then the same in both worlds. Those apps
cannot enter a code from the authenticator app, so they get a separate **app password**: create
it in the audiojoe app under **Settings → Sync with other podcast apps** (shown once). In the
other app choose the **custom server** under gpodder.net sync and enter the address of your
audiojoe server, your user name and the app password. The app password is valid for the sync
only, for nothing else; **Switch off** signs all apps connected this way out.

## Quality and bit-perfect

**Settings → Quality** shows what is playing: **Source** (format of the file), what goes to the system
(**Handed to Android** or **Output**) and the **Path** – **Bit-perfect**, Android mixer or system mixer.
**This device** names the system and the connected USB DAC, on Android and Linux also the formats it offers.

**Bit-perfect over USB:** with this switch, music goes unchanged to a USB DAC – no conversion of rate or bit
depth and no volume in software. Podcasts, audiobooks and radio keep the normal path. Switching on shows a red
warning over the whole display; the switch goes on only after the tick **I have read the warning**.

- **Android:** from Android 14, when the device offers bit-perfect for the DAC. Meanwhile system sounds are
  muted; a notification sound mutes the music briefly. Before the first title after connecting, audiojoe
  sets the media volume to 20 % (can be turned off); this only works if the phone can control the volume of
  the DAC. The change takes effect from the next music title. After a start or seek the first 20 ms are faded
  in; after that, playback is bit-exact.
- **Linux:** audiojoe plays directly on the DAC, past PipeWire, and only at rates the DAC takes. Other
  programs cannot use the DAC meanwhile.
- **Windows:** WASAPI in exclusive mode. Other programs cannot use the DAC meanwhile.

**Volume – danger to hearing and headphones:** with bit-perfect, neither the phone nor the system computes the
volume in software. If the DAC has no volume control that the phone or system can operate, music always plays
at the full volume of the DAC; volume buttons, the volume control of the system and the lowering to 20 % then
have no effect. On Android the full volume starts with the next music title; on the desktop it can start
immediately. Full volume can destroy in-ear headphones and permanently damage hearing. Take the headphones out
of your ears before switching on and check the volume with the headphones in your hand.

**Battery usage (Android):** if audiojoe's battery usage is not set to "Unrestricted", Android may stop
playback in the background. audiojoe then warns when playback starts and on **Settings → Playback**;
**Change** opens Android's question. After an update the setting may have been reset.

## Settings

Sources and libraries, music (album index, MusicBrainz), Sonos (speakers, start volume, **Hide switched-off
speakers** – on by default, hides unreachable speakers in the output overlay), maintenance (server and
Debian updates, backups, this app's version; see [Installation](install-server.en.md#updates-and-maintenance)),
podcasts (OPML), devices
(signed-in devices, sign out each one), **Sign out this device** and **About audiojoe** with
version, manual, privacy and the third-party licences. In the web player signing out and
**About audiojoe** are at the bottom of the **Offline** page. See [Getting started](ERSTE-SCHRITTE.en.md).
