// Deploys Veridom Autopilot:
//   1. SiteJournal        on the journal chain (origin)
//   2. PaymentAutopilot   on Reactive Network (subscribes to the journal in its constructor)
//   3. EscrowVault        on the vault chain (deploys its AutopilotGateway, the callback contract)
//   4. autopilot.setTargets(vault, gateway)   (subscribes to the vault's PlanCreated and Ack)
// Usage: npm run deploy -- --network testnet [--fund 2]   (lREACT sent to the autopilot for its reactions)
import fs from "node:fs";
import path from "node:path";
import { ethers } from "ethers";
import {
  ROOT, PRESETS, CRON, networkName, arg, artifact, wallet, provider, send, log, saveDeployment, writeWebConfig, addrUrl,
} from "./common.mjs";

const network = networkName();
const preset = PRESETS[network];
if (!preset) throw new Error(`Unknown network ${network}`);
const chains = { reactive: { ...preset.reactive }, journal: { ...preset.journal }, vault: { ...preset.vault } };
if (network === "local") {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, "deployments", "local-env.json"), "utf8"));
  chains.vault.callbackProxy = env.callbackProxy;
}
const cronTopic = CRON[arg("cron", preset.cron)];
const fund = ethers.parseEther(arg("fund", network === "local" ? "10" : "2"));

async function deploy(label, chain, name, args, value = 0n) {
  const signer = wallet("deployer", provider(chain));
  const a = artifact(name);
  const factory = new ethers.ContractFactory(a.abi, a.bytecode, signer);
  const c = await factory.deploy(...args, { value });
  const rcpt = await c.deploymentTransaction().wait();
  const address = await c.getAddress();
  log(`${label} ${address}  (${chain.name}, block ${rcpt.blockNumber})`);
  return { contract: c, address, block: rcpt.blockNumber, tx: rcpt.hash };
}

async function main() {
  const me = wallet("deployer", null).address;
  log(`deployer ${me}  network ${network}`);
  for (const k of ["reactive", "journal", "vault"]) {
    const bal = await provider(chains[k]).getBalance(me);
    log(`  balance on ${chains[k].name}: ${ethers.formatEther(bal)}`);
  }

  const journal = await deploy("SiteJournal      ", chains.journal, "SiteJournal", []);
  const autopilot = await deploy("PaymentAutopilot ", chains.reactive, "PaymentAutopilot", [
    chains.journal.chainId, journal.address, chains.vault.chainId, cronTopic,
  ], fund);
  const vault = await deploy("EscrowVault      ", chains.vault, "EscrowVault", [chains.vault.callbackProxy, autopilot.address]);
  const gateway = await vault.contract.gateway();
  log(`AutopilotGateway  ${gateway}  (created by the vault)`);

  const setTargets = await send("setTargets       ", chains.reactive, autopilot.contract.setTargets(vault.address, gateway));

  const d = {
    network,
    deployedAt: new Date().toISOString(),
    deployer: me,
    chains,
    cronTopic,
    inspector: wallet("inspector", null, { create: true }).address, // the demo AI inspector (inspector/)
    contracts: { journal: journal.address, autopilot: autopilot.address, vault: vault.address, gateway },
    fromBlocks: { journal: journal.block, reactive: autopilot.block, vault: vault.block },
    deployTxs: { journal: journal.tx, autopilot: autopilot.tx, vault: vault.tx, setTargets: setTargets.hash },
  };
  saveDeployment(network, d);
  const cfg = writeWebConfig(network, d);
  log(`saved deployments/${network}.json and ${path.relative(ROOT, cfg)}`);
  log(`autopilot: ${addrUrl(chains.reactive, autopilot.address)}`);
  log(`vault:     ${addrUrl(chains.vault, vault.address)}`);
}

main().catch((e) => {
  console.error(e.shortMessage || e.message || e);
  process.exit(1);
});
