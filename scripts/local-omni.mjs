// Local Reactive Omni emulator: one anvil chain plays origin, destination and Reactive Network.
// It installs a mock system contract at 0x8888...8888 and a mock callback proxy, then relays:
//   origin logs  -> react() on subscribed reactive contracts (sent as the system contract)
//   CallbackRequest events -> proxy.deliver(...) on the destination
//   every block  -> Cron1/Cron10/Cron100/... ticks to subscribed contracts
// Usage: npm run local            (starts anvil on :8545 if nothing is listening)
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ethers } from "ethers";
import { ROOT, CRON, sleep, log } from "./common.mjs";

const RPC = process.env.LOCAL_RPC || "http://127.0.0.1:8545";
const SYSTEM = "0x8888888888888888888888888888888888888888";
const CRON_SOURCE = "0x0000000000000000000000000000000000fffFfF";
const IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313adn;
const CRON_INTERVALS = [
  [CRON.cron1, 1n],
  [CRON.cron10, 10n],
  [CRON.cron100, 100n],
  [CRON.cron1000, 1000n],
  [CRON.cron10000, 10000n],
];

function load(file, name) {
  const j = JSON.parse(fs.readFileSync(path.join(ROOT, "out", file, `${name}.json`), "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object, deployed: j.deployedBytecode.object };
}

const sysArt = load("OmniSim.sol", "MockSystem");
const proxyArt = load("OmniSim.sol", "MockCallbackProxy");
const sysIface = new ethers.Interface(sysArt.abi);
const reactiveIface = new ethers.Interface([
  "function react((uint256 chainId,address contractAddress,uint256 topic0,uint256 topic1,uint256 topic2,uint256 topic3,bytes data,uint256 blockNumber,uint256 opCode,uint256 blockHash,uint256 txHash,uint256 logIndex) log)",
]);

async function ensureAnvil(provider) {
  try {
    await provider.getBlockNumber();
    return null;
  } catch {
    log("starting anvil on :8545 (1 s blocks)");
    const child = spawn(process.env.ANVIL || "anvil", ["--block-time", "1", "--silent"], { stdio: "inherit" });
    for (let i = 0; i < 50; i++) {
      await sleep(200);
      try {
        await provider.getBlockNumber();
        return child;
      } catch {}
    }
    throw new Error("anvil did not start; install Foundry");
  }
}

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC, 31337, { staticNetwork: true, pollingInterval: 500 });
  const child = await ensureAnvil(provider);
  process.on("SIGINT", () => {
    child?.kill();
    process.exit(0);
  });

  // The relayer is anvil's first default account (well-known local key, never used on a real network).
  const relayer = await provider.getSigner(0);
  await provider.send("anvil_setCode", [SYSTEM, sysArt.deployed]);
  await provider.send("anvil_setBalance", [SYSTEM, "0x56BC75E2D63100000"]);
  await provider.send("anvil_impersonateAccount", [SYSTEM]);
  const proxy = await new ethers.ContractFactory(proxyArt.abi, proxyArt.bytecode, relayer).deploy();
  await proxy.waitForDeployment();
  const env = { callbackProxy: await proxy.getAddress(), relayer: await relayer.getAddress() };
  fs.mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "deployments", "local-env.json"), JSON.stringify(env, null, 2));
  log(`mock system contract at ${SYSTEM}, callback proxy at ${env.callbackProxy}`);

  // Fund keys used by scripts (deployer and demo roles) on the local chain only.
  for (const f of fs.existsSync(path.join(ROOT, "keys")) ? fs.readdirSync(path.join(ROOT, "keys")) : []) {
    if (!f.endsWith(".key")) continue;
    const w = new ethers.Wallet(fs.readFileSync(path.join(ROOT, "keys", f), "utf8").trim());
    await provider.send("anvil_setBalance", [w.address, "0x3635C9ADC5DEA00000"]); // 1000 ETH
  }

  const subs = [];
  let next = await provider.getBlockNumber();
  log("relaying. Ctrl+C to stop.");

  for (;;) {
    const head = await provider.getBlockNumber();
    while (next <= head) {
      const b = next++;
      const logs = await provider.getLogs({ fromBlock: b, toBlock: b });
      const block = await provider.getBlock(b);
      const requests = [];
      for (const l of logs) {
        if (l.address.toLowerCase() === SYSTEM.toLowerCase()) {
          const ev = sysIface.parseLog(l);
          if (!ev) continue;
          if (ev.name === "Subscribe") {
            subs.push({ subscriber: ev.args.subscriber, chainId: ev.args.chainId, contract: ev.args.contractAddress, topics: [ev.args.topic0, ev.args.topic1, ev.args.topic2, ev.args.topic3], active: true });
          } else if (ev.name === "Unsubscribe") {
            for (const s of subs) {
              if (s.active && s.subscriber === ev.args.subscriber && s.contract === ev.args.contractAddress && s.topics[0] === ev.args.topic0) s.active = false;
            }
          } else if (ev.name === "CallbackRequest") {
            const [cfg] = ethers.AbiCoder.defaultAbiCoder().decode(["(uint256 chainId,address recipient,uint64 gasLimit,bytes payload)"], ev.args.configuration);
            requests.push({ rvm: ev.args.sender, recipient: cfg.recipient, gas: cfg.gasLimit, payload: cfg.payload });
          }
          continue;
        }
        await dispatch(provider, subs, {
          chainId: 31337n,
          contractAddress: l.address,
          topic0: BigInt(l.topics[0] ?? 0),
          topic1: BigInt(l.topics[1] ?? 0),
          topic2: BigInt(l.topics[2] ?? 0),
          topic3: BigInt(l.topics[3] ?? 0),
          data: l.data,
          blockNumber: BigInt(l.blockNumber),
          opCode: BigInt(l.topics.length),
          blockHash: BigInt(l.blockHash),
          txHash: BigInt(l.transactionHash),
          logIndex: BigInt(l.index),
        });
      }
      for (const r of requests) {
        const tx = await proxy.connect(relayer).deliver(r.rvm, r.recipient, r.payload, { gasLimit: r.gas + 200000n });
        await tx.wait();
        log(`callback  -> ${r.recipient.slice(0, 10)}…  ${r.payload.slice(0, 10)}  ${tx.hash}`);
      }
      for (const [topic, every] of CRON_INTERVALS) {
        if (BigInt(b) % every !== 0n) continue;
        await dispatch(provider, subs, {
          chainId: 31337n, contractAddress: CRON_SOURCE, topic0: BigInt(topic), topic1: 0n, topic2: 0n, topic3: 0n,
          data: ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [b]), blockNumber: BigInt(b), opCode: 1n,
          blockHash: BigInt(block.hash), txHash: BigInt(block.hash), logIndex: 0n,
        });
      }
    }
    await sleep(400);
  }
}

function matches(s, rec) {
  if (!s.active) return false;
  if (s.chainId !== 0n && s.chainId !== rec.chainId) return false;
  if (s.contract !== ethers.ZeroAddress && s.contract.toLowerCase() !== rec.contractAddress.toLowerCase()) return false;
  const t = [rec.topic0, rec.topic1, rec.topic2, rec.topic3];
  return s.topics.every((x, i) => x === IGNORE || x === t[i]);
}

async function dispatch(provider, subs, rec) {
  const targets = [...new Set(subs.filter((s) => matches(s, rec)).map((s) => s.subscriber))];
  for (const target of targets) {
    const data = reactiveIface.encodeFunctionData("react", [rec]);
    const hash = await provider.send("eth_sendTransaction", [{ from: SYSTEM, to: target, data, gas: "0xDBBA0" }]); // 900k cap
    const r = await provider.waitForTransaction(hash);
    log(`react     ${target.slice(0, 10)}…  topic ${ethers.toBeHex(rec.topic0).slice(0, 10)}  gas ${r.gasUsed}  ${r.status ? "" : "REVERTED"}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
