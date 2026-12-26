// The single audio element: plays from the offline cache when available, otherwise as a
// stream from the server; saves positions; Media Session for the car's mini player.
// Books may consist of several audio files ("parts"); positions are always positions in
// the whole item, the player switches parts as needed.
// Connection loss (user 2026-11-07): a copy finished while playing is taken over at once; when
// the stream breaks, the player continues from the copy at the same position, or without one
// waits there and continues by itself as soon as the server answers again.

import { OFFLINE_CACHE, offlineUrl } from "../offline";
import { api, online, onConnection, type Item, type Playback, type Quality } from "./api";
import { dropPlayed, keepAhead, keepCurrent, offlineEntry, onOfflineChange, partKey, saveAhead } from "./downloads";
import { idbAll, idbGet, idbPut } from "./idb";
import { localPosition, onRemote, savePosition, type PositionUpdate } from "./sync";
import { playbackPrefs } from "./prefs";

/** The continue-list entry being played (an album for music): its successor plays next. */
export interface Entry { list: "podcasts" | "books" | "music" | "likes"; key: string }

export interface PlayerState {
  item?: Item;
  queue: Item[];
  index: number;
  /** Current part of a multi-file item. */
  part: number;
  playing: boolean;
  /** After a break without a copy: waits at the position and continues by itself. */
  waiting: boolean;
  fromCache: boolean;
  delivered?: Quality | null;
  transcoded: boolean;
  rate: number;
  entry?: Entry;
}

const audio = new Audio();
audio.preload = "auto";
export const state: PlayerState = { queue: [], index: 0, part: 0, playing: false, waiting: false, fromCache: false, transcoded: false, rate: 1 };
let myDevice = "";
const listeners = new Set<() => void>();
export const onPlayer = (l: () => void) => listeners.add(l);
const notify = () => listeners.forEach((l) => l());

const parts = () => state.item?.parts ?? [];
const partStart = () => parts()[state.part]?.start_ms ?? 0;

/** Position of an item that is ready but not loaded yet (after a restart). */
let cuedMs = 0;
export const position = () => (audio.src ? partStart() + audio.currentTime * 1000 : cuedMs);
export const isLive = () => state.item?.kind === "radio";
export const duration = () =>
  parts().length
    ? state.item?.duration_ms ?? 0
    : Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration * 1000
      : known.key && known.key === state.item?.key ? known.ms : state.item?.duration_ms ?? 0;

/** The length the element last reported for the item: while the player waits for the server (no
 *  source) the bar stays at the held position instead of falling back to an unknown length. */
const known = { key: "", ms: 0 };
audio.addEventListener("durationchange", () => {
  const key = state.item?.key;
  if (key && audio.src && Number.isFinite(audio.duration) && audio.duration > 0) Object.assign(known, { key, ms: audio.duration * 1000 });
});

const chapters = () => state.item?.chapters ?? [];
export const hasChapters = () => chapters().length > 0;

/** Index of the chapter at the position, -1 without chapters. */
export function chapterIndex(): number {
  const ms = position(), l = chapters();
  for (let i = l.length - 1; i >= 0; i--) if (ms >= l[i].start_ms) return i;
  return l.length ? 0 : -1;
}

export function chapter(): string {
  const i = chapterIndex();
  return i < 0 ? "" : chapters()[i].title;
}

/** "3/11 · Name"; empty without chapters. */
export function chapterLine(): string {
  const i = chapterIndex();
  return i < 0 ? "" : `${i + 1}/${chapters().length} · ${chapter()}`;
}

/** Next chapter; after the last one the next item, if any. */
export async function nextChapter() {
  const i = chapterIndex(), l = chapters();
  if (i >= 0 && i + 1 < l.length) return void (await seekGlobal(l[i + 1].start_ms, state.playing).then(() => persist()));
  await skip(1);
}

/** Start of the chapter; within its first 3 seconds the previous chapter. */
export async function previousChapter() {
  const i = chapterIndex(), l = chapters();
  if (i < 0) return void (await skip(-1));
  const to = position() - l[i].start_ms < 3000 && i > 0 ? l[i - 1].start_ms : l[i].start_ms;
  await seekGlobal(to, state.playing).then(() => persist());
}

/** ⏮ ⏭: by chapter when there are chapters, else by item. */
export const stepForward = () => (hasChapters() ? nextChapter() : skip(1));
export const stepBack = () => (hasChapters() ? previousChapter() : skip(-1));
export const canStep = () => hasChapters() || state.queue.length > 1;

export function setDevice(name: string) {
  myDevice = name;
}

/** Metadata for an item: from the server, else from the local copy (offline). */
export async function itemMeta(key: string): Promise<Item | undefined> {
  if (online) {
    try {
      const it = await api<Item>("GET", `/items/${encodeURIComponent(key)}`);
      await idbPut("items", key, it);
      return it;
    } catch {
      /* fall back to local */
    }
  }
  return idbGet<Item>("items", key);
}

// Podcasts and books continue 10 s earlier after another device or after a pause of 5 minutes
// (each switchable for the account: playbackPrefs).
const REWIND_MS = 10000;
const LONG_PAUSE_MS = 5 * 60 * 1000;
let pausedAt: number | undefined;
const rewinds = (it: Item) => (it.kind === "episode" ? playbackPrefs.rewind_podcasts : it.kind === "book" && playbackPrefs.rewind_books);
const back = (it: Item, ms: number) => (rewinds(it) ? Math.max(0, ms - REWIND_MS) : ms);
const longAgo = (at: string) => Date.now() - Date.parse(at) >= LONG_PAUSE_MS;

async function startPosition(it: Item): Promise<{ ms: number; from?: Playback }> {
  const local = await localPosition(it.key);
  const remote = it.playback ?? undefined;
  const best = [local, remote].filter((p): p is Playback => !!p).sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  // A position in the last seconds counts as heard (else the title ends at once and the next follows).
  const length = best?.duration_ms ?? it.duration_ms ?? 0;
  if (!best || best.finished || (length > 0 && best.position_ms >= length - 5000)) return { ms: 0 };
  const other = !!best.device && best.device !== myDevice;
  return { ms: other || longAgo(best.updated_at) ? back(it, best.position_ms) : best.position_ms, from: other ? best : undefined };
}

/** What plays after a list entry, ready to load. `started` runs once it plays. */
export interface Next { queue: Item[]; index: number; entry?: Entry; started?: () => void }
/** Set by the UI: the entry after `e` in its list (only asks, changes nothing), and what happens to
 *  the list when `e` is over (an album leaves it). */
let nextAfter: ((e: Entry) => Promise<Next | null>) | null = null;
let entryOver: ((e: Entry) => void) | null = null;
export const setNextAfter = (next: typeof nextAfter, over: typeof entryOver) => {
  nextAfter = next;
  entryOver = over;
};

/** The queue (e.g. an album) on this device, so a reload continues it instead of one title.
 *  The server keeps it too, so another device taking over the title continues the queue. */
const QUEUE = "aj_queue";
type Saved = { queue: Item[]; index: number; entry?: Entry };
function saveQueue() {
  try {
    localStorage.setItem(QUEUE, JSON.stringify({ queue: state.queue, index: state.index, entry: state.entry ?? null }));
  } catch { /* private window or full: a reload then continues the title alone */ }
  if (online) void api("PUT", "/queue", { items: state.queue, index: state.index, entry: state.entry ?? null }).catch(() => undefined);
}
function savedQueue(key: string): Saved | null {
  try {
    const q = JSON.parse(localStorage.getItem(QUEUE) ?? "null") as { queue: Item[]; index: number; entry: Entry | null } | null;
    if (!q || q.queue?.[q.index]?.key !== key) return null;
    return { queue: q.queue, index: q.index, entry: q.entry ?? undefined };
  } catch {
    return null;
  }
}
/** The queue another device left with `key` as its current title. */
async function serverQueue(key: string): Promise<Saved | null> {
  if (!online) return null;
  try {
    const q = await api<{ items: Item[]; index: number; entry: Entry | null }>("GET", `/queue/${encodeURIComponent(key)}`);
    if (q.items?.[q.index]?.key !== key) return null;
    return { queue: q.items, index: q.index, entry: q.entry ?? undefined };
  } catch {
    return null;
  }
}

export async function play(queue: Item[], index = 0, entry?: Entry) {
  await persist();
  // A single title another device played within an album: continue that album here. A title from the
  // likes plays on its own; at its end the next like follows (setNextAfter), not its album.
  const other = entry?.list !== "likes" && queue.length === 1 && queue[0].kind === "track" ? await serverQueue(queue[0].key) : null;
  state.queue = queue;
  state.index = index;
  const it = queue[index];
  // Episodes and books are list entries themselves; music only when played as an album entry.
  state.entry = entry ?? (it.kind === "episode" ? { list: "podcasts", key: it.key } : it.kind === "book" ? { list: "books", key: it.key } : undefined);
  if (other) {
    state.queue = other.queue;
    state.queue[other.index] = it;
    state.index = other.index;
    state.entry = other.entry;
  }
  saveQueue();
  await load(state.queue[state.index], true);
}

function partFor(ms: number): number {
  const p = parts();
  const i = p.findIndex((x) => ms >= x.start_ms && ms < x.start_ms + x.duration_ms);
  return i < 0 ? Math.max(0, p.length - 1) : i;
}

/** Points the audio element at the right file for a position in the whole item. */
async function seekGlobal(ms: number, autoplay: boolean) {
  const it = state.item!;
  // A seek that cannot be loaded (no connection) continues there later.
  if (it.kind !== "radio") lastMs = ms;
  const p = parts();
  const part = p.length ? partFor(ms) : 0;
  const local = (ms - (p[part]?.start_ms ?? 0)) / 1000;
  if (!audio.src || part !== state.part || !audio.src.includes(srcFor(it, part))) {
    state.part = part;
    audio.src = srcFor(it, part);
    // Music has no speed button (the heart is there, user 2026-11-09): always 1.0×.
    audio.playbackRate = it.kind === "track" ? 1 : state.rate;
    audio.addEventListener("loadedmetadata", () => local > 0 && (audio.currentTime = local), { once: true });
    if (autoplay) await startSound();
  } else {
    audio.currentTime = local;
  }
  notify();
}

/** Starts the sound. A refused start (the browser is minimised, no tap before it) is tried again a few
 *  times; a pause, another title or a source that fails (event "error") ends the attempts. */
const START_AGAIN = [500, 2000, 5000, 10000];
let startTimer: number | undefined;
async function startSound(attempt = 0) {
  clearTimeout(startTimer);
  const src = audio.src;
  try {
    await audio.play();
  } catch (e) {
    notify();
    if ((e as DOMException).name !== "NotAllowedError" || audio.src !== src || attempt >= START_AGAIN.length) return;
    startTimer = window.setTimeout(() => audio.src === src && audio.paused && void startSound(attempt + 1), START_AGAIN[attempt]);
  }
}

/** Per part of the loaded item: its copy is complete in the cache (also parts of a book that is
 *  still being saved). */
let localParts: boolean[] = [];
const cacheKey = (it: Item, part: number) => ((it.parts?.length ?? 0) > 1 ? partKey(it.key, part) : it.key);
/** Copies that failed to play (they are not tried again for this item). */
const badCopy = new Set<string>();
async function hasLocal(it: Item, part: number): Promise<boolean> {
  if (it.kind === "radio" || badCopy.has(cacheKey(it, part))) return false;
  try {
    return !!(await (await caches.open(OFFLINE_CACHE)).match(offlineUrl(cacheKey(it, part))));
  } catch {
    return false;
  }
}
const localOf = (it: Item) => Promise.all([...Array(Math.max(1, it.parts?.length ?? 0)).keys()].map((i) => hasLocal(it, i)));
async function scanLocal(it: Item) {
  localParts = await localOf(it);
  state.fromCache = localParts.every(Boolean);
}

function srcFor(it: Item, part: number): string {
  const multi = (it.parts?.length ?? 0) > 1;
  if (localParts[part]) return offlineUrl(cacheKey(it, part));
  return `/api/v1/stream/${encodeURIComponent(it.key)}${multi ? `?part=${part}` : ""}`;
}

/** Everything that has to be looked up before an item can play. */
interface Source { local: boolean[]; off?: { delivered?: Quality | null; transcoded?: boolean }; ms: number }
async function sourceOf(it: Item, fromStart: boolean): Promise<Source> {
  const local = await localOf(it);
  const off = local.every(Boolean) ? await offlineEntry(it.key) : undefined;
  return { local, off, ms: it.kind === "radio" || fromStart ? 0 : (await startPosition(it)).ms };
}

let loads = 0;
async function load(it: Item, autoplay: boolean, cue = false, fromStart = false) {
  const n = ++loads;
  setItem(it);
  const src = await sourceOf(it, fromStart);
  // Another title was chosen meanwhile.
  if (n !== loads) return;
  void dropPlayed();
  await begin(it, src, autoplay, cue);
}

function setItem(it: Item) {
  state.item = it;
  heard = "";
  ready = null;
  keepCurrent(it.key);
  state.part = 0;
  clearTimeout(startTimer);
  audio.removeAttribute("src");
  stopWaiting();
}

/** Loads and starts the item set before, without waiting for anything up to `audio.play()`. */
async function begin(it: Item, src: Source, autoplay: boolean, cue = false) {
  localParts = src.local;
  state.fromCache = src.local.every(Boolean);
  state.delivered = state.fromCache ? src.off?.delivered ?? it.quality : it.quality;
  state.transcoded = state.fromCache ? !!src.off?.transcoded : false;
  mediaSession(it);
  if (cue) {
    // Ready, paused, nothing loaded until play is pressed (a live stream would keep loading).
    cuedMs = src.ms;
    return notify();
  }
  const started = seekGlobal(src.ms, autoplay);
  // Radio has no position; one entry still marks it as the last thing played on any device.
  if (it.kind === "radio") {
    void savePosition({ key: it.key, position_ms: 0, duration_ms: null, finished: false, updated_at: new Date().toISOString(),
      title: it.title, subtitle: it.subtitle ?? "" });
  }
  await started;
}

/** After a restart: the last unfinished item of any device, paused at its position. */
export async function cueLast() {
  if (state.item) return;
  let list: Playback[] = [];
  if (online) {
    try {
      list = await api<Playback[]>("GET", "/playback?limit=10");
    } catch {
      /* offline: local positions */
    }
  }
  if (!list.length) list = (await idbAll<Playback>("positions")).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  let it: Item | undefined;
  for (const p of list.filter((x) => !x.finished)) {
    if (online) {
      // Only what the server can still play (a removed source is skipped).
      try {
        it = await api<Item>("GET", `/items/${encodeURIComponent(p.key)}`);
        await idbPut("items", p.key, it);
      } catch {
        continue;
      }
    } else it = await idbGet<Item>("items", p.key);
    if (it) break;
  }
  if (!it || state.item) return;
  const saved = savedQueue(it.key) ?? (await serverQueue(it.key));
  if (state.item) return;
  if (saved) {
    state.queue = saved.queue;
    state.queue[saved.index] = it;
    state.index = saved.index;
    state.entry = saved.entry;
  } else {
    state.queue = [it];
    state.index = 0;
    state.entry = it.kind === "episode" ? { list: "podcasts", key: it.key } : it.kind === "book" ? { list: "books", key: it.key } : undefined;
  }
  await load(it, false, true);
}

export function toggle() {
  if (!state.item) return;
  clearTimeout(startTimer);
  if (state.waiting) {
    // Waiting after a break shows as playing: pause stops waiting, the position stays.
    stopWaiting();
    state.playing = false;
    return notify();
  }
  if (!audio.src) {
    if (state.item.kind === "radio") void load(state.item, true);
    else void seekGlobal(cuedMs, true);
  } else if (!audio.paused) audio.pause();
  else if (audio.ended && !isLive()) {
    // Ended with nothing after it: play starts it again from the beginning.
    heard = "";
    void seekGlobal(0, false).then(() => audio.play());
  } else if (pausedAt !== undefined && rewinds(state.item) && Date.now() - pausedAt >= LONG_PAUSE_MS) {
    void seekGlobal(back(state.item, position()), false).then(() => audio.play());
  } else void audio.play();
}

export function seekBy(ms: number) {
  jump(Math.max(0, Math.min(duration(), position() + ms)));
}

export function seekTo(fraction: number) {
  jump(duration() * fraction);
}

function jump(ms: number) {
  // Back from the end: it plays again. A jump to the end itself leaves it heard.
  if (ms < duration() - 5000) heard = "";
  void seekGlobal(ms, state.playing).then(() => persist());
}

const RATES = [1, 1.2, 1.5, 2];
export function nextRate() {
  state.rate = RATES[(RATES.indexOf(state.rate) + 1) % RATES.length];
  audio.playbackRate = state.rate;
  notify();
}

export async function skip(d: 1 | -1) {
  const i = state.index + d;
  if (i < 0 || i >= state.queue.length) return;
  // At the end of a title "ended" has saved it as heard already; saving again would store the
  // end position as not heard.
  if (!audio.ended) await persist();
  state.index = i;
  saveQueue();
  // The next title of a queue starts at its beginning.
  await load(state.queue[i], true, false, true);
}

/** "Next podcast" / "Next album": the item counts as heard (an album leaves its list) and the
 *  next entry of the same continue list plays. */
export async function finishAndNext() {
  const entry = state.entry, n = loads;
  const next = entry && nextAfter ? await nextAfter(entry).catch(() => null) : null;
  if (!entry || !next) return;
  const src = await sourceOf(next.queue[next.index], false);
  if (n === loads) await change({ next, src, fromStart: false }, entry);
}

/** The key of the loaded item once it was saved as heard: it stays so until it really plays again
 *  (loaded anew, started again, a jump back). Every later save – the start of the next entry, the 10 s
 *  timer, minimising – stored it as not heard again, and the server put it back into "Continue"
 *  (user 2026-12-26). */
let heard = "";

/** The position to save now; null when there is none. */
function snapshot(finished: boolean): PositionUpdate | null {
  const it = state.item;
  // Live radio has no position to continue from.
  if (!it || it.kind === "radio" || !audio.src || (!finished && position() < 1000)) return null;
  if (finished) heard = it.key;
  else if (heard === it.key) return null;
  return {
    key: it.key,
    position_ms: Math.round(position()),
    duration_ms: Math.round(duration()) || null,
    finished,
    updated_at: new Date().toISOString(),
    title: it.title,
    subtitle: it.subtitle ?? it.podcast ?? "",
    // Other devices see what plays here and can take it over.
    state: finished ? "stopped" : audio.paused ? "paused" : "playing",
    kind: "web",
  };
}

async function persist(finished = false) {
  const p = snapshot(finished);
  if (p) await savePosition(p);
}

// ---------------------------------------------------------------- the next title, prepared

// Minimised, the car's browser started no next title at the end of the current one (user 2026-12-26):
// everything needed is looked up while the current one still plays, so at its end the next one starts at
// once, and only then the old one is saved.

interface Prepared { next: Next; src: Source; fromStart: boolean }
/** For the loaded item: what follows (null: nothing), looked up at `at`. */
let ready: { at: number; stale: boolean; what: Prepared | null } | null = null;
let preparing = false;

/** What plays after the loaded item: the next title of the queue, else the next entry of its list. */
async function lookUpNext(): Promise<Prepared | null> {
  const more = state.index + 1 < state.queue.length;
  const next = more
    ? { queue: state.queue, index: state.index + 1, entry: state.entry }
    : state.entry && nextAfter ? await nextAfter(state.entry).catch(() => null) : null;
  // The next title of a queue starts at its beginning.
  return next ? { next, src: await sourceOf(next.queue[next.index], more), fromStart: more } : null;
}

/** While playing: looks up what follows, again after a change and once more shortly before the end. */
async function prepareNext() {
  if (preparing || isLive() || !state.item || state.waiting) return;
  const left = duration() - position(), now = Date.now();
  if (ready && !(ready.stale && now - ready.at > 5000) && !(left < 20_000 && now - ready.at > 30_000)) return;
  preparing = true;
  const n = loads, item = state.item;
  try {
    const what = await lookUpNext();
    if (n !== loads || item !== state.item) return;
    ready = { at: Date.now(), stale: false, what };
    const it = what?.next.queue[what.next.index];
    await keepAhead([item.key, it?.key ?? ""]);
    if (it?.kind === "track" && !what!.src.local.every(Boolean)) await saveAhead(it);
  } catch {
    /* looked up at the end instead */
  } finally {
    preparing = false;
  }
}
/** A copy was finished or removed: the prepared title plays from the copy, or no longer. */
async function recheckNext() {
  const what = ready?.what;
  if (!what) return;
  const src = await sourceOf(what.next.queue[what.next.index], what.fromStart);
  if (ready && ready.what === what) ready.what = { ...what, src };
}

/** The loaded item is over: starts what follows, then saves the old one as heard. */
async function change(p: Prepared, over?: Entry) {
  const old = snapshot(true);
  const { next, src } = p, it = next.queue[next.index];
  loads++;
  state.queue = next.queue;
  state.index = next.index;
  state.entry = next.entry;
  setItem(it);
  const started = begin(it, src, true);
  saveQueue();
  if (over) entryOver?.(over);
  next.started?.();
  if (old) await savePosition(old).catch(() => undefined);
  void dropPlayed();
  await started;
}

function mediaSession(it: Item) {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: it.title,
    artist: it.subtitle ?? it.podcast ?? "",
    album: "audiojoe",
    artwork: it.image ? [{ src: it.image, sizes: "400x400" }] : [],
  });
  const ms = navigator.mediaSession;
  ms.setActionHandler("play", () => audio.paused && toggle());
  ms.setActionHandler("pause", () => audio.pause());
  ms.setActionHandler("seekbackward", () => seekBy(-15000));
  ms.setActionHandler("seekforward", () => seekBy(30000));
  // Lock screen and steering wheel: by chapter, else by item.
  ms.setActionHandler("previoustrack", canStep() ? () => void stepBack() : null);
  ms.setActionHandler("nexttrack", canStep() ? () => void stepForward() : null);
}

let saveTimer: number | undefined;
audio.addEventListener("play", () => {
  state.playing = true;
  // Started again after its end (by the browser's own controls as well).
  if (!audio.ended && heard === state.item?.key) heard = "";
  pausedAt = undefined;
  clearInterval(saveTimer);
  saveTimer = window.setInterval(() => void persist(), 10000);
  void persist();
  notify();
});
audio.addEventListener("pause", () => {
  // While waiting after a break the item still counts as playing.
  state.playing = state.waiting;
  pausedAt = Date.now();
  clearInterval(saveTimer);
  if (!audio.ended) void persist();
  notify();
});
audio.addEventListener("ended", async () => {
  // The old title ran out while another one is being loaded.
  if (!audio.src) return;
  // An end more than 5 s before the part's length is a broken stream, not the end.
  if (endedEarly()) return interrupted();
  // Next part of the same book, else the item is finished.
  if (state.part + 1 < parts().length) {
    await seekGlobal(parts()[state.part + 1].start_ms, true);
    return;
  }
  const over = state.index + 1 < state.queue.length ? undefined : state.entry;
  if (ready?.what) return change(ready.what, over);
  // Not looked up in time (a very short title, no connection before): now, before "heard" takes the
  // item out of its list.
  const n = loads, what = await lookUpNext().catch(() => null);
  if (n !== loads) return;
  if (what) return change(what, over);
  await persist(true);
  if (over) entryOver?.(over);
  void dropPlayed();
});
let shownChapter = "";
audio.addEventListener("timeupdate", () => {
  // Not for titles skipped at once.
  if (state.playing && (audio.currentTime > 10 || (duration() > 0 && duration() - position() < 20_000))) void prepareNext();
  // The car's mini player shows the chapter as the artist line.
  const c = chapterLine();
  if (c !== shownChapter && "mediaSession" in navigator && navigator.mediaSession.metadata) {
    shownChapter = c;
    navigator.mediaSession.metadata.artist = c || (state.item?.subtitle ?? state.item?.podcast ?? "");
  }
  notify();
});
audio.addEventListener("error", () => {
  if (audio.src && audio.error?.code !== MediaError.MEDIA_ERR_ABORTED) interrupted();
  notify();
});

// ---------------------------------------------------------------- connection loss

/** Last position heard here (whole item): where playback continues after a break. */
let lastMs = 0;
let stallTimer: number | undefined;
let retryTimer: number | undefined;
audio.addEventListener("timeupdate", () => {
  if (audio.src && !audio.paused && audio.readyState >= 2) lastMs = position();
});
audio.addEventListener("playing", () => clearTimeout(stallTimer));
// A stream that stalls for 15 s while playing: from the copy, else wait for the server.
audio.addEventListener("waiting", () => {
  clearTimeout(stallTimer);
  stallTimer = window.setTimeout(() => !audio.paused && audio.readyState < 3 && interrupted(), 15000);
});

function endedEarly(): boolean {
  const it = state.item;
  if (!it || it.kind === "radio") return false;
  const p = parts()[state.part];
  const end = p ? p.start_ms + p.duration_ms : it.duration_ms ?? 0;
  return end > 0 && lastMs < end - 5000;
}

/** The stream broke: continue from the copy at the same position, else wait there. */
let interrupting = false;
async function interrupted() {
  const it = state.item;
  if (!it || state.waiting || interrupting) return;
  interrupting = true;
  try {
    await handleBreak(it);
  } finally {
    interrupting = false;
  }
}

async function handleBreak(it: Item) {
  clearTimeout(stallTimer);
  const ms = it.kind === "radio" ? 0 : lastMs;
  // The copy itself failed: not again, wait for the server instead.
  if (audio.src.includes("/offline/")) badCopy.add(cacheKey(it, state.part));
  await scanLocal(it);
  const part = parts().length ? partFor(ms) : 0;
  if (localParts[part]) {
    audio.removeAttribute("src");
    await seekGlobal(ms, true);
    return;
  }
  audio.removeAttribute("src");
  audio.load();
  cuedMs = ms;
  state.waiting = true;
  state.playing = true;
  if (it.kind !== "radio") {
    void savePosition({ key: it.key, position_ms: Math.round(ms), duration_ms: Math.round(duration()) || null, finished: false,
      updated_at: new Date().toISOString(), title: it.title, subtitle: it.subtitle ?? it.podcast ?? "", state: "paused", kind: "web" });
  }
  clearInterval(retryTimer);
  retryTimer = window.setInterval(() => void retry(), 5000);
  notify();
}

/** One attempt to continue after a break (also when the connection is back). */
async function retry() {
  const it = state.item;
  if (!state.waiting || !it) return;
  try {
    const r = await fetch("/api/v1/health", { cache: "no-store" });
    if (!r.ok) return;
  } catch {
    return; // still no connection
  }
  stopWaiting();
  await scanLocal(it);
  await seekGlobal(cuedMs, true);
}

function stopWaiting() {
  clearInterval(retryTimer);
  retryTimer = undefined;
  state.waiting = false;
}

onConnection(() => online && void retry());

// A copy finished while its item plays from the stream: continue from the copy.
onOfflineChange(() => {
  void recheckNext();
  void takeCopy();
});
async function takeCopy() {
  const it = state.item;
  if (!it || !audio.src || state.waiting || localParts[state.part] || !(await hasLocal(it, state.part))) return;
  const ms = position(), play = !audio.paused;
  await scanLocal(it);
  audio.removeAttribute("src");
  await seekGlobal(ms, play);
}
document.addEventListener("visibilitychange", () => document.hidden && void persist());

// Another device moved on: follow it while this device is not playing the item.
onRemote((p) => {
  // A list changed: something else may follow.
  if (!p.key && ready) ready.stale = true;
  if (!p.key || !state.item || p.key !== state.item.key || state.playing || p.device === myDevice) return;
  // Heard here and there: nothing to follow.
  if (heard === p.key && p.finished) return;
  heard = "";
  const ms = back(state.item, p.position_ms);
  if (!audio.src) {
    cuedMs = ms;
    notify();
  } else void seekGlobal(ms, false);
});

export const audioError = () => audio.error;
