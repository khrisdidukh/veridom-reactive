// Scripted end-to-end demo on real chains (or the local emulator), in compressed time:
// a "day" lasts one minute, the warranty two minutes.
//
//   Plan A  "Interior works" (supervisor + AI inspector):
//     stage 0  photo -> AI approves -> supervisor signs -> autopilot pays
//     stage 1  AI approves, sign-off arrives after the deadline -> cron flags it overdue -> paid minus penalty
//     stage 2  homeowner opens a dispute -> frozen; wrong photo -> AI rejects; right photo -> AI approves;
//              supervisor signs -> nothing moves; dispute resolved -> unfrozen and paid at once
//     handover signed by both -> warranty clock -> retention released by the clock -> plan closed
//   Plan B  "One job with a deadline": nobody signs off -> overdue -> cancelled -> homeowner refunded
//
// Usage: npm run demo -- --network testnet   (starts the AI inspector as a child process)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { ethers } from "ethers";
import { ROOT, networkName, arg, loadDeployment, saveDeployment, writeWebConfig, artifact, wallet, provider, send, sleep, log } from "./common.mjs";
import { TEMPLATES, buildRules } from "../web/templates.js";

const network = networkName();
const d = loadDeployment(network);
const { journal: J, vault: V, reactive: R } = d.chains;
const MIN = 60n;
const PHOTO_BASE = arg("photo-base", "https://khrisdidukh.github.io/veridom-reactive/photos/");

const roles = Object.fromEntries(
  ["homeowner", "contractor", "supervisor", "inspector"].map((r) => [r, wallet(r, provider(J), { create: true })]),
);
const onVault = (w) => w.connect(provider(V));

const journalAbi = artifact("SiteJournal").abi;
const vaultAbi = artifact("EscrowVault").abi;
const autopilotAbi = artifact("PaymentAutopilot").abi;
const journalAs = (w) => new ethers.Contract(d.contracts.journal, journalAbi, w);
const vault = new ethers.Contract(d.contracts.vault, vaultAbi, provider(V));
const autopilot = new ethers.Contract(d.contracts.autopilot, autopilotAbi, provider(R));

// --resume continues an interrupted run with the same plans (steps already noted are skipped).
const RESUME = process.argv.includes("--resume");
const demoFile = path.join(ROOT, "deployments", `${network}-demo.json`);
const prev = RESUME && fs.existsSync(demoFile) ? JSON.parse(fs.readFileSync(demoFile, "utf8")) : null;
const run = {
  network,
  startedAt: new Date().toISOString(),
  roles: Object.fromEntries(Object.entries(roles).map(([k, w]) => [k, w.address])),
  steps: [],
};
if (prev) {
  run.startedAt = prev.startedAt;
  run.steps = prev.steps;
}
const noted = (step, plan, stage) =>
  run.steps.some((s) => s.step === step && (plan === undefined || s.plan === plan.toString()) && (stage === undefined || s.stage === stage));
function note(step, extra = {}) {
  run.steps.push({ step, at: new Date().toISOString(), ...extra });
  fs.writeFileSync(path.join(ROOT, "deployments", `${network}-demo.json`), JSON.stringify(run, null, 2) + "\n");
}

async function fundRoles() {
  if (network === "local") return; // the emulator funds every key in keys/
  // Gas money on the journal chain for every role; escrow money on the vault chain for the homeowner.
  const plan = [];
  for (const r of Object.keys(roles)) plan.push([J, r, "0.0008"]);
  plan.push([V, "homeowner", "0.0048"]); // plans A + B + their gas budgets, with a margin
  const merged = new Map();
  for (const [chain, r, amt] of plan) {
    const k = `${chain.chainId}:${r}`;
    merged.set(k, { chain, r, want: (merged.get(k)?.want ?? 0n) + ethers.parseEther(amt) });
  }
  for (const { chain, r, want } of merged.values()) {
    const p = provider(chain);
    const bal = await p.getBalance(roles[r].address);
    if (bal >= (want * 3n) / 4n) continue;
    await send(`fund ${r} on ${chain.name}`, chain, wallet("deployer", p).sendTransaction({ to: roles[r].address, value: want - bal }));
  }
}

function photoHash(file) {
  return "0x" + crypto.createHash("sha256").update(fs.readFileSync(path.join(ROOT, "web", "photos", file))).digest("hex");
}

async function waitVault(name, planId, pred = () => true, timeoutS = 900) {
  const p = provider(V);
  let from = Math.max(d.fromBlocks.vault, (await p.getBlockNumber()) - 3000);
  const t0 = Date.now();
  for (;;) {
    const head = await p.getBlockNumber();
    for (let a = from; a <= head; a += 2000) {
      const evs = await vault.queryFilter(vault.filters[name](planId), a, Math.min(head, a + 1999));
      const hit = evs.find(pred);
      if (hit) {
        log(`   vault: ${name}(${planId}) ${V.explorer ? `${V.explorer}/tx/${hit.transactionHash}` : hit.transactionHash}`);
        return hit;
      }
    }
    from = Math.max(from, head - 50);
    if (Date.now() - t0 > timeoutS * 1000) throw new Error(`timeout waiting for ${name}(${planId})`);
    await sleep(2500);
  }
}

async function waitDecision(planId, what, stage = null, timeoutS = 600) {
  const code = Number(await autopilot[`D_${what}`]());
  const p = provider(R);
  let from = (await p.getBlockNumber()) - 600;
  const t0 = Date.now();
  for (;;) {
    const head = await p.getBlockNumber();
    const evs = await autopilot.queryFilter(autopilot.filters.Decision(planId, code), Math.max(from, d.fromBlocks.reactive), head);
    const hits = evs.filter((e) => stage === null || Number(e.args.stage) === stage);
    if (hits.length) {
      const e = hits[hits.length - 1];
      log(`   reactive: ${what} "${e.args.why}" ${R.explorer ? `${R.explorer}/tx/${e.transactionHash}` : e.transactionHash}`);
      return e;
    }
    from = head - 30;
    if (Date.now() - t0 > timeoutS * 1000) throw new Error(`timeout waiting for decision ${what} on plan ${planId}`);
    await sleep(2000);
  }
}

async function untilTime(ts, label) {
  const p = provider(R);
  for (;;) {
    const now = (await p.getBlock("latest")).timestamp;
    if (BigInt(now) > ts) return;
    log(`   waiting ${Number(ts) - now + 1}s for ${label}`);
    await sleep(Math.min(15000, (Number(ts) - now + 2) * 1000));
  }
}

async function createPlan(templateId, rules, name) {
  const t = TEMPLATES[templateId];
  const total = rules.amounts.reduce((a, b) => a + b, 0n) + rules.retention;
  const gasBudget = ethers.parseEther(network === "local" ? "0.01" : "0.0003");
  const v = vault.connect(onVault(roles.homeowner));
  const rcpt = await send(`createPlan "${name}"`, V, v.createPlan(
    rules, name, t.stages.map((s) => s.title), t.useAi ? t.stages.map((s) => s.check) : [], gasBudget, { value: total + gasBudget },
  ));
  const ev = rcpt.logs.map((l) => { try { return vault.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "PlanCreated");
  const id = ev.args.planId;
  note("createPlan", { plan: id.toString(), tx: rcpt.hash });
  return id;
}

async function main() {
  log(`demo on ${network}`);
  if (!prev) await fundRoles();

  let inspector;
  if (!process.argv.includes("--no-inspector")) {
    inspector = spawn(process.execPath, [path.join(ROOT, "inspector", "inspector.mjs"), "--network", network], { stdio: "inherit" });
  }

  const now = BigInt((await provider(V).getBlock("latest")).timestamp);
  const made = run.steps.filter((s) => s.step === "createPlan").map((s) => BigInt(s.plan));
  const A = prev && made[0] !== undefined ? made[0] : await createPlan("interior", buildRules(TEMPLATES.interior, {
    contractor: roles.contractor.address,
    supervisor: roles.supervisor.address,
    aiInspector: roles.inspector.address,
    totalWei: ethers.parseEther("0.003"),
    start: now,
    stageSeconds: [5n * MIN, 8n * MIN, 12n * MIN],
    daySeconds: 60, // one "day" = one minute
    penaltyBps: 100, // 1 % per started "day" late, to make the penalty visible
    warrantySeconds: 2n * MIN,
    cancelGraceSeconds: 10n * MIN,
  }), "Interior works (demo)");
  d.featuredPlan = A.toString(); // the web app opens this plan first
  saveDeployment(network, d);
  writeWebConfig(network, d);
  const B = prev && made[1] !== undefined ? made[1] : await createPlan("single", buildRules(TEMPLATES.single, {
    contractor: roles.contractor.address,
    supervisor: roles.supervisor.address,
    totalWei: ethers.parseEther("0.0005"),
    start: now,
    stageSeconds: [150n],
    daySeconds: 60,
    cancelGraceSeconds: 60n,
  }), "Window installer (demo)");
  await waitDecision(A, "PLAN_ARMED");
  await waitDecision(B, "PLAN_ARMED");

  const contractorJ = journalAs(roles.contractor);
  const supervisorJ = journalAs(roles.supervisor);
  const homeownerJ = journalAs(roles.homeowner);
  const ask = async (stage, file, label) => {
    if (noted(`inspection ${label}`)) return log(`   (resume) inspection ${label} already sent`);
    const rc = await send(`requestInspection A/${stage} (${file})`, J, contractorJ.requestInspection(A, stage, PHOTO_BASE + file, photoHash(file)));
    note(`inspection ${label}`, { plan: A.toString(), stage, tx: rc.hash });
  };
  const signOff = async (plan, stage) => {
    if (noted("confirmStage", plan, stage)) return log(`   (resume) sign-off ${plan}/${stage} already sent`);
    const rc = await send(`confirmStage ${plan}/${stage}`, J, supervisorJ.confirmStage(plan, stage, ethers.ZeroHash, "signed off on site"));
    note("confirmStage", { plan: plan.toString(), stage, tx: rc.hash });
  };

  // Stage 0: AI + supervisor -> paid
  log("— stage 0: photo check, sign-off, payout");
  await ask(0, "wiring-rough-in.jpg", "stage0");
  await waitDecision(A, "SIGNOFF", 0);
  await signOff(A, 0);
  await waitVault("StagePaid", A, (e) => e.args.stage === 0n);

  // Stage 1: AI approves now, the supervisor signs late -> overdue flag by the clock, penalty on payout
  log("— stage 1: photo approved, sign-off comes late");
  await ask(1, "underfloor-heating.jpg", "stage1");
  const rules = await autopilot.stages(A, 1);
  await untilTime(rules.deadline, "the stage 1 deadline");
  await waitVault("StageOverdue", A, (e) => e.args.stage === 1n);
  await sleep(70_000); // a bit over one "day" late
  await signOff(A, 1);
  const paid1 = await waitVault("StagePaid", A, (e) => e.args.stage === 1n);
  log(`   penalty back to the homeowner: ${ethers.formatEther(paid1.args.penaltyToHomeowner)} ETH`);

  // Plan B never got a sign-off: by now the clock has flagged it and cancelled it.
  log("— plan B: missed deadline -> refund");
  await waitVault("PlanCancelled", B);

  // Stage 2: dispute freezes everything; AI rejects a wrong photo; resolve -> paid
  log("— stage 2: dispute, wrong photo, right photo, resolution");
  if (!noted("openDispute")) {
  const rcD = await send("openDispute A", J, homeownerJ.openDispute(A, "cracks in the screed edge"));
  note("openDispute", { plan: A.toString(), tx: rcD.hash });
  }
  await waitVault("FrozenChanged", A, (e) => e.args.frozen === true);
  await ask(2, "wiring-rough-in.jpg", "stage2-wrong");
  await waitDecision(A, "AI_REJECTED", 2);
  await ask(2, "screed.jpg", "stage2-right");
  await sleep(20_000);
  await signOff(A, 2);
  await waitDecision(A, "STAGE_APPROVED", 2);
  log("   approved, but frozen: nothing is paid");
  await sleep(10_000);
  if (!noted("resolveDispute")) {
  const rcR = await send("resolveDispute A", J, supervisorJ.resolveDispute(A, "edge repaired, checked on site"));
  note("resolveDispute", { plan: A.toString(), tx: rcR.hash });
  }
  await waitVault("FrozenChanged", A, (e) => e.args.frozen === false);
  await waitVault("StagePaid", A, (e) => e.args.stage === 2n);

  // Handover and warranty
  log("— handover, warranty clock, retention");
  await send("signHandover (homeowner)", J, homeownerJ.signHandover(A));
  await send("signHandover (contractor)", J, contractorJ.signHandover(A));
  await waitVault("WarrantyStarted", A);
  await waitVault("RetentionReleased", A);
  await waitDecision(A, "CLOSED");
  log(`clock subscribed: ${await autopilot.clockOn()} (should be false: nothing left to time)`);
  note("done");
  inspector?.kill();
  log("demo complete. Next: npm run trace -- --network " + network);
}

main().catch((e) => {
  console.error(e.shortMessage || e.message || e);
  process.exit(1);
});
