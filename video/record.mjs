// Records the demo video (1080p: every page laid out as 1280x720 and rendered at 1.5x zoom, captions burned in) from the live web app and block explorers.
// Writes video/veridom-autopilot.mp4 (1080p) and video/veridom-autopilot-small.mp4 (under 10 MB).
// Prerequisites: a finished `npm run demo` and `npm run trace` for the network, and `npm run web` running.
// Usage: node video/record.mjs --network testnet   ->  video/veridom-autopilot.mp4
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { ROOT, networkName, arg } from "../scripts/common.mjs";

const PW = process.env.PLAYWRIGHT_MODULE || "/opt/npm-tools/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);

const network = networkName();
const APP = arg("app", `http://localhost:5173/?network=${network}`);
const OUT = arg("out", path.join(ROOT, "video", "veridom-autopilot.mp4"));
const demo = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", `${network}-demo.json`), "utf8"));
const trace = JSON.parse(fs.readFileSync(path.join(ROOT, "web", `trace.${network}.json`), "utf8"));
const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", `${network}.json`), "utf8"));
const plans = demo.steps.filter((s) => s.step === "createPlan").map((s) => s.plan);
const [planA, planB] = plans;
const card = (q) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) for (const x of [].concat(v)) sp.append(k, x);
  return `${pathToFileURL(path.join(ROOT, "video", "card.html"))}?${sp}`;
};

// Pick explorer examples: the paid-late stage (release with penalty) and its callback.
const releaseLoops = trace.loops.filter((l) => String(l.plan) === planA && l.callbacks.some((c) => c.fn === "release" && c.tx));
const payLoop = releaseLoops[1] ?? releaseLoops[0];
const evidenceDir = path.join(ROOT, "inspector", "evidence");
const evidence = fs.readdirSync(evidenceDir).filter((f) => f.startsWith(`${network}-plan${planA}-`)).map((f) => JSON.parse(fs.readFileSync(path.join(evidenceDir, f), "utf8")));

const VIDEO_EXPLORER = { 84532: "https://base-sepolia.blockscout.com", 11155111: "https://eth-sepolia.blockscout.com" };

const browser = await chromium.launch({ proxy: process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "localhost,127.0.0.1" } : undefined });
const tmp = fs.mkdtempSync(path.join(ROOT, "video", ".rec-"));
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, recordVideo: { dir: tmp, size: { width: 1920, height: 1080 } } });
// Screencasts ignore deviceScaleFactor, so pages are zoomed instead: a 1280x720 layout, sharp at 1080p.
const ZOOM = "1.5";
await ctx.addInitScript((z) => {
  const set = () => { if (document.documentElement) document.documentElement.style.zoom = z; };
  set();
  document.addEventListener("DOMContentLoaded", set);
}, ZOOM);
const page = await ctx.newPage();
const wait = (s) => page.waitForTimeout(s * 1000);

async function caption(text) {
  await page.evaluate((t) => {
    let n = document.getElementById("__cap");
    if (!n) {
      n = document.createElement("div");
      n.id = "__cap";
      n.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:99999;background:rgba(28,41,51,.94);color:#f8faf8;font:600 25px/1.3 Archivo,system-ui,sans-serif;padding:16px 40px 20px;border-top:5px solid #e3a800;transition:opacity .25s";
      document.body.append(n);
    }
    n.textContent = t;
    n.style.opacity = t ? "1" : "0";
  }, text);
}

async function zoom() {
  await page.evaluate((z) => { document.documentElement.style.zoom = z; }, ZOOM).catch(() => {});
}

async function go(url, settle = 1.5, waitText = null) {
  // Block explorers keep the network busy, so for them "load" plus the settle time is enough.
  const local = url.startsWith("http://localhost") || url.startsWith("file:");
  await page.goto(url, { waitUntil: local ? "networkidle" : "load", timeout: local ? 90000 : 45000 }).catch(() => {});
  await zoom();
  if (waitText) await page.waitForFunction((t) => document.body && document.body.innerText.includes(t), waitText, { timeout: 30000 }).catch(() => {});
  await wait(settle);
}

async function scrollTo(selector, offset = 90) {
  await page.evaluate(([s, o]) => {
    const e = document.querySelector(s);
    if (e) window.scrollTo({ top: e.getBoundingClientRect().top + window.scrollY - o, behavior: "smooth" });
  }, [selector, offset]);
  await wait(1.2);
}

async function waitForPlan() {
  await page.waitForSelector("#plan:not([hidden]) #board .row", { timeout: 90000 });
  await wait(1);
}

// 1. Title
await go(card({ h: "Construction payments that run themselves", p: "Veridom Autopilot: a reactive contract on Reactive Network pays a builder stage by stage, keeps the deadlines and holds the retention. Nobody has to press a button.", s: "Reactive Omni Buildathon · Set It and Forget It · Reactive Meets AI" }), 0.5);
await wait(6);

// 2. Problem
await go(card({ h: "Why I need it", li: ["I'm about to build a house in Lower Austria.", "Paying a builder takes two to three years of instalments.", "Each one needs a sign-off, a deadline check, a decision about penalties and disputes,", "and part of the money is held until the warranty ends."], s: "I want to set those rules once and stop watching the calendar." }), 0.5);
await wait(11);

// 3. Setup
await go(`${APP}#setup`);
await page.waitForSelector("#view-setup:not([hidden]) .tpl", { timeout: 60000 });
await caption("Pick a template: a new house in Austrian stages, interior works, or one job with a deadline.");
await page.click('label.tpl:has(input[value="interior"])');
await wait(3);
await page.fill("#f-name", "Interior works");
await page.type("#f-contractor", demo.roles.contractor, { delay: 12 });
await page.type("#f-supervisor", demo.roles.supervisor, { delay: 12 });
await caption("Who builds, who signs off on site, a budget and a start date. That is all a homeowner fills in.");
await wait(4);
await scrollTo(".preview", 20);
await caption("The rules read back in plain words. One payment funds the escrow on Base Sepolia and arms the autopilot.");
await wait(8);

// 4. Plan A
await go(`${APP}&plan=${planA}#watch`, 2);
await waitForPlan();
await caption(`A real plan on Base Sepolia and Reactive Lasna. After funding, nobody touched a payment button.`);
await wait(5);
await scrollTo("#board", 20);
await caption("Stage 2 was signed off late. The cron flagged it overdue, and the payout sent a 2 % penalty back to the homeowner.");
await wait(7);
await caption("Stage 3 was signed off during a dispute: frozen until it was resolved, then paid in the same minute.");
await wait(6);
await scrollTo("#trail", 20);
await caption("Every row is one loop: the event that woke the autopilot, its decision on Reactive Network, and the callback on Base Sepolia.");
await wait(7);
await page.mouse.wheel(0, 380);
await wait(2);
await caption("Sign-offs, AI verdicts, disputes, the handover and clock ticks all arrive at the same react() and are decided on-chain.");
await page.mouse.wheel(0, 380);
await wait(6);

// 5. Explorers
if (payLoop && dep.chains.reactive.explorer) {
  await go(`${dep.chains.reactive.explorer}/tx/${payLoop.reactiveTx}`, 3);
  await caption("The reactive transaction on Reactive Lasna: the supervisor's late sign-off came in, the payout was ordered with the penalty.");
  await wait(8);
  const cb = payLoop.callbacks.find((c) => c.fn === "release" && c.tx);
  // Basescan shows a bot check to headless browsers; Blockscout shows the same transaction without one.
  const vaultExplorer = VIDEO_EXPLORER[dep.chains.vault.chainId] ?? dep.chains.vault.explorer;
  await go(`${vaultExplorer}/tx/${cb.tx}`, 1.5, "Success");
  await caption("And the callback it caused on Base Sepolia: the callback proxy delivered it to the gateway, and the vault paid the contractor.");
  await wait(5);
  if (VIDEO_EXPLORER[dep.chains.vault.chainId]) {
    await go(`${vaultExplorer}/tx/${cb.tx}?tab=internal`, 1, "Delegate call");
    await page.mouse.wheel(0, 260);
    await wait(1);
    await caption("The money moved inside that callback: the payout to the contractor and the late penalty back to the homeowner.");
    await wait(6);
  }
}

// 6. AI
const wrong = evidence.find((e) => !e.approved);
const right = evidence.filter((e) => e.approved).at(-1);
if (wrong && right) {
  // Embedded, so the slide does not depend on where the photos are hosted.
  const img = (url) => `data:image/jpeg;base64,${fs.readFileSync(path.join(ROOT, "web", "photos", url.split("/").pop())).toString("base64")}`;
  await page.setContent(`<!doctype html><html><head><link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,300..800&display=swap" rel="stylesheet"><style>
    body{margin:0;background:#eef1ee;color:#1c2933;font-family:Archivo,sans-serif;padding:36px 56px}
    h1{font-size:36px;margin:0 0 6px;font-variation-settings:"wdth" 125}p{margin:0 0 22px;font-size:19px;color:#44535d}
    .g{display:grid;grid-template-columns:1fr 1fr;gap:36px}.c img{width:100%;height:300px;object-fit:cover;border:2px solid #1c2933;border-radius:4px}
    .v{font-size:24px;font-weight:800;margin:10px 0 2px}.ok{color:#2e7a57}.no{color:#b23a2e}.s{font-size:16px;color:#44535d}</style></head><body>
    <h1>AI inspector: CLIP checks the site photo</h1><p>Stage “${right.stageTitle}”: the model compares the photo with every stage of the plan and with distractors.</p>
    <div class="g"><div class="c"><img src="${img(wrong.photoUrl)}"><div class="v no">Rejected</div><div class="s">best match: “${wrong.best}”<br>confidence for this stage: ${(wrong.confidenceBps / 100).toFixed(1)} %</div></div>
    <div class="c"><img src="${img(right.photoUrl)}"><div class="v ok">Approved</div><div class="s">best match: “${right.best}”<br>confidence: ${(right.confidenceBps / 100).toFixed(1)} %</div></div></div></body></html>`);
  await zoom();
  await wait(2);
  await caption("Reactive Meets AI: a wrong photo is rejected; the right one counts as a sign-off, next to the supervisor's.");
  await wait(9);
}

// 7. Plan B
if (planB) {
  await go(`${APP}&plan=${planB}#watch`, 2);
  await waitForPlan();
  await caption("The window job was never signed off. The clock flagged it, then cancelled the plan and refunded the homeowner.");
  await wait(7);
  await scrollTo("#trail", 20);
  await wait(5);
}

// 8. How
await go(`${APP}#how`, 2);
await page.waitForSelector("#view-how:not([hidden])", { timeout: 60000 });
await caption("The clock is a cron subscription the autopilot switches on only while a deadline or a warranty is running.");
await wait(9);

// 9. Close
await caption("");
await go(card({ h: "Set it once. Forget it.", li: ["27 Foundry tests, including the 900k reactive gas cap", "Every loop traced with explorer links in docs/TRANSACTIONS.md", "Runs locally with an Omni emulator in three commands"], s: "github.com/khrisdidukh/veridom-reactive" }), 0.5);
await wait(7);

await ctx.close();
await browser.close();
const webm = fs.readdirSync(tmp).find((f) => f.endsWith(".webm"));
const src = path.join(tmp, webm);
const vf = ["-vf", "scale=1920:1080:flags=lanczos,setsar=1"];
execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, ...vf, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-preset", "medium", "-r", "30", "-movflags", "+faststart", OUT]);
const dur = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", OUT]).toString().trim());
// Small copy: two-pass-free bitrate target so it stays under 10 MB (9.2 MB budget, no audio track).
const SMALL = OUT.replace(/\.mp4$/, "-small.mp4");
const kbps = Math.max(250, Math.floor((9.2 * 8 * 1024) / dur));
execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, ...vf, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-b:v", `${kbps}k`, "-maxrate", `${kbps}k`, "-bufsize", `${kbps * 2}k`, "-preset", "slow", "-r", "30", "-movflags", "+faststart", SMALL]);
fs.rmSync(tmp, { recursive: true, force: true });
const mb = (f) => (fs.statSync(f).size / 1048576).toFixed(1);
console.log(`${OUT}  ${dur.toFixed(1)} s  ${mb(OUT)} MB`);
console.log(`${SMALL}  ${mb(SMALL)} MB`);
