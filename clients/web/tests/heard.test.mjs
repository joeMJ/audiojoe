// Headless test (user 2026-12-26):
//  A  an episode played to its end leaves "Continue" for good and the next one plays;
//  B  the same with the button "Next podcast" in the middle of an episode;
//  C  the last episode ends with nothing after it: minimising does not bring it back, play starts it again;
//  D  an album: the next title starts at once in the "ended" event, also when the browser refuses the
//     first start; it was saved ahead, and the title before it leaves the cache again.
//
//   AUDIOJOE_URL=https://audio.example.org CRED=/path/credentials.json node tests/heard.test.mjs

import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import puppeteer from "puppeteer-core";

const base = process.env.AUDIOJOE_URL;
const cred = JSON.parse(readFileSync(process.env.CRED, "utf8"));
const FEED = "https://feeds.lagedernation.org/feeds/ldn-mp3.xml";
function totp(secret, t = Date.now() / 1000) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secret.replace(/=+$/, "")) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(t / 30)));
  const h = createHmac("sha1", key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "✔" : "✖"} ${name}${detail ? ` – ${detail}` : ""}`);
  if (!cond) failed++;
};

const browser = await puppeteer.launch({ executablePath: "/usr/bin/chromium", headless: true,
  args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required", "--lang=de-DE"] });
const page = await browser.newPage();
await page.setViewport({ width: 773, height: 601 });
await page.evaluateOnNewDocument(() => {
  Object.defineProperty(navigator, "language", { get: () => "de-DE" });
  // Every start of the player, and whether it came directly out of the "ended" event.
  window.starts = [];
  window.refuse = 0;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    window.theAudio = this;
    const refused = window.refuse > 0;
    window.starts.push({ src: decodeURIComponent(this.src), inEnded: window.event?.type === "ended", refused });
    if (refused) {
      window.refuse--;
      return Promise.reject(new DOMException("refused by the test", "NotAllowedError"));
    }
    return play.call(this);
  };
});
const waitText = (s, timeout = 30000) => page.waitForFunction((x) => document.body.innerText.replace(/­/g, "").includes(x), { timeout, polling: 250 }, s);
const nav = (l) => page.evaluate((l) => [...document.querySelectorAll("nav button")].find((b) => b.innerText.replace(/­/g, "").includes(l)).click(), l);
const call = (method, path, body) => page.evaluate(async (m, p, b) => {
  const r = await fetch(`/api/v1${p}`, { method: m, headers: b ? { "content-type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: r.headers.get("content-type")?.includes("json") ? await r.json() : null };
}, method, path, body);
const list = async () => (await call("GET", "/lists/podcasts")).body.map((e) => e.key);
const heard = async (k) => (await call("GET", `/playback/${encodeURIComponent(k)}`)).body?.finished;
const playing = () => page.evaluate(() => document.querySelector(".ctrl .play")?.innerText === "❚❚");
const plays = (key, timeout = 60000) => page.waitForFunction((k) => window.theAudio && !window.theAudio.paused && window.theAudio.currentTime > 0.5
  && decodeURIComponent(window.theAudio.src).includes(k), { timeout, polling: 200 }, key);
/** Close to the end, the rest plays out. */
const nearEnd = () => page.evaluate(async () => {
  const a = window.theAudio;
  for (let i = 0; i < 100 && !(a.duration > 0 && Number.isFinite(a.duration)); i++) await new Promise((r) => setTimeout(r, 100));
  a.currentTime = a.duration - 12;
});
const saved = (key) => page.evaluate(async (k) => !!(await (await caches.open("audiojoe-offline-v1")).match(`/offline/${encodeURIComponent(k)}`)), key);

try {
  await page.goto(base, { waitUntil: "networkidle0" });
  await sleep((30 - (Date.now() / 1000) % 30 + 1) * 1000);
  const inputs = await page.$$("form input");
  await inputs[0].type(cred.username);
  await inputs[1].type(cred.password);
  await inputs[2].type(totp(cred.totp_secret));
  await page.click("form button");
  await waitText("Server");

  // ------------------------------------------------------------ A, B, C: episodes
  const sub = await call("POST", "/podcasts", { feed_url: FEED });
  const eps = (await call("GET", `/podcasts/${sub.body.id}/episodes?limit=200`)).body.filter((e) => e.size && e.title && e.duration_ms > 120000)
    .sort((a, b) => a.size - b.size).slice(0, 3);
  for (const k of await list()) await call("DELETE", `/lists/podcasts/${encodeURIComponent(k)}`);
  for (const e of eps) await call("POST", "/lists/podcasts", { key: e.key, title: e.title, subtitle: "" });
  const [a, b, c] = eps.map((e) => e.key);
  console.log(`  A ${eps[0].title} · B ${eps[1].title} · C ${eps[2].title}`);
  await nav("Weiter");
  await waitText(eps[0].title.slice(0, 20));
  await page.evaluate(() => document.querySelector("main .item button.big:last-child").click());
  await plays(a);
  await nearEnd();
  await plays(b, 90000);
  const s = await page.evaluate(() => window.starts.at(-1));
  check("A: the next episode starts directly at the end", s.inEnded, s.src.split("/").at(-1));
  // The next save (10 s) brought the old one back before.
  await sleep(13000);
  let l = await list();
  check("A: the episode played to its end is heard and gone from the list", (await heard(a)) === true && !l.includes(a), l.join(", "));
  check("A: the next one is in the list and plays", l.includes(b) && (await playing()));

  await page.waitForFunction(() => document.querySelector("button.next") && !document.querySelector("button.next").disabled, { timeout: 15000 });
  await page.evaluate(() => document.querySelector("button.next").click());
  await plays(c);
  await sleep(13000);
  l = await list();
  check("B: “Next podcast” – the episode left is heard and gone from the list", (await heard(b)) === true && !l.includes(b), l.join(", "));

  await nearEnd();
  await page.waitForFunction(() => window.theAudio.ended, { timeout: 60000, polling: 200 });
  await sleep(2000);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await sleep(12000);
  l = await list();
  check("C: nothing after it, minimised – stays heard and out of the list", (await heard(c)) === true && !l.includes(c), l.join(", "));
  await page.evaluate(() => { delete document.hidden; document.querySelector(".ctrl .play").click(); });
  await plays(c);
  await sleep(12000);
  const again = await page.evaluate(() => window.theAudio.currentTime);
  l = await list();
  check("C: play starts it again from the beginning, it counts again", again > 5 && again < 40 && l.includes(c), `${Math.round(again)} s, ${l.join(", ")}`);

  // ------------------------------------------------------------ D: album
  await nav("Musik");
  await page.waitForSelector("main .list .item.tap", { timeout: 60000 });
  await page.evaluate(() => [...document.querySelectorAll("main .list .item.tap")].find((r) => /(\d+) Titel/.exec(r.innerText)?.[1] >= 4).click());
  await waitText("Album abspielen");
  await page.evaluate(() => [...document.querySelectorAll("main button")].find((b) => b.innerText === "Album abspielen").click());
  await page.waitForFunction((k) => window.theAudio && !decodeURIComponent(window.theAudio.src).includes(k) && window.theAudio.currentTime > 1, { timeout: 60000, polling: 200 }, c);
  const q = await page.evaluate(() => JSON.parse(localStorage.getItem("aj_queue")).queue.map((x) => ({ key: x.key, rate: x.quality?.sample_rate ?? 0 })));
  console.log(`  D ${q.slice(0, 3).map((x) => `${x.key} ${x.rate} Hz`).join(" · ")}`);
  const low = (i) => q[i].rate <= 48000;
  const waitSaved = async (k) => { for (let i = 0; i < 90 && !(await saved(k)); i++) await sleep(1000); return saved(k); };
  check("D: the next title is saved while the first one plays (hi-res only in the car)", (await waitSaved(q[1].key)) === low(1));
  check("D: only the next one", !(await saved(q[2].key)));
  await page.evaluate(() => { window.starts.length = 0; window.refuse = 1; });
  await nearEnd();
  await plays(q[1].key, 60000);
  const st = await page.evaluate(() => window.starts);
  check("D: at the end the next title starts at once, from the copy", st[0]?.inEnded && st[0].src.includes(low(1) ? "/offline/" : "/stream/"), JSON.stringify(st));
  check("D: refused once – started again by itself", st[0]?.refused && st.length === 2 && !st[1].refused);
  await sleep(3000);
  check("D: the title before is saved as heard", (await heard(q[0].key)) === true);
  check("D: then the one after it is saved ahead", (await waitSaved(q[2].key)) === low(2));
  await page.evaluate(() => window.starts.length = 0);
  await nearEnd();
  await plays(q[2].key, 60000);
  for (let i = 0; i < 30 && (await saved(q[1].key)); i++) await sleep(1000);
  check("D: a title saved ahead leaves the cache once it has played", !(await saved(q[1].key)));
  // Saved by the user meanwhile: stays.
  await page.evaluate(() => document.querySelector("#cache").click());
  await waitSaved(q[3].key);
  const kept = await page.evaluate((k) => new Promise((res) => {
    const o = indexedDB.open("audiojoe");
    o.onsuccess = () => { const g = o.result.transaction("offline").objectStore("offline").get(k); g.onsuccess = () => res(g.result ?? null); };
  }), q[3].key);
  check("D: saved with the cache pill – belongs to the user", kept && !kept.ahead, JSON.stringify(kept)?.slice(0, 160));
  await page.evaluate(() => window.theAudio.pause());
} catch (e) {
  check(`aborted: ${e.message}`, false);
}
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
