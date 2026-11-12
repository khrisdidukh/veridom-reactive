// Collects the full loops of a deployment from the three chains and proves each link:
//   origin event (journal / vault / Reactive cron)
//     -> reactive transaction on Reactive Network (Decision events carry the origin tx hash)
//     -> CallbackRequest emitted by the system contract in that same reactive transaction
//     -> callback transaction on the destination chain whose delivered payload equals the requested one
// Writes docs/TRANSACTIONS.md (table for judges) and web/trace.<network>.json (snapshot for the web app).
// Usage: npm run trace -- --network testnet
import fs from "node:fs";
import path from "node:path";
import { ethers } from "ethers";
import { ROOT, networkName, loadDeployment, artifact, provider, txUrl, log } from "./common.mjs";

const network = networkName();
const d = loadDeployment(network);
const { reactive: R, journal: J, vault: V } = d.chains;
const SYSTEM = "0x8888888888888888888888888888888888888888";
const iface = {
  journal: new ethers.Interface(artifact("SiteJournal").abi),
  vault: new ethers.Interface(artifact("EscrowVault").abi),
  autopilot: new ethers.Interface(artifact("PaymentAutopilot").abi),
  system: new ethers.Interface([
    "event CallbackRequest(uint256 indexed chainId, address indexed sender, address indexed recipient, uint8 version, bytes configuration)",
  ]),
  proxy: new ethers.Interface(["function deliverCallback(uint8 version_, bytes config_)", "function deliver(address rvm, address recipient, bytes payload)"]),
};
const CONFIG = "(uint256 chainId,address recipient,uint64 gasLimit,bytes payload)";
const coder = ethers.AbiCoder.defaultAbiCoder();
const gatewayIface = new ethers.Interface(artifact("AutopilotGateway").abi);
const NAMES = {}; // decision code -> name, read from the contract's own constants

async function loadDecisionNames() {
  const ap = new ethers.Contract(d.contracts.autopilot, iface.autopilot, provider(R));
  for (const f of iface.autopilot.fragments) {
    if (f.type === "function" && f.name.startsWith("D_")) NAMES[Number(await ap[f.name]())] = f.name.slice(2);
  }
}

async function allLogs(chain, address, from) {
  const p = provider(chain);
  const head = await p.getBlockNumber();
  const out = [];
  let step = 10000;
  for (let a = from; a <= head; ) {
    const b = Math.min(head, a + step - 1);
    try {
      out.push(...(await p.send("eth_getLogs", [{ address, fromBlock: ethers.toQuantity(a), toBlock: ethers.toQuantity(b) }])));
      a = b + 1;
    } catch (e) {
      if (step <= 500) throw e;
      step = Math.floor(step / 4);
    }
  }
  return { logs: out, head };
}

const tsCache = new Map();
async function ts(chain, bn) {
  const k = `${chain.chainId}:${bn}`;
  if (!tsCache.has(k)) tsCache.set(k, (await provider(chain).getBlock(Number(bn))).timestamp);
  return tsCache.get(k);
}

/// Payload with the injected reactive-contract address blanked out, for comparison.
const norm = (payload) => (payload.length >= 74 ? payload.slice(0, 10) + "0".repeat(64) + payload.slice(74) : payload).toLowerCase();

async function main() {
  log(`tracing ${network}`);
  await loadDecisionNames();
  const [vaultL, journalL, apL] = await Promise.all([
    allLogs(V, d.contracts.vault, d.fromBlocks.vault),
    allLogs(J, d.contracts.journal, d.fromBlocks.journal),
    allLogs(R, d.contracts.autopilot, d.fromBlocks.reactive),
  ]);
  const parse = (key, l) => { try { return iface[key].parseLog(l); } catch { return null; } };
  const vaultEv = vaultL.logs.map((l) => ({ l, ev: parse("vault", l) }));
  const journalEv = journalL.logs.map((l) => ({ l, ev: parse("journal", l) }));
  const decisions = apL.logs.map((l) => ({ l, ev: parse("autopilot", l) })).filter((x) => x.ev?.name === "Decision");

  // Destination side: every vault tx that came through the callback proxy, with its delivered payloads.
  const delivered = [];
  for (const tx of [...new Set(vaultEv.map((x) => x.l.transactionHash))]) {
    const t = await provider(V).getTransaction(tx);
    if (!t) continue;
    let payload = null;
    try {
      const call = iface.proxy.parseTransaction({ data: t.data });
      if (call.name === "deliverCallback") payload = coder.decode([CONFIG], call.args.config_)[0].payload;
      if (call.name === "deliver") payload = call.args.payload;
    } catch {}
    if (!payload) continue;
    const evs = vaultEv.filter((x) => x.l.transactionHash === tx && x.ev).map((x) => x.ev.name);
    delivered.push({ tx, to: t.to, payload: norm(payload), events: evs, block: Number(t.blockNumber), used: false });
  }

  // Reactive side: group decisions per reactive tx, read that tx's callback requests.
  const groups = new Map();
  for (const x of decisions) {
    const h = x.l.transactionHash;
    if (!groups.has(h)) groups.set(h, []);
    groups.get(h).push(x);
  }
  const loops = [];
  for (const [rtx, ds] of groups) {
    const rc = await provider(R).getTransactionReceipt(rtx);
    const requests = rc.logs
      .filter((l) => l.address.toLowerCase() === SYSTEM.toLowerCase() && l.topics[0] === iface.system.getEvent("CallbackRequest").topicHash)
      .map((l) => coder.decode([CONFIG], iface.system.parseLog(l).args.configuration)[0]);
    const first = ds[0].ev.args;
    const originTx = ethers.toBeHex(first.originTx, 32);
    const originChain = Number(first.originChainId);
    let origin;
    if (originChain === R.chainId && R.chainId !== V.chainId) {
      origin = { chain: R.name, name: "Cron tick", tx: originTx };
    } else {
      const src = [...journalEv, ...vaultEv].find((x) => x.l.transactionHash.toLowerCase() === originTx.toLowerCase() && x.ev && !["GasBudgetDeposited", "PlanLabels", "StagePaid"].includes(x.ev.name));
      origin = { chain: originChain === J.chainId ? J.name : V.name, name: src?.ev.name ?? "Cron tick", tx: originTx };
    }
    const callbacks = [];
    for (const req of requests) {
      const want = norm(req.payload);
      const hit = delivered.find((c) => !c.used && c.payload === want);
      if (hit) hit.used = true;
      callbacks.push({
        fn: (() => { try { return gatewayIface.parseTransaction({ data: req.payload }).name; } catch { return "?"; } })(),
        tx: hit?.tx ?? null,
        events: hit?.events ?? [],
      });
    }
    loops.push({
      plan: Number(first.planId),
      block: rc.blockNumber,
      time: await ts(R, rc.blockNumber),
      origin,
      reactiveTx: rtx,
      decisions: ds.map((x) => `${NAMES[Number(x.ev.args.what)] ?? x.ev.args.what}: ${x.ev.args.why}`),
      whats: ds.map((x) => Number(x.ev.args.what)),
      callbacks,
    });
  }
  loops.sort((a, b) => a.block - b.block);
  // ---- Markdown for judges
  const link = (chain, h) => (chain.explorer ? `[${h.slice(0, 10)}…](${txUrl(chain, h)})` : `\`${h.slice(0, 10)}…\``);
  const chainOf = (name) => [R, J, V].find((c) => c.name === name) ?? R;
  const full = loops.filter((x) => x.callbacks.some((c) => c.tx));
  let md = `# On-chain transactions (${network})\n\n`;
  md += `Generated by \`npm run trace -- --network ${network}\` on ${new Date().toISOString()}.\n\n`;
  md += `| Contract | Chain | Address |\n|---|---|---|\n`;
  md += `| SiteJournal (origin) | ${J.name} | ${J.explorer ? `[${d.contracts.journal}](${J.explorer}/address/${d.contracts.journal})` : d.contracts.journal} |\n`;
  md += `| EscrowVault (origin + destination) | ${V.name} | ${V.explorer ? `[${d.contracts.vault}](${V.explorer}/address/${d.contracts.vault})` : d.contracts.vault} |\n`;
  md += `| AutopilotGateway (callback contract) | ${V.name} | ${V.explorer ? `[${d.contracts.gateway}](${V.explorer}/address/${d.contracts.gateway})` : d.contracts.gateway} |\n`;
  md += `| PaymentAutopilot (reactive contract) | ${R.name} | ${R.explorer ? `[${d.contracts.autopilot}](${R.explorer}/address/${d.contracts.autopilot})` : d.contracts.autopilot} |\n\n`;
  md += `## Full loops: origin event → reactive transaction → callback\n\n`;
  md += `Each callback below was matched exactly: the payload the reactive transaction requested from the system contract equals the payload the callback proxy delivered on ${V.name}.\n\n`;
  md += `| # | Plan | Origin event | Reactive tx (${R.name}) | What the autopilot decided | Callback tx (${V.name}) | Result |\n|---|---|---|---|---|---|---|\n`;
  full.forEach((x, i) => {
    for (const c of x.callbacks) {
      md += `| ${i + 1} | ${x.plan} | ${x.origin.name} ${link(chainOf(x.origin.chain), x.origin.tx)} | ${link(R, x.reactiveTx)} | ${x.decisions.join("; ").replace(/\|/g, "/")} | ${c.tx ? link(V, c.tx) : "pending"} | \`${c.fn}\` → ${c.events.filter((e) => e !== "Ack").join(", ") || "—"} |\n`;
    }
  });
  md += `\n## Every reactive transaction\n\n| Time (UTC) | Plan | Origin | Reactive tx | Decisions |\n|---|---|---|---|---|\n`;
  for (const x of loops) {
    md += `| ${new Date(x.time * 1000).toISOString().slice(11, 19)} | ${x.plan} | ${x.origin.name} ${link(chainOf(x.origin.chain), x.origin.tx)} | ${link(R, x.reactiveTx)} | ${x.decisions.join("; ").replace(/\|/g, "/")} |\n`;
  }
  fs.mkdirSync(path.join(ROOT, "docs"), { recursive: true });
  const mdPath = path.join(ROOT, "docs", network === "testnet" ? "TRANSACTIONS.md" : `TRANSACTIONS.${network}.md`);
  fs.writeFileSync(mdPath, md);

  // ---- README block (testnet only): addresses and the first loop of each kind
  if (network === "testnet") {
    const seen = new Set();
    const picks = full.filter((x) => {
      const k = x.callbacks.map((c) => c.fn).join("+") + (x.origin.name === "Cron tick" ? "/cron" : "");
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    let block = `### Deployed on testnets\n\n| Contract | Chain | Address |\n|---|---|---|\n`;
    block += `| PaymentAutopilot (reactive) | ${R.name} | [${d.contracts.autopilot}](${R.explorer}/address/${d.contracts.autopilot}) |\n`;
    block += `| SiteJournal (origin) | ${J.name} | [${d.contracts.journal}](${J.explorer}/address/${d.contracts.journal}) |\n`;
    block += `| EscrowVault (origin + destination) | ${V.name} | [${d.contracts.vault}](${V.explorer}/address/${d.contracts.vault}) |\n`;
    block += `| AutopilotGateway (callback) | ${V.name} | [${d.contracts.gateway}](${V.explorer}/address/${d.contracts.gateway}) |\n\n`;
    block += `### One loop of each kind\n\n| Origin event | Reactive tx (${R.name}) | Callback tx (${V.name}) | Result |\n|---|---|---|---|\n`;
    for (const x of picks) {
      for (const c of x.callbacks.filter((c) => c.tx)) {
        block += `| ${x.origin.name} ${link(chainOf(x.origin.chain), x.origin.tx)} | ${link(R, x.reactiveTx)} | ${link(V, c.tx)} | \`${c.fn}\` → ${c.events.filter((e) => e !== "Ack").join(", ")} |\n`;
      }
    }
    block += `\nAll ${loops.length} reactive transactions and ${full.length} full loops: [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md).\n`;
    const readme = path.join(ROOT, "README.md");
    const text = fs.readFileSync(readme, "utf8");
    fs.writeFileSync(readme, text.replace(/<!-- DEPLOYMENT:START -->[\s\S]*<!-- DEPLOYMENT:END -->/, `<!-- DEPLOYMENT:START -->\n${block}<!-- DEPLOYMENT:END -->`));
  }

  // ---- Snapshot for the web app (raw logs, so it can resume scanning from the snapshot blocks)
  const slim = (l) => ({ address: l.address, topics: l.topics, data: l.data, blockNumber: l.blockNumber, transactionHash: l.transactionHash, logIndex: l.logIndex, blockTimestamp: l.blockTimestamp });
  const snap = {
    network,
    generatedAt: new Date().toISOString(),
    toBlocks: { vault: vaultL.head, journal: journalL.head, autopilot: apL.head },
    logs: { vault: vaultL.logs.map(slim), journal: journalL.logs.map(slim), autopilot: apL.logs.map(slim) },
    loops,
  };
  fs.writeFileSync(path.join(ROOT, "web", `trace.${network}.json`), JSON.stringify(snap));
  log(`${loops.length} reactive transactions, ${full.length} with matched callbacks -> ${path.relative(ROOT, mdPath)}`);
  const unmatched = loops.flatMap((x) => x.callbacks.filter((c) => !c.tx).map(() => x.reactiveTx));
  if (unmatched.length) log(`callbacks not (yet) found on the destination: ${unmatched.length}`);
}

main().catch((e) => {
  console.error(e.shortMessage || e.message || e);
  process.exit(1);
});
