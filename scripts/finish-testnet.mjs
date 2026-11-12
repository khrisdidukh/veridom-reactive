// One command after the deployer wallet has testnet ETH:
//   lREACT + Base Sepolia funding -> deploy -> scripted demo with the AI inspector -> trace -> video -> submission text.
// Usage: node scripts/finish-testnet.mjs  (safe to re-run: skips steps that are already done)
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { ethers } from "ethers";
import { ROOT, PRESETS, wallet, provider, deploymentPath, log } from "./common.mjs";

const node = process.execPath;
const run = (args, opts = {}) => {
  log(`$ node ${args.join(" ")}`);
  const r = spawnSync(node, args, { cwd: ROOT, stdio: "inherit", ...opts });
  if (r.status !== 0) throw new Error(`failed: ${args.join(" ")}`);
};

const LASNA = PRESETS.testnet.reactive;
const BASE = PRESETS.testnet.vault;
const SEPOLIA = PRESETS["testnet-x"].journal;
const me = wallet("deployer", null).address;
const bal = async (c) => provider(c).getBalance(me);
const E = ethers.parseEther;

async function main() {
  let [lasna, base, sep] = await Promise.all([bal(LASNA), bal(BASE), bal(SEPOLIA)]);
  log(`balances: Lasna ${ethers.formatEther(lasna)} lREACT | Base Sepolia ${ethers.formatEther(base)} | Sepolia ${ethers.formatEther(sep)}`);

  // 1. Funding: need ~7 lREACT on Lasna and ~0.03 ETH on Base Sepolia.
  if (lasna < E("6")) {
    const from = sep >= E("0.09") ? "sepolia" : base >= E("0.11") ? "base" : null;
    if (!from) throw new Error(`fund ${me} with at least 0.15 Sepolia ETH (Ethereum Sepolia or Base Sepolia) first`);
    run(["scripts/fund.mjs", "--react", "0.08", "--from", from]);
  }
  [lasna, base, sep] = await Promise.all([bal(LASNA), bal(BASE), bal(SEPOLIA)]);
  if (base < E("0.025")) {
    if (sep < E("0.035")) throw new Error("not enough ETH on Base Sepolia, and not enough Sepolia ETH to bridge");
    run(["scripts/fund.mjs", "--bridge", "0.03"]);
  }

  // 2. Deploy (once)
  if (!fs.existsSync(deploymentPath("testnet"))) run(["scripts/deploy.mjs", "--network", "testnet", "--fund", "4"]);

  // 3. Demo (once)
  const demoFile = path.join(ROOT, "deployments", "testnet-demo.json");
  const done = fs.existsSync(demoFile) && JSON.parse(fs.readFileSync(demoFile, "utf8")).steps.some((s) => s.step === "done");
  if (!done) run(["scripts/demo.mjs", "--network", "testnet"]);

  // 4. Trace, video, submission
  run(["scripts/trace.mjs", "--network", "testnet"]);
  const server = spawn(node, ["scripts/serve.mjs"], { cwd: ROOT, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 1500));
  try {
    run(["video/record.mjs", "--network", "testnet"]);
  } finally {
    server.kill();
  }
  run(["scripts/submission.mjs", "--network", "testnet"]);
  log("finished: video/veridom-autopilot.mp4, submission/veridom-reactive-submission.md, docs/TRANSACTIONS.md");
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
