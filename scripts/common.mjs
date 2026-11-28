// Shared helpers for the deploy, demo and trace scripts.
// Keys are read from ./keys (git-ignored) and are never printed.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const KEYS = path.join(ROOT, "keys");

export const CRON = {
  cron1: "0xf02d6ea5c22a71cffe930a4523fcb4f129be6c804db50e4202fb4e0b07ccb514", // every block (~1 s)
  cron10: "0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687", // ~10 s
  cron100: "0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70", // ~100 s
  cron1000: "0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4", // ~17 min
  cron10000: "0xd214e1d84db704ed42d37f538ea9bf71e44ba28bc1cc088b2f5deca654677a56", // ~3 h
};

const BASE_SEPOLIA = {
  name: "Base Sepolia",
  chainId: 84532,
  rpc: process.env.BASE_SEPOLIA_RPC || "https://base-sepolia-rpc.publicnode.com" /* sepolia.base.org caps eth_getLogs at 200 blocks */,
  explorer: "https://sepolia.basescan.org",
  callbackProxy: "0x476F44b11F5C942c58f4c8E3d0300E5710743585",
};
const ETH_SEPOLIA = {
  name: "Ethereum Sepolia",
  chainId: 11155111,
  rpc: process.env.ETH_SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com",
  explorer: "https://sepolia.etherscan.io",
  callbackProxy: "0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4",
};
const LASNA = {
  name: "Reactive Lasna",
  chainId: 5318007,
  rpc: process.env.LASNA_RPC || "https://lasna-rpc.rnk.dev/",
  explorer: "https://lasna.reactscan.net",
};
const LOCAL = {
  name: "Local (anvil + Omni emulator)",
  chainId: 31337,
  rpc: process.env.LOCAL_RPC || "http://127.0.0.1:8545",
  explorer: "",
};

/// Network presets. `journal` and `vault` may live on different chains.
export const PRESETS = {
  // Everything user-facing on Base Sepolia, the brain on Reactive Lasna.
  testnet: { reactive: LASNA, journal: BASE_SEPOLIA, vault: BASE_SEPOLIA, cron: "cron10" },
  // Cross-chain variant: site journal on Ethereum Sepolia, money on Base Sepolia.
  "testnet-x": { reactive: LASNA, journal: ETH_SEPOLIA, vault: BASE_SEPOLIA, cron: "cron10" },
  // One anvil chain plays all three roles; scripts/local-omni.mjs plays Reactive Network.
  local: { reactive: LOCAL, journal: LOCAL, vault: { ...LOCAL, callbackProxy: null }, cron: "cron10" },
};

export function networkName() {
  const i = process.argv.indexOf("--network");
  return i > 0 ? process.argv[i + 1] : process.env.NETWORK || "testnet";
}

export function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

export function deploymentPath(network) {
  return path.join(ROOT, "deployments", `${network}.json`);
}

export function loadDeployment(network) {
  const p = deploymentPath(network);
  if (!fs.existsSync(p)) throw new Error(`No deployment for "${network}". Run: npm run deploy -- --network ${network}`);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

export function saveDeployment(network, data) {
  fs.mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
  fs.writeFileSync(deploymentPath(network), JSON.stringify(data, null, 2) + "\n");
}

export function artifact(name) {
  const p = path.join(ROOT, "out", `${name}.sol`, `${name}.json`);
  if (!fs.existsSync(p)) throw new Error(`Missing ${p}. Run: forge build`);
  const j = JSON.parse(fs.readFileSync(p, "utf8"));
  return { abi: j.abi, bytecode: j.bytecode.object };
}

/// Loads a key from keys/<name>.key, creating a fresh random one if it does not exist yet.
export function wallet(name, provider, { create = false } = {}) {
  const file = path.join(KEYS, `${name}.key`);
  if (!fs.existsSync(file)) {
    if (!create) throw new Error(`Missing key file keys/${name}.key`);
    fs.mkdirSync(KEYS, { recursive: true, mode: 0o700 });
    const w = ethers.Wallet.createRandom();
    fs.writeFileSync(file, w.privateKey + "\n", { mode: 0o600 });
  }
  const key = fs.readFileSync(file, "utf8").trim();
  return new ethers.Wallet(key, provider);
}

const providers = new Map();
export function provider(chain) {
  if (!providers.has(chain.rpc)) {
    const p = new ethers.JsonRpcProvider(chain.rpc, chain.chainId, { staticNetwork: true });
    // Reactive Lasna answers eth_maxPriorityFeePerGas with 0 but rejects a zero tip
    // ("gas tip cap 0, minimum needed 1"), so every send gets a tip of at least 1 gwei.
    const feeData = p.getFeeData.bind(p);
    p.getFeeData = async () => {
      const f = await feeData();
      if (f.maxFeePerGas === null) return f;
      const tip = f.maxPriorityFeePerGas && f.maxPriorityFeePerGas > 0n ? f.maxPriorityFeePerGas : 1_000_000_000n;
      const maxFee = f.maxFeePerGas > tip ? f.maxFeePerGas : f.maxFeePerGas + tip;
      return new ethers.FeeData(f.gasPrice, maxFee, tip);
    };
    providers.set(chain.rpc, p);
  }
  return providers.get(chain.rpc);
}

export function txUrl(chain, hash) {
  return chain.explorer ? `${chain.explorer}/tx/${hash}` : hash;
}

export function addrUrl(chain, address) {
  return chain.explorer ? `${chain.explorer}/address/${address}` : address;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function log(...a) {
  const t = new Date().toISOString().slice(11, 19);
  console.log(`[${t}]`, ...a);
}

/// Sends a transaction and waits for it, with a readable log line.
export async function send(label, chain, promise) {
  const tx = await promise;
  const rcpt = await tx.wait();
  if (rcpt.status !== 1) throw new Error(`${label} failed: ${tx.hash}`);
  log(`${label}  ${txUrl(chain, tx.hash)}`);
  return rcpt;
}

/// Writes the browser config used by the web app.
export function writeWebConfig(network, d) {
  const out = path.join(ROOT, "web", `config.${network}.js`);
  const cfg = {
    network,
    chains: d.chains,
    contracts: d.contracts,
    fromBlocks: d.fromBlocks,
    cronTopic: d.cronTopic,
    inspector: d.inspector,
    featuredPlan: d.featuredPlan,
  };
  fs.writeFileSync(out, `// Generated by scripts/deploy.mjs. Do not edit by hand.\nexport default ${JSON.stringify(cfg, null, 2)};\n`);
  writeWebAbi();
  return out;
}

/// Writes the ABIs the web app needs (from forge's out/).
export function writeWebAbi() {
  const pick = (n) => artifact(n).abi;
  const body = {
    journal: pick("SiteJournal"),
    vault: pick("EscrowVault"),
    autopilot: pick("PaymentAutopilot"),
  };
  fs.writeFileSync(path.join(ROOT, "web", "abi.js"), `// Generated from forge artifacts. Do not edit by hand.\nexport default ${JSON.stringify(body)};\n`);
}
