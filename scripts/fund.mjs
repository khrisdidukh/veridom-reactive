// Turns testnet ETH in the deployer wallet into what the deployment needs:
//   --react <eth>   send SepETH to Reactive's faucet contract -> lREACT on Lasna (1 ETH = 100 lREACT, max 5 ETH per tx)
//   --bridge <eth>  bridge Ethereum Sepolia ETH to Base Sepolia through the official L1StandardBridge
//   --from base|sepolia   which chain pays for lREACT (default: whichever has more)
// Usage: npm run fund -- --react 0.1 --bridge 0.05
// Testnet only. Prints balances, never keys.
import { ethers } from "ethers";
import { PRESETS, arg, wallet, provider, send, log, sleep } from "./common.mjs";

const LASNA = PRESETS.testnet.reactive;
const BASE = PRESETS.testnet.vault;
const SEPOLIA = PRESETS["testnet-x"].journal;
const REACT_FAUCET = { [BASE.chainId]: "0x2afaFD298b23b62760711756088F75B7409f5967", [SEPOLIA.chainId]: "0x9b9BB25f1A81078C544C829c5EB7822d747Cf434" };
const L1_BRIDGE_TO_BASE_SEPOLIA = "0xfd0Bf71F60660E2f608ed56e1659C450eB113120"; // L1StandardBridgeProxy on Ethereum Sepolia

async function balances(addr) {
  const out = {};
  for (const c of [SEPOLIA, BASE, LASNA]) out[c.name] = await provider(c).getBalance(addr);
  log("balances: " + Object.entries(out).map(([k, v]) => `${k} ${ethers.formatEther(v)}`).join(" | "));
  return out;
}

async function main() {
  const me = wallet("deployer", null).address;
  log(`deployer ${me}`);
  const b = await balances(me);
  const react = arg("react");
  const bridge = arg("bridge");

  if (react) {
    const value = ethers.parseEther(react);
    if (value > ethers.parseEther("5")) throw new Error("the faucet converts at most 5 ETH per transaction");
    const from = arg("from") === "sepolia" ? SEPOLIA : arg("from") === "base" ? BASE : b[SEPOLIA.name] > b[BASE.name] ? SEPOLIA : BASE;
    const faucet = new ethers.Contract(REACT_FAUCET[from.chainId], ["function request(address) payable"], wallet("deployer", provider(from)));
    await send(`lREACT faucet on ${from.name} (${react} ETH)`, from, faucet.request(me, { value }));
  }

  if (bridge) {
    const code = await provider(SEPOLIA).getCode(L1_BRIDGE_TO_BASE_SEPOLIA);
    if (code === "0x") throw new Error("bridge address has no code on Ethereum Sepolia");
    const l1 = new ethers.Contract(L1_BRIDGE_TO_BASE_SEPOLIA, ["function depositETH(uint32 minGasLimit, bytes extraData) payable"], wallet("deployer", provider(SEPOLIA)));
    await send(`bridge ${bridge} ETH Sepolia -> Base Sepolia`, SEPOLIA, l1.depositETH(200000, "0x", { value: ethers.parseEther(bridge) }));
    log("the deposit usually appears on Base Sepolia within a few minutes");
  }

  if (react || bridge) {
    for (let i = 0; i < 40; i++) {
      await sleep(15000);
      const now = await balances(me);
      const reactOk = !react || now[LASNA.name] > b[LASNA.name];
      const bridgeOk = !bridge || now[BASE.name] > b[BASE.name];
      if (reactOk && bridgeOk) return log("funds arrived");
    }
    log("still waiting; check the balances again in a few minutes");
  }
}

main().catch((e) => {
  console.error(e.shortMessage || e.message || e);
  process.exit(1);
});
