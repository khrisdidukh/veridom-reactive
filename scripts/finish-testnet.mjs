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

  // 1. Funding. Minimum: ~3.6 lREACT on Lasna (deploy ≈ 0.4 + reactions) and ~0.009 ETH on Base Sepolia.
  //    Works from whatever testnet ETH arrived (Ethereum Sepolia and/or Base Sepolia); 0.05 ETH in total is enough.
  const NEED_BASE = E("0.009");
  const NEED_LASNA = E("3.6");
  const GAS_RESERVE = E("0.0005");
  const BRIDGE_MARGIN = E("0.0005");
  const deployed = fs.existsSync(deploymentPath("testnet")); // funding is only needed before the deploy
  if (!deployed && lasna < NEED_LASNA) {
    const baseShort = base < NEED_BASE ? NEED_BASE - base + BRIDGE_MARGIN : 0n; // what the bridge will need later
    const spareSep = sep > baseShort + GAS_RESERVE ? sep - baseShort - GAS_RESERVE : 0n;
    const spareBase = base > NEED_BASE + GAS_RESERVE ? base - NEED_BASE - GAS_RESERVE : 0n;
    const from = spareSep >= spareBase ? "sepolia" : "base";
    const spare = from === "sepolia" ? spareSep : spareBase;
    const minEth = (NEED_LASNA - lasna) / 100n; // 1 ETH = 100 lREACT
    if (spare < minEth) {
      throw new Error(`not enough testnet ETH yet: send at least ${ethers.formatEther(minEth + baseShort + GAS_RESERVE)} more Sepolia ETH (Ethereum Sepolia or Base Sepolia) to ${me}`);
    }
    const value = spare > E("0.08") ? E("0.08") : spare; // up to 8 lREACT
    run(["scripts/fund.mjs", "--react", ethers.formatEther(value), "--from", from]);
  }
  [lasna, base, sep] = await Promise.all([bal(LASNA), bal(BASE), bal(SEPOLIA)]);
  if (!deployed && base < NEED_BASE) {
    const want = NEED_BASE - base + BRIDGE_MARGIN;
    if (sep < want + E("0.0002")) throw new Error(`Base Sepolia needs ${ethers.formatEther(want)} more ETH and Ethereum Sepolia has too little to bridge it; send it to ${me}`);
    run(["scripts/fund.mjs", "--bridge", ethers.formatEther(want)]);
  }
  [lasna, base, sep] = await Promise.all([bal(LASNA), bal(BASE), bal(SEPOLIA)]);
  log(`funded: Lasna ${ethers.formatEther(lasna)} lREACT | Base Sepolia ${ethers.formatEther(base)}`);

  // 2. Deploy (once)
  // The autopilot gets everything on Lasna except 1 lREACT for the deploy and setTargets transactions:
  // the deploy uses ~3.7M gas and Lasna quotes maxFeePerGas at 2x the gas price, so the wallet must hold
  // value + 3.7M x 200 gwei (≈ 0.75 lREACT) even though only about half of that is spent.
  if (!fs.existsSync(deploymentPath("testnet"))) {
    let fund = lasna - E("1");
    if (fund > E("8")) fund = E("8");
    if (fund < E("2.6")) throw new Error(`only ${ethers.formatEther(lasna)} lREACT on Lasna; need at least 3.6`);
    run(["scripts/deploy.mjs", "--network", "testnet", "--fund", ethers.formatEther(fund)]);
  }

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

  // 5. Copy the deliverables next to the other hackathon outputs, if that folder exists.
  const OUT = process.env.OUTPUTS_DIR || "/mnt/user-data/outputs";
  if (fs.existsSync(OUT)) {
    const copies = [
      ["video/veridom-autopilot.mp4", "reactive-demo.mp4"],
      ["video/veridom-autopilot-small.mp4", "reactive-demo-small.mp4"],
      ["submission/veridom-reactive-submission.md", "reactive-submission.md"],
      ["docs/TRANSACTIONS.md", "reactive-transactions.md"],
    ];
    for (const [from, to] of copies) {
      const src = path.join(ROOT, from);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(OUT, to));
    }
    log(`copied the video, submission text and transaction table to ${OUT}/reactive-*`);
  }
  log("finished: video/veridom-autopilot.mp4, submission/veridom-reactive-submission.md, docs/TRANSACTIONS.md");
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
