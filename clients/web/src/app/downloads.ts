// Offline titles: download queue, status, re-download when the browser cleared the cache.

import { download } from "../downloader";
import { OFFLINE_CACHE, hasCover, offlineUrl, removeCover, removeOffline, storeCover, storeOffline } from "../offline";
import { api, online, onConnection, type Item, type Playback, type Quality } from "./api";
import { idbAll, idbDel, idbGet, idbPut } from "./idb";

export interface OfflineEntry {
  key: string;
  title: string;
  subtitle: string;
  status: "queued" | "loading" | "done" | "error" | "missing";
  progress: number;
  bytes?: number;
  source?: Quality | null;
  delivered?: Quality | null;
  transcoded?: boolean;
  error?: string;
  added: string;
  /** Saved ahead by the player (the next title): goes again once it is neither playing nor next. */
  ahead?: boolean;
}

const listeners = new Set<() => void>();
export const onOfflineChange = (l: () => void) => listeners.add(l);
const notify = () => listeners.forEach((l) => l());

/** Cache key of one part of a multi-file item. */
export const partKey = (key: string, part: number) => `${key}#${part}`;

// The running download counts up in memory only; the stored entry keeps 0 % until it is done.
let live: OfflineEntry | null = null;
const withLive = (e?: OfflineEntry) => (e && live?.key === e.key && e.status === "loading" ? { ...e, progress: live.progress, bytes: live.bytes } : e);

export const offlineList = async () => (await idbAll<OfflineEntry>("offline")).map((e) => withLive(e)!);
export const offlineEntry = async (key: string) => withLive(await idbGet<OfflineEntry>("offline", key));

export async function isOffline(key: string): Promise<boolean> {
  return (await offlineEntry(key))?.status === "done";
}

export async function addOffline(items: Item[]) {
  // Downloads go oldest first; one millisecond apart keeps the order of `items` (0.3.3: before, the
  // store's key order decided, i.e. the title ids).
  const base = Date.now();
  let n = 0;
  for (const it0 of items.filter((i) => ["track", "episode", "book"].includes(i.kind))) {
    const have = await idbGet<OfflineEntry>("offline", it0.key);
    if (have) {
      // Saved ahead before, now wanted by the user: stays.
      if (have.ahead) await keepAsSaved(it0.key);
      continue;
    }
    // Books need their parts; list entries do not carry them.
    let it = it0;
    if (it.kind === "book" && !it.parts) {
      try {
        it = await api<Item>("GET", `/items/${encodeURIComponent(it.key)}`);
      } catch {
        continue;
      }
    }
    await idbPut("items", it.key, it);
    await idbPut("offline", it.key, {
      key: it.key, title: it.title, subtitle: it.subtitle ?? it.podcast ?? "", status: "queued", progress: 0,
      source: it.quality ?? null, added: new Date(base + n++).toISOString(),
    } satisfies OfflineEntry);
  }
  notify();
  void process();
}

async function keepAsSaved(key: string) {
  if (live?.key === key) live.ahead = false; // the running download writes its entry when done
  const e = await idbGet<OfflineEntry>("offline", key);
  if (e) await idbPut("offline", key, { ...e, ahead: false });
}

/** Whether a copy would sound as the stream does: copies are at most 48 kHz (for the car). */
const sameQuality = (it: Item) => /Tesla/i.test(navigator.userAgent) || (it.quality?.sample_rate ?? 0) <= 48_000;

/** The next title of the music, saved while the current one plays (user 2026-12-26 "280"): the
 *  minimised browser in the car did not start titles that are not in the cache. Before all other
 *  waiting downloads. */
export async function saveAhead(it: Item) {
  if (!online || !sameQuality(it) || (await offlineEntry(it.key))) return;
  await idbPut("items", it.key, it);
  await idbPut("offline", it.key, {
    key: it.key, title: it.title, subtitle: it.subtitle ?? "", status: "queued", progress: 0,
    source: it.quality ?? null, added: new Date(0).toISOString(), ahead: true,
  } satisfies OfflineEntry);
  notify();
  void process();
}

/** Titles saved ahead go again, except `keys` (what plays now and next). */
export async function keepAhead(keys: string[]) {
  for (const e of await idbAll<OfflineEntry>("offline")) {
    if (e.ahead && !keys.includes(e.key)) await removeFromOffline(e.key);
  }
}

// Played media leave the cache when the switch is on (per device); the current item stays.
const DROP = "aj_drop_played";
let current = "";
export const keepCurrent = (key: string) => void (current = key);
export function dropPlayedOn(): boolean {
  try {
    return localStorage.getItem(DROP) === "1";
  } catch {
    return false;
  }
}
export function setDropPlayed(on: boolean) {
  try {
    localStorage.setItem(DROP, on ? "1" : "0");
  } catch {
    /* private window: not kept */
  }
  void dropPlayed();
  notify();
}
let dropping = false;
export async function dropPlayed() {
  if (!dropPlayedOn() || dropping) return;
  dropping = true;
  try {
    for (const e of await offlineList()) {
      if (e.key === current) continue;
      let p = await idbGet<Playback>("positions", e.key);
      if (online) {
        try {
          p = await api<Playback>("GET", `/playback/${encodeURIComponent(e.key)}`);
        } catch {
          /* not on the server (never played) or offline: local state */
        }
      }
      if (p?.finished) await removeFromOffline(e.key);
    }
  } finally {
    dropping = false;
  }
}

export async function removeFromOffline(key: string) {
  await removeOffline(key);
  const it = await idbGet<Item>("items", key);
  for (const p of it?.parts ?? []) await removeOffline(partKey(key, p.index));
  await removeCover(ownCover(key));
  // A podcast's cover can belong to several saved episodes: it goes with the last of them.
  if (it?.image) {
    let shared = false;
    for (const e of await offlineList()) {
      if (e.key !== key && (await idbGet<Item>("items", e.key))?.image === it.image) shared = true;
    }
    if (!shared) await removeCover(it.image);
  }
  await idbDel("offline", key);
  notify();
}

const ownCover = (key: string) => `/api/v1/image/${encodeURIComponent(key)}`;

/** Saves the cover under the item's image path and under /api/v1/image/<key> (lists use that one);
 *  no cover (404) or an error is no reason to fail the download. */
async function saveCover(it: Item) {
  const paths = new Set([it.image ?? ownCover(it.key), ownCover(it.key)]);
  try {
    const res = await fetch(it.image ?? ownCover(it.key), { credentials: "same-origin" });
    if (!res.ok) return;
    const blob = await res.blob();
    const type = res.headers.get("content-type") ?? blob.type;
    for (const p of paths) await storeCover(p, new Response(blob, { headers: { "content-type": type } }));
  } catch {
    /* no cover offline */
  }
}
/** "Clear cache": every offline entry with its files, also running and waiting downloads. A running
 * download notices that its entry is gone and keeps nothing. The settings stay. */
export async function clearOffline() {
  for (const e of await idbAll<OfflineEntry>("offline")) {
    await idbDel("offline", e.key);
    await idbDel("items", e.key);
  }
  await caches.delete(OFFLINE_CACHE); // also parts left over from earlier removals
  notify();
}

let running = false;
async function process() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      if (!online) break;
      const next = (await offlineList())
        .filter((e) => e.status === "queued" || e.status === "missing")
        .sort((a, b) => (a.added < b.added ? -1 : a.added > b.added ? 1 : 0))[0];
      if (!next) break;
      await fetchOne(next);
    }
  } finally {
    running = false;
  }
}

async function fetchOne(e: OfflineEntry) {
  e.status = "loading";
  e.progress = 0;
  await idbPut("offline", e.key, e);
  live = e;
  notify();
  try {
    await fetchParts(e);
  } finally {
    live = null;
  }
}

async function fetchParts(e: OfflineEntry) {
  const it = await idbGet<Item>("items", e.key);
  if (it) await saveCover(it);
  const parts = it?.parts && it.parts.length > 1 ? it.parts : null;
  const total = parts ? parts.reduce((s, p) => s + p.duration_ms, 0) : 1;
  let done = 0, bytes = 0, last = 0;
  let q: { delivered?: Quality; transcoded?: boolean } | null = null;
  // One file, or each part of a book. The server converts hi-res FLAC to 48 kHz for the
  // car (cached 24/96 does not play there).
  for (const [i, p] of (parts ?? [null]).entries()) {
    const url = `/api/v1/stream/${encodeURIComponent(e.key)}?profile=tesla-offline${p ? `&part=${i}` : ""}`;
    const share = p ? p.duration_ms / total : 1;
    // Parts saved before (an interrupted or failed download) are kept, as in the app.
    const have = p ? await (await caches.open(OFFLINE_CACHE)).match(offlineUrl(partKey(e.key, i))) : undefined;
    if (have) {
      bytes += (await have.blob()).size;
      done += share;
      continue;
    }
    const { blob, report } = await download(url, {
      onProgress: (b, t) => {
        e.progress = done + (t ? (b / t) * share : 0);
        e.bytes = bytes + b;
        if (Date.now() - last > 500) {
          last = Date.now();
          notify();
        }
      },
    });
    if (!(await offlineEntry(e.key))) return; // removed meanwhile
    if (!blob || !report.ok) {
      Object.assign(e, { status: "error", error: report.error ?? "download failed" });
      await idbPut("offline", e.key, e);
      return notify();
    }
    await storeOffline(p ? partKey(e.key, i) : e.key, blob);
    q ??= report.quality ? JSON.parse(report.quality) : null;
    bytes += blob.size;
    done += share;
  }
  Object.assign(e, { status: "done", progress: 1, bytes, delivered: q?.delivered ?? e.source, transcoded: !!q?.transcoded });
  await idbPut("offline", e.key, e);
  notify();
}

/// After start: titles the browser removed from the cache are marked and fetched again.
export async function checkOffline() {
  const cache = await caches.open(OFFLINE_CACHE);
  for (const e of await offlineList()) {
    if (e.status === "loading") e.status = "queued";
    const it = await idbGet<Item>("items", e.key);
    const keys = it?.parts && it.parts.length > 1 ? it.parts.map((p) => partKey(e.key, p.index)) : [e.key];
    if (e.status === "done") {
      for (const k of keys) if (!(await cache.match(offlineUrl(k)))) e.status = "missing";
    }
    await idbPut("offline", e.key, e);
  }
  notify();
  onConnection(() => online && void process());
  void process();
  void missingCovers();
}

/** Titles saved before covers were saved (up to 0.1.8) get theirs while the server answers. */
async function missingCovers() {
  if (!online) return;
  for (const e of await offlineList()) {
    const it = e.status === "done" ? await idbGet<Item>("items", e.key) : undefined;
    if (it && !(await hasCover(ownCover(e.key)))) await saveCover(it);
  }
}

export async function retryFailed() {
  for (const e of await offlineList()) {
    if (e.status === "error") await idbPut("offline", e.key, { ...e, status: "queued" });
  }
  void process();
}
