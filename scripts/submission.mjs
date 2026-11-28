// Writes the DoraHacks BUIDL text, filled with the real addresses and transactions of a network.
// Usage: node scripts/submission.mjs --network testnet [--out path.md] [--video https://youtu.be/...]
import fs from "node:fs";
import path from "node:path";
import { ROOT, networkName, arg, loadDeployment } from "./common.mjs";

const network = networkName();
const PENDING = "(pending: filled in by `npm run finish` after the testnet run)";
let d;
try {
  d = loadDeployment(network);
} catch {
  const c = (name, chainId) => ({ name, chainId, explorer: "" });
  d = { pending: true, chains: { reactive: c("Reactive Lasna", 5318007), journal: c("Base Sepolia", 84532), vault: c("Base Sepolia", 84532) }, contracts: { autopilot: PENDING, journal: PENDING, vault: PENDING, gateway: PENDING } };
}
// AI verdicts of this network's run (inspector/evidence/<network>-plan<id>-stage<n>-*.json), in time order.
const evDir = path.join(ROOT, "inspector", "evidence");
const verdicts = (fs.existsSync(evDir) ? fs.readdirSync(evDir) : [])
  .filter((f) => f.startsWith(`${network}-`) && f.endsWith(".json"))
  .map((f) => JSON.parse(fs.readFileSync(path.join(evDir, f), "utf8")))
  .sort((a, b) => String(a.at).localeCompare(String(b.at)));
const okPct = verdicts.filter((v) => v.approved).map((v) => `${Math.round(v.confidenceBps / 100)} %`);
const rejected = verdicts.find((v) => !v.approved);
const aiLine = okPct.length && rejected
  ? `In the testnet run the model approved the right photos (${okPct.join(", ")}) and rejected ${rejected.photoUrl.split("/").pop()} submitted as "${rejected.stageTitle}".`
  : `In the local run the model approved the right photos (99 %, 74 %, 97 %) and rejected a wiring photo submitted as "Screed poured".`;
const tracePath = path.join(ROOT, "web", `trace.${network}.json`);
const trace = fs.existsSync(tracePath) ? JSON.parse(fs.readFileSync(tracePath, "utf8")) : { loops: [] };
const out = arg("out", path.join(ROOT, "submission", "veridom-reactive-submission.md"));
const video = arg("video", "(pending: YouTube link, added after upload)");
const { reactive: R, journal: J, vault: V } = d.chains;
const repo = "https://github.com/khrisdidukh/veridom-reactive";
const app = "https://khrisdidukh.github.io/veridom-reactive/";
const tx = (c, h) => (c.explorer ? `${c.explorer}/tx/${h}` : h);
const addr = (c, a) => (d.pending ? "" : c.explorer ? ` — ${c.explorer}/address/${a}` : "");
const chainByName = (n) => [R, J, V].find((c) => c.name === n) ?? R;

// One loop of each kind, in story order.
const order = ["release", "flagOverdue", "cancel", "setFrozen", "startWarranty", "releaseRetention"];
const picked = [];
for (const fn of order) {
  const l = trace.loops.find((x) => x.callbacks.some((c) => c.fn === fn && c.tx) && !picked.includes(x));
  if (l) picked.push(l);
}
const late = trace.loops.filter((x) => x.callbacks.some((c) => c.fn === "release" && c.tx))[1];
if (late && !picked.includes(late)) picked.splice(1, 0, late);

const loopLines = picked.map((l, i) => {
  const c = l.callbacks.find((x) => x.tx);
  const what = l.decisions.map((s) => s.split(": ").slice(1).join(": ")).join("; ");
  return `${i + 1}. **${l.origin.name} → ${c.fn}** (plan ${l.plan}): ${what}
   - Origin: ${tx(chainByName(l.origin.chain), l.origin.tx)}
   - Reactive tx: ${tx(R, l.reactiveTx)}
   - Callback tx: ${tx(V, c.tx)} (${c.events.filter((e) => e !== "Ack").join(", ")})`;
}).join("\n");

const fullCount = trace.loops.filter((x) => x.callbacks.some((c) => c.tx)).length;
const cbCount = trace.loops.reduce((n, x) => n + x.callbacks.filter((c) => c.tx).length, 0);

const md = `# Veridom Autopilot — DoraHacks BUIDL submission (ready to paste)

Hackathon: Reactive Omni Buildathon. Each section below matches one field of the BUIDL form.

---

## BUIDL name
Veridom Autopilot

## Logo
\`submission/logo.png\` (480 × 480)

## Vision (short description)
Construction payments that run themselves. A homeowner sets the rules once; a reactive contract on Reactive Network pays each stage on sign-off, takes late penalties, refunds abandoned jobs, freezes during disputes and releases the retention after the warranty.

## Tracks
- **Set It and Forget It** (main)
- **Reactive Meets AI** (a CLIP neural network inspects site photos inside the loop)

## Links
- GitHub: ${repo}
- Live app: ${app}
- Demo video (under 3 minutes): ${video}
- Every loop with explorer links: ${repo}/blob/main/docs/TRANSACTIONS.md
- Parent product: https://veridom.space

## Deployed contract addresses
| Contract | Chain | Address |
|---|---|---|
| PaymentAutopilot (reactive contract) | ${R.name} (${R.chainId}) | ${d.contracts.autopilot}${addr(R, d.contracts.autopilot)} |
| SiteJournal (origin) | ${J.name} (${J.chainId}) | ${d.contracts.journal}${addr(J, d.contracts.journal)} |
| EscrowVault (origin + destination) | ${V.name} (${V.chainId}) | ${d.contracts.vault}${addr(V, d.contracts.vault)} |
| AutopilotGateway (callback contract) | ${V.name} (${V.chainId}) | ${d.contracts.gateway}${addr(V, d.contracts.gateway)} |

## Transaction hashes: the full loop (origin event → reactive transaction → callback)
${loopLines ? `${loopLines}

All ${trace.loops.length} reactive transactions and ${fullCount} full loops (${cbCount} callbacks) are listed in docs/TRANSACTIONS.md. Each callback there is matched exactly: the payload the reactive transaction requested equals the payload the callback proxy delivered.` : PENDING}

## Details (BUIDL description)

### The problem
I'm buying a plot in the Waldviertel, Lower Austria, and will build a house on it. A house build is paid in instalments over two to three years. Each one needs a sign-off, a check against a deadline, a decision about late penalties, a stop when something is disputed, and part of the money is held back until the warranty ends. Austria even has a legal template for it (Ratenplan B, § 10 BTVG: 10 · 30 · 20 · 12 · 17 · 9 %, the rest held for three years after handover), but in practice the homeowner still watches the calendar and moves the money by hand.

### What I built
Veridom Autopilot turns those rules into a reactive contract. The homeowner picks a template in the web app (new house in Austrian stages, interior works, or one job with a deadline), enters the contractor's and the site supervisor's addresses, a budget and a start date, reads the rules back in plain words, and funds the plan in one transaction. From then on:

- When the supervisor signs off a stage in the site journal (and, if the plan requires it, the AI inspector approves the photos), the autopilot pays that stage. Stages are paid in order.
- When a deadline passes without a sign-off, the network cron wakes the autopilot, which marks the stage overdue. The late penalty (per day, capped) is taken off the payout and returned to the homeowner.
- If the stage is still not done after the grace period, the autopilot cancels the plan and refunds everything not yet paid.
- If either party opens a dispute, every payment and every clock stops; when it is resolved, all open deadlines move back by the time lost.
- When both sign the handover, the warranty clock starts; an open defect holds the retention; when the warranty ends with no open defect, the retention is paid and the plan closes.
- Every payment is confirmed by the vault with an \`Ack\` event; without it, the autopilot sends the callback again (the vault ignores duplicates).

### How Reactive Network does the real work
- **Time.** Deadlines, grace periods and the warranty only work if something acts at the right moment. The autopilot subscribes to Reactive Network's cron only while some plan has a timer running, and unsubscribes when nothing is pending, so an idle autopilot costs nothing.
- **State across many events.** It mirrors each plan's rules from the vault's \`PlanCreated\` event and combines sign-offs from people, verdicts from a model, disputes, handover signatures and payment acknowledgements into one state machine.
- **A closed loop.** Callbacks go to a gateway contract that accepts only calls from the callback proxy requested by this autopilot. The vault acknowledges each payment, the autopilot listens for that acknowledgement, and the acknowledgement of one stage triggers the payout of the next if it was already signed off.
- **Traceable.** Each decision is a \`Decision\` event on Reactive Network with a plain-language reason and the origin chain and transaction hash. The web app shows every loop as event → reactive transaction → callback, with explorer links.

### Reactive Meets AI
The contractor posts a photo request to the site journal. An inspector service runs CLIP (Xenova/clip-vit-base-patch32, locally through ONNX Runtime, no API key) and scores the photo against each stage description of the plan and against distractors, then posts its verdict and the hash of the full scores on-chain. The autopilot counts it as a sign-off only if it comes from the plan's inspector address with enough confidence; a later rejection withdraws an earlier approval. ${aiLine}

### Craft
- 27 Foundry tests on a small Omni simulator (system contract that only emits events, callback proxy that injects the sender, cron ticks), including retries without double payment, forged callbacks, and the 900,000-gas cap of a reactive transaction (worst case measured ≈ 600k).
- The whole system runs locally in three commands with an Omni emulator (anvil + relayer), so anyone can try it without testnet funds.
- Escrowed money never pays callback fees: fees live in the gateway, prepaid from each plan's small gas budget. Homeowner and contractor can always settle directly on the vault, so funds never depend on the automation alone.
- Plain HTML/CSS/JS web app with no build step; the README explains the architecture, the loop and how to reproduce every transaction.

### Why it matters to me
This is the payment module of Veridom, my app for people who build their own house. I will use it for my own build.

### Tech
Solidity 0.8.30, Foundry, reactive-lib-omni, Reactive Lasna, Base Sepolia, ethers v6, transformers.js (CLIP, ONNX Runtime), Playwright for the demo recording.

## Team
Khrystyna Didukh — founder of Veridom (veridom.space), Vienna. GitHub: khrisdidukh. Solo entry.

## Other form fields (if shown)
- Category / tags: Infrastructure, DeFi automation, AI, Real-world payments
- Is this an AI agent? No: a reactive contract with an AI model (CLIP) inside the loop
- Project website: ${app}
- Social: https://x.com/KhDidukh · https://www.linkedin.com/in/khrystynadidukh358

## How to test (for judges)
1. Open ${app}, pick plan ${trace.loops[0]?.plan ?? 1} and look at the schedule and the loop table (explorer links in every row).
2. Run locally: \`git clone --recursive ${repo} && cd veridom-reactive && npm install && forge build && forge test\`, then \`npm run local\`, \`npm run deploy -- --network local\`, \`npm run demo -- --network local\`, \`npm run web\`.
`;

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, md);
console.log(`wrote ${out} (${picked.length} example loops)`);
