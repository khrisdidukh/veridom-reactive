// AI inspector: on-chain events trigger a neural network, and its verdict drives the reactive contract.
//
//   journal InspectionRequested(planId, stage, photoUrl, photoHash)
//     -> download the photo, check its sha256 against photoHash
//     -> CLIP scores the photo against every stage description of the plan (+ distractors)
//     -> journal.postVerdict(planId, stage, approved, confidenceBps, evidenceHash, model)
//     -> PaymentAutopilot on Reactive Network counts the verdict as a sign-off (or a rejection)
//
// The full evidence (all scores) is saved to inspector/evidence/ and its keccak256 goes on-chain.
// Usage: npm run inspector -- --network testnet [--once]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ethers } from "ethers";
import { ROOT, networkName, loadDeployment, artifact, wallet, provider, txUrl, sleep, log } from "../scripts/common.mjs";
import { inspect, MODEL } from "./clip.mjs";

const network = networkName();
const once = process.argv.includes("--once");
const d = loadDeployment(network);
const journalChain = d.chains.journal;
const vaultChain = d.chains.vault;
const me = wallet("inspector", provider(journalChain), { create: true });
const journal = new ethers.Contract(d.contracts.journal, artifact("SiteJournal").abi, me);
const vault = new ethers.Contract(d.contracts.vault, artifact("EscrowVault").abi, provider(vaultChain));
const EVIDENCE = path.join(ROOT, "inspector", "evidence");
const STATE = path.join(ROOT, "inspector", `state.${network}.json`);
const CHUNK = 2000;

const plans = new Map();

async function planInfo(planId) {
  if (plans.has(planId)) return plans.get(planId);
  const topic = ethers.toBeHex(planId, 32);
  const [created] = await vault.queryFilter(vault.filters.PlanCreated(planId), d.fromBlocks.vault);
  const [labels] = await vault.queryFilter(vault.filters.PlanLabels(planId), d.fromBlocks.vault);
  if (!created || !labels) return null;
  const info = {
    aiInspector: created.args.rules.aiInspector,
    titles: [...labels.args.stageTitles],
    checks: labels.args.aiChecks.length ? [...labels.args.aiChecks] : [...labels.args.stageTitles],
    topic,
  };
  plans.set(planId, info);
  return info;
}

/// Finds the photo: first a local copy with the same sha256 (web/photos), then the URL.
async function photo(url, expectedHash) {
  const dir = path.join(ROOT, "web", "photos");
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const bytes = fs.readFileSync(path.join(dir, f));
    if ("0x" + crypto.createHash("sha256").update(bytes).digest("hex") === expectedHash) return bytes;
  }
  const res = await fetch(url, { headers: { "user-agent": "veridom-autopilot-inspector/1.0" } });
  if (!res.ok) throw new Error(`cannot download ${url}: ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = "0x" + crypto.createHash("sha256").update(bytes).digest("hex");
  if (expectedHash !== ethers.ZeroHash && got !== expectedHash) throw new Error("photo does not match its on-chain hash");
  return bytes;
}

async function handle(ev) {
  const { planId, stage, photoUrl, photoHash } = ev.args;
  const info = await planInfo(planId);
  if (!info) return log(`plan ${planId}: not found on the vault, skipping`);
  if (info.aiInspector.toLowerCase() !== me.address.toLowerCase()) {
    return log(`plan ${planId}: uses another inspector (${info.aiInspector}), skipping`);
  }
  log(`plan ${planId} stage ${stage} "${info.titles[stage]}": checking ${photoUrl}`);

  let result;
  try {
    result = await inspect(await photo(photoUrl, photoHash), info.checks, Number(stage));
  } catch (e) {
    result = { approved: false, confidenceBps: 0, best: `error: ${e.message}`, scores: [] };
  }
  const evidence = {
    planId: planId.toString(),
    stage: Number(stage),
    stageTitle: info.titles[stage],
    expected: info.checks[stage],
    photoUrl,
    photoHash,
    requestTx: ev.transactionHash,
    model: MODEL,
    approved: result.approved,
    confidenceBps: result.confidenceBps,
    best: result.best,
    scores: result.scores,
    inspector: me.address,
    at: new Date().toISOString(),
  };
  const json = JSON.stringify(evidence, null, 2);
  const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes(json));
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE, `${network}-plan${planId}-stage${stage}-${ev.transactionHash.slice(2, 10)}.json`), json + "\n");

  const tx = await journal.postVerdict(planId, stage, result.approved, result.confidenceBps, evidenceHash, MODEL);
  await tx.wait();
  log(
    `  ${result.approved ? "APPROVED" : "REJECTED"} (${(result.confidenceBps / 100).toFixed(1)} %), best match: "${result.best}"  ${txUrl(journalChain, tx.hash)}`,
  );
}

async function main() {
  log(`AI inspector ${me.address} on ${journalChain.name}, model ${MODEL}`);
  // The saved position only counts for the same journal deployment (a redeploy starts from its own block).
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(STATE, "utf8")); } catch {}
  let from = saved && saved.journal === d.contracts.journal && saved.next >= d.fromBlocks.journal ? saved.next : d.fromBlocks.journal;
  for (;;) {
    const head = await provider(journalChain).getBlockNumber();
    while (from <= head) {
      const to = Math.min(head, from + CHUNK - 1);
      const events = await journal.queryFilter(journal.filters.InspectionRequested(), from, to);
      for (const ev of events) await handle(ev);
      from = to + 1;
      fs.writeFileSync(STATE, JSON.stringify({ journal: d.contracts.journal, next: from }));
    }
    if (once) return;
    await sleep(2000);
  }
}

main().catch((e) => {
  console.error(e.shortMessage || e.message || e);
  process.exit(1);
});
