// Veridom Autopilot web app: watch a plan's loops live, or set up a new plan from a template.
// Reads three chains directly over public RPC; writes only through the visitor's own wallet.
import { ethers } from "https://cdn.jsdelivr.net/npm/ethers@6.13.4/+esm";
import ABI from "./abi.js";
import { TEMPLATES, buildRules, describeRules, DAY, humanDuration } from "./templates.js";

const params = new URLSearchParams(location.search);
const NETWORK = params.get("network") || "testnet";
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k === "html") n.innerHTML = v;
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k.nodeType ? k : document.createTextNode(String(k)));
  return n;
};

let CFG = null;
try {
  CFG = (await import(`./config.${NETWORK}.js`)).default;
} catch {
  CFG = null;
}

const iface = {
  journal: new ethers.Interface(ABI.journal),
  vault: new ethers.Interface(ABI.vault),
  autopilot: new ethers.Interface(ABI.autopilot),
};

const DECISION = {
  1: "Plan armed", 2: "Sign-off received", 3: "Stage approved", 4: "Payout ordered", 5: "Payout confirmed",
  6: "Deadline missed", 7: "Cancel ordered", 8: "Plan cancelled", 9: "Frozen", 10: "Unfrozen",
  11: "Handover signed", 12: "Warranty started", 13: "Defect opened", 14: "Defect closed",
  15: "Retention ordered", 16: "Plan closed", 17: "Ignored", 18: "AI said no", 19: "Sent again",
  20: "Settled by the parties", 21: "Build complete",
};
// Which vault event each callback-producing decision should cause.
const CALLBACK_OF = { 4: "StagePaid", 6: "StageOverdue", 7: "PlanCancelled", 9: "FrozenChanged", 10: "FrozenChanged", 12: "WarrantyStarted", 15: "RetentionReleased" };
const STATUS = ["", "Building", "Waiting for the handover", "Warranty running", "Cancelled", "Closed"];

// ----------------------------------------------------------------------------
// Chain access
// ----------------------------------------------------------------------------

const providers = {};
function rpc(chain) {
  return (providers[chain.rpc] ??= new ethers.JsonRpcProvider(chain.rpc, chain.chainId, { staticNetwork: true }));
}
const txLink = (chain, hash, text) =>
  chain.explorer ? el("a", { href: `${chain.explorer}/tx/${hash}`, target: "_blank", rel: "noopener" }, text ?? short(hash)) : el("span", {}, text ?? short(hash));
const addrLink = (chain, a, text) =>
  chain.explorer ? el("a", { href: `${chain.explorer}/address/${a}`, target: "_blank", rel: "noopener" }, text ?? short(a)) : el("span", {}, text ?? short(a));
const short = (h) => (h ? `${h.slice(0, 6)}…${h.slice(-4)}` : "");
const eth = (wei) => `${Number(ethers.formatEther(wei ?? 0n)).toLocaleString("en", { maximumFractionDigits: 6 })} ETH`;
const when = (ts) => (ts ? new Date(Number(ts) * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "");

// Log store per source: everything the three contracts ever emitted, scanned incrementally.
const store = { vault: [], journal: [], autopilot: [] };
const cursor = {};
const blockTs = new Map();

async function rawLogs(chain, address, from, to) {
  return rpc(chain).send("eth_getLogs", [{ address, fromBlock: ethers.toQuantity(from), toBlock: ethers.toQuantity(to) }]);
}

async function scan(key, chain, address, startBlock) {
  const p = rpc(chain);
  const head = await p.getBlockNumber();
  let from = cursor[key] ?? startBlock;
  let step = 10000;
  while (from <= head) {
    const to = Math.min(head, from + step - 1);
    let logs;
    try {
      logs = await rawLogs(chain, address, from, to);
    } catch (e) {
      if (step > 500) { step = Math.floor(step / 4); continue; }
      throw e;
    }
    for (const l of logs) store[key].push(normalize(key, chain, l));
    from = to + 1;
  }
  cursor[key] = head + 1;
}

function normalize(key, chain, l) {
  let ev = null;
  try { ev = iface[key].parseLog(l); } catch {}
  const bn = Number(l.blockNumber);
  if (l.blockTimestamp) blockTs.set(`${chain.chainId}:${bn}`, Number(l.blockTimestamp));
  return { key, chain, ev, name: ev?.name, args: ev?.args, topics: l.topics, tx: l.transactionHash, block: bn, index: Number(l.logIndex) };
}

async function fillTimestamps(list) {
  const need = [...new Set(list.filter((l) => !blockTs.has(`${l.chain.chainId}:${l.block}`)).map((l) => `${l.chain.chainId}:${l.block}`))];
  await Promise.all(need.map(async (k) => {
    const [cid, bn] = k.split(":");
    const chain = Object.values(CFG.chains).find((c) => String(c.chainId) === cid);
    const b = await rpc(chain).getBlock(Number(bn));
    blockTs.set(k, b?.timestamp ?? 0);
  }));
  for (const l of list) l.ts = blockTs.get(`${l.chain.chainId}:${l.block}`);
}

async function loadSnapshot() {
  try {
    const r = await fetch(`./trace.${NETWORK}.json`, { cache: "no-cache" });
    if (!r.ok) return;
    const snap = await r.json();
    for (const key of ["vault", "journal", "autopilot"]) {
      const chain = key === "autopilot" ? CFG.chains.reactive : CFG.chains[key];
      for (const l of snap.logs?.[key] ?? []) store[key].push(normalize(key, chain, l));
      if (snap.toBlocks?.[key]) cursor[key] = snap.toBlocks[key] + 1;
    }
  } catch {}
}

async function refresh() {
  const c = CFG.contracts;
  await Promise.all([
    scan("vault", CFG.chains.vault, c.vault, CFG.fromBlocks.vault),
    scan("journal", CFG.chains.journal, c.journal, CFG.fromBlocks.journal),
    scan("autopilot", CFG.chains.reactive, c.autopilot, CFG.fromBlocks.reactive),
  ]);
}

// ----------------------------------------------------------------------------
// Plan model
// ----------------------------------------------------------------------------

const planIdOf = (l) => l.args?.planId ?? null;

function plansList() {
  const labels = new Map(store.vault.filter((l) => l.name === "PlanLabels").map((l) => [l.args.planId, l.args.name]));
  return store.vault.filter((l) => l.name === "PlanCreated").map((l) => ({ id: l.args.planId, name: labels.get(l.args.planId) ?? `Plan ${l.args.planId}` }));
}

async function planModel(id) {
  const created = store.vault.find((l) => l.name === "PlanCreated" && l.args.planId === id);
  if (!created) return null;
  const labels = store.vault.find((l) => l.name === "PlanLabels" && l.args.planId === id);
  const vaultEvents = store.vault.filter((l) => planIdOf(l) === id);
  const journalEvents = store.journal.filter((l) => planIdOf(l) === id);
  const decisions = store.autopilot.filter((l) => l.name === "Decision" && l.args.planId === id);
  await fillTimestamps([...vaultEvents, ...journalEvents, ...decisions]);

  const r = created.args.rules;
  const ap = new ethers.Contract(CFG.contracts.autopilot, ABI.autopilot, rpc(CFG.chains.reactive));
  const vault = new ethers.Contract(CFG.contracts.vault, ABI.vault, rpc(CFG.chains.vault));
  const [state, vstate, clockOn, stages] = await Promise.all([
    ap.plans(id),
    vault.plans(id),
    ap.clockOn(),
    Promise.all(r.amounts.map((_, i) => ap.stages(id, i))),
  ]);
  return { id, created, labels, rules: r, homeowner: ethers.getAddress(ethers.dataSlice(created.topics[2], 12)), vaultEvents, journalEvents, decisions, state, vstate, clockOn, stages };
}

// ----------------------------------------------------------------------------
// Rendering: watch
// ----------------------------------------------------------------------------

let current = null;

function renderPlan(m) {
  $("#plan").hidden = false;
  $("#plan-empty").hidden = true;
  const titles = m.labels ? [...m.labels.args.stageTitles] : m.rules.amounts.map((_, i) => `Stage ${i + 1}`);
  $("#plan-name").textContent = m.labels?.args.name ?? `Plan ${m.id}`;

  // status sentence
  const st = Number(m.state.status);
  const parts = [];
  parts.push(el("b", {}, m.state.frozen ? "Frozen by a dispute" : STATUS[st] || "Not mirrored yet"));
  if (st === 1) parts.push(` · stage ${Number(m.state.current) + 1} of ${titles.length}`);
  if (st === 3) parts.push(` · retention due ${when(m.state.warrantyEnds)}`);
  if (Number(m.state.openDefects) > 0) parts.push(` · ${m.state.openDefects} open defect(s)`);
  if (st >= 1 && st <= 3 && !m.state.frozen) parts.push(` · autopilot clock ${m.clockOn ? "running" : "asleep until someone acts"}`);
  $("#plan-status").replaceChildren(...parts);

  // money
  let paid = 0n, back = 0n;
  for (const l of m.vaultEvents) {
    if (l.name === "StagePaid") { paid += l.args.paid; back += l.args.penaltyToHomeowner; }
    if (l.name === "RetentionReleased") paid += l.args.amount;
    if (l.name === "PlanCancelled") back += l.args.refunded;
    if (l.name === "Settled") { paid += l.args.toContractor; back += l.args.toHomeowner; }
  }
  $("#m-held").textContent = eth(m.vstate.remaining);
  $("#m-paid").textContent = eth(paid);
  $("#m-back").textContent = eth(back);

  renderBoard(m, titles);
  renderTrail(m, titles);
  renderParties(m);
  renderActions(m, titles);
}

function renderBoard(m, titles) {
  const start = m.created.ts;
  const nowTs = Math.floor(Date.now() / 1000);
  const deadlines = m.stages.map((s) => Number(s.deadline));
  const lastEvent = Math.max(...[...m.vaultEvents, ...m.decisions].map((l) => l.ts || 0));
  const end = Math.max(...deadlines, Math.min(nowTs, lastEvent + 60), start + 60);
  const pos = (t) => `${Math.max(0, Math.min(100, ((t - start) / (end - start)) * 100)).toFixed(2)}%`;
  const cancelled = m.vaultEvents.find((l) => l.name === "PlanCancelled");

  const rows = [el("div", { class: "row head", role: "row" },
    el("span", { role: "columnheader" }, ""), el("span", { role: "columnheader" }, "Stage"), el("span", { class: "amt", role: "columnheader" }, "Pays"),
    el("span", { role: "columnheader" }, `Time: ${when(start)} → ${when(end)}`), el("span", { role: "columnheader" }, "Status"))];

  m.stages.forEach((s, i) => {
    const paidEv = m.vaultEvents.find((l) => l.name === "StagePaid" && Number(l.args.stage) === i);
    const overdue = s.overdueFlagged && !paidEv;
    const tags = [];
    const approvals = Number(s.approvals);
    const state = Number(s.state);
    if (paidEv) {
      tags.push(el("span", { class: "tag ok" }, `Paid ${when(paidEv.ts)}`));
      if (paidEv.args.penaltyToHomeowner > 0n) tags.push(el("span", { class: "tag warn" }, `Late: ${eth(paidEv.args.penaltyToHomeowner)} back to the homeowner`));
    } else if (cancelled && i >= Number(m.state.current)) {
      tags.push(el("span", { class: "tag stop" }, "Cancelled, refunded"));
    } else {
      if (approvals & 1) tags.push(el("span", { class: "tag ok" }, "Supervisor signed"));
      if (approvals & 2) tags.push(el("span", { class: "tag ok" }, "AI approved"));
      if (state === 1 || state === 2) tags.push(el("span", { class: "tag" }, state === 2 ? "Payout on its way" : "Approved"));
      if (overdue) tags.push(el("span", { class: "tag warn" }, "Overdue"));
      if (!tags.length) tags.push(el("span", { class: "tag" }, "Waiting"));
    }
    const moved = Number(s.deadline) !== Number(m.rules.deadlines[i]);
    const prevEnd = i === 0 ? start : deadlines[i - 1];
    const track = el("div", { class: "track", "aria-hidden": "true" },
      el("span", { class: "fill", style: `left:${pos(prevEnd)};width:calc(${pos(deadlines[i])} - ${pos(prevEnd)})` }),
      el("span", { class: "dl", style: `left:${pos(deadlines[i])}` }),
      paidEv ? el("span", { class: "done", style: `left:${pos(paidEv.ts)}` }) : null,
      i === 0 && !cancelled && Number(m.state.status) < 4 ? el("span", { class: "now", style: `left:${pos(nowTs)}` }) : null,
    );
    const cls = ["row", paidEv ? "paid" : "", overdue ? "overdue" : "", m.state.frozen && !paidEv ? "frozen" : "", cancelled && !paidEv ? "cancelled" : ""].join(" ");
    rows.push(el("div", { class: cls, role: "row" },
      el("span", { class: "n", role: "cell" }, i + 1),
      el("span", { class: "title", role: "cell" }, titles[i], el("small", {}, `due ${when(s.deadline)}${moved ? " (moved back after a dispute)" : ""}`)),
      el("span", { class: "amt", role: "cell" }, eth(s.amount)),
      el("span", { role: "cell" }, track),
      el("span", { class: "state", role: "cell" }, tags),
    ));
  });

  const ret = m.vaultEvents.find((l) => l.name === "RetentionReleased");
  const retTags = ret ? [el("span", { class: "tag ok" }, `Released ${when(ret.ts)}`)]
    : Number(m.state.status) === 3 ? [el("span", { class: "tag" }, `Held until ${when(m.state.warrantyEnds)}`)]
    : cancelled ? [el("span", { class: "tag stop" }, "Refunded")]
    : [el("span", { class: "tag" }, `Held for ${humanDuration(m.rules.warrantyDuration)} after handover`)];
  if (m.rules.retention > 0n) rows.push(el("div", { class: `row ${ret ? "paid" : ""}`, role: "row" },
    el("span", { class: "n", role: "cell" }, "R"),
    el("span", { class: "title", role: "cell" }, "Retention", el("small", {}, `handover: ${["no signatures", "homeowner signed", "contractor signed", "both signed"][Number(m.state.handover)]}`)),
    el("span", { class: "amt", role: "cell" }, eth(m.rules.retention)),
    el("span", { role: "cell" }, ""),
    el("span", { class: "state", role: "cell" }, retTags)));
  $("#board").replaceChildren(...rows);
}

function describeOrigin(m, d, titles) {
  const chainId = Number(d.args.originChainId);
  const tx = ethers.toBeHex(d.args.originTx, 32);
  if (chainId === CFG.chains.reactive.chainId && CFG.chains.reactive.chainId !== CFG.chains.vault.chainId) {
    return { cron: true, node: el("span", {}, el("span", { class: "why" }, "Clock tick (Reactive cron)"), txLink(CFG.chains.reactive, tx)) };
  }
  const WATCHED = ["PlanCreated", "Ack", "StageConfirmed", "AiVerdict", "DisputeOpened", "DisputeResolved", "HandoverSigned", "DefectReported", "DefectClosed"];
  const src = [...m.journalEvents, ...m.vaultEvents].find((l) => WATCHED.includes(l.name) && l.tx.toLowerCase() === tx.toLowerCase() && Number(l.chain.chainId) === chainId);
  if (!src) return { cron: true, node: el("span", {}, el("span", { class: "why" }, "Clock tick (cron)"), el("span", { class: "none" }, short(tx))) };
  const a = src.args;
  const stage = a?.stage !== undefined ? ` “${titles[Number(a.stage)] ?? Number(a.stage) + 1}”` : "";
  const label = {
    PlanCreated: "Plan funded", StageConfirmed: `Supervisor signed off${stage}`, AiVerdict: `AI verdict on${stage}: ${a?.approved ? "approved" : "not approved"} (${(Number(a?.confidenceBps ?? 0) / 100).toFixed(1)} %)`,
    DisputeOpened: `Dispute opened: “${a?.reason}”`, DisputeResolved: `Dispute resolved: “${a?.note}”`, HandoverSigned: "Handover signed",
    DefectReported: "Defect reported", DefectClosed: "Defect closed", Ack: "Vault confirmed a payment",
  }[src.name] ?? src.name;
  return { cron: false, node: el("span", {}, el("span", { class: "why" }, label), el("span", { class: "when" }, `${src.chain.name} · ${when(src.ts)}`), txLink(src.chain, src.tx)) };
}

function renderTrail(m, titles) {
  // group decisions by reactive transaction
  const groups = new Map();
  for (const d of m.decisions) {
    if (!groups.has(d.tx)) groups.set(d.tx, []);
    groups.get(d.tx).push(d);
  }
  const used = new Set();
  const rows = [];
  const ordered = [...groups.entries()].sort((a, b) => a[1][0].block - b[1][0].block || a[1][0].index - b[1][0].index);
  for (const [tx, ds] of ordered) {
    const origin = describeOrigin(m, ds[0], titles);
    const callbacks = [];
    for (const d of ds) {
      let code = Number(d.args.what);
      if (code === 19) code = { 1: 4, 2: 7, 3: 15 }[Number(d.args.amount)] ?? 0;
      const evName = CALLBACK_OF[code];
      if (!evName) continue;
      const hit = m.vaultEvents.find((l) => !used.has(l) && l.name === evName && (l.ts ?? 0) >= (d.ts ?? 0) - 5
        && (evName !== "StagePaid" && evName !== "StageOverdue" || Number(l.args.stage) === Number(d.args.stage))
        && (evName !== "FrozenChanged" || l.args.frozen === (code === 9)));
      if (hit) {
        used.add(hit);
        const text = {
          StagePaid: `Paid ${eth(hit.args?.paid)}${hit.args?.penaltyToHomeowner > 0n ? ` (+${eth(hit.args.penaltyToHomeowner)} penalty to the homeowner)` : ""}`,
          StageOverdue: "Stage marked overdue", PlanCancelled: `Refunded ${eth(hit.args?.refunded)} to the homeowner`,
          FrozenChanged: hit.args?.frozen ? "Vault frozen" : "Vault unfrozen", WarrantyStarted: `Warranty runs until ${when(hit.args?.endsAt)}`,
          RetentionReleased: `Retention ${eth(hit.args?.amount)} paid`,
        }[evName];
        callbacks.push(el("span", { class: "why" }, text), el("span", { class: "when" }, `${hit.chain.name} · ${when(hit.ts)}`), txLink(hit.chain, hit.tx));
      } else {
        callbacks.push(el("span", { class: "none" }, `${evName}: on its way…`));
      }
    }
    const decided = ds.map((d) => el("span", { class: "why" }, `${DECISION[Number(d.args.what)] ?? "Decision"}: ${d.args.why}`));
    rows.push(el("tr", { class: origin.cron ? "cron" : "" },
      el("td", {}, origin.node),
      el("td", {}, decided, el("span", { class: "when" }, `${CFG.chains.reactive.name} · ${when(ds[0].ts)}`), txLink(CFG.chains.reactive, tx)),
      el("td", {}, callbacks.length ? callbacks : el("span", { class: "none" }, "no callback needed"))));
  }
  rows.reverse();
  $("#trail tbody").replaceChildren(...(rows.length ? rows : [el("tr", {}, el("td", { colspan: 3, class: "none" }, "Nothing has happened yet."))]));
}

function renderParties(m) {
  const V = CFG.chains.vault;
  const items = [
    ["Homeowner", m.homeowner], ["Contractor", m.rules.contractor], ["Site supervisor", m.rules.supervisor],
    ["AI inspector", /^0x0+$/.test(m.rules.aiInspector) ? null : m.rules.aiInspector],
    ["Escrow vault", CFG.contracts.vault], ["Autopilot (Reactive Network)", CFG.contracts.autopilot],
  ];
  const out = [];
  for (const [k, v] of items) {
    out.push(el("dt", {}, k), el("dd", {}, v ? addrLink(k.startsWith("Autopilot") ? CFG.chains.reactive : V, v, v) : "not used"));
  }
  $("#parties").replaceChildren(...out);
}

// ----------------------------------------------------------------------------
// Wallet and actions
// ----------------------------------------------------------------------------

let signerAddr = null;
let browser = null;

async function connect() {
  if (!window.ethereum) {
    flash("No wallet found. Install MetaMask or open this page in a wallet browser.", true);
    return null;
  }
  browser = new ethers.BrowserProvider(window.ethereum);
  const accounts = await browser.send("eth_requestAccounts", []);
  signerAddr = ethers.getAddress(accounts[0]);
  $("#connect").textContent = short(signerAddr);
  if (current) renderActions(current, current.titles);
  return signerAddr;
}

async function signerOn(chain) {
  if (!signerAddr) await connect();
  const hex = ethers.toQuantity(chain.chainId);
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (e) {
    if (e.code !== 4902) throw e;
    await window.ethereum.request({ method: "wallet_addEthereumChain", params: [{ chainId: hex, chainName: chain.name, rpcUrls: [chain.rpc], nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, blockExplorerUrls: chain.explorer ? [chain.explorer] : [] }] });
  }
  browser = new ethers.BrowserProvider(window.ethereum);
  return browser.getSigner();
}

function renderActions(m, titles) {
  m.titles = titles;
  const box = $("#actions");
  if (!signerAddr) { box.hidden = true; return; }
  const me = signerAddr.toLowerCase();
  const roles = [];
  if (me === m.homeowner.toLowerCase()) roles.push("homeowner");
  if (me === m.rules.contractor.toLowerCase()) roles.push("contractor");
  if (me === m.rules.supervisor.toLowerCase()) roles.push("supervisor");
  box.hidden = false;
  if (!roles.length) {
    $("#actions-who").textContent = "The connected wallet is not a party to this plan. You can still watch everything.";
    $("#actions-list").replaceChildren();
    return;
  }
  $("#actions-who").textContent = `You are the ${roles.join(" and the ")} of this plan. Actions go to the site journal on ${CFG.chains.journal.name}; the autopilot does the rest.`;
  const J = CFG.chains.journal;
  const cur = Number(m.state.current);
  const act = (label, fn) => {
    const b = el("button", { class: "btn small", type: "button" }, label);
    b.onclick = async () => {
      b.disabled = true;
      try {
        const s = await signerOn(J);
        const journal = new ethers.Contract(CFG.contracts.journal, ABI.journal, s);
        const tx = await fn(journal);
        flash(`Sent. Waiting for ${J.name}…`);
        await tx.wait();
        flash("Done. The autopilot will react within seconds.");
        tick();
      } catch (e) {
        flash(e.shortMessage || e.message, true);
      } finally {
        b.disabled = false;
      }
    };
    return b;
  };
  const list = [];
  const building = Number(m.state.status) === 1;
  if (roles.includes("supervisor") && building) list.push(act(`Sign off “${titles[cur]}”`, (j) => j.confirmStage(m.id, cur, ethers.ZeroHash, "signed off on site")));
  if (roles.includes("contractor") && building && !/^0x0+$/.test(m.rules.aiInspector)) {
    const input = el("input", { type: "url", placeholder: "Photo URL for the AI inspector", "aria-label": "Photo URL" });
    list.push(input, act("Ask for a photo check", async (j) => {
      const bytes = new Uint8Array(await (await fetch(input.value)).arrayBuffer());
      const hash = ethers.hexlify(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
      return j.requestInspection(m.id, cur, input.value, hash);
    }));
  }
  if ((roles.includes("homeowner") || roles.includes("contractor")) && !m.state.frozen && Number(m.state.status) <= 3) {
    list.push(act("Open a dispute", (j) => j.openDispute(m.id, prompt("What is the dispute about?") || "dispute")));
  }
  if (m.state.frozen && (roles.includes("supervisor") || m.state.disputeBy.toLowerCase() === me)) {
    list.push(act("Resolve the dispute", (j) => j.resolveDispute(m.id, "resolved")));
  }
  if ((roles.includes("homeowner") || roles.includes("contractor")) && Number(m.state.status) === 2) list.push(act("Sign the handover", (j) => j.signHandover(m.id)));
  if (roles.includes("homeowner") && Number(m.state.status) >= 2 && Number(m.state.status) <= 3) list.push(act("Report a defect", (j) => j.reportDefect(m.id, ethers.ZeroHash, prompt("Describe the defect") || "defect")));
  if ((roles.includes("supervisor") || roles.includes("homeowner")) && Number(m.state.openDefects) > 0) list.push(act("Close a defect", (j) => j.closeDefect(m.id, "fixed")));
  $("#actions-list").replaceChildren(...(list.length ? list : [el("span", { class: "none" }, "Nothing for you to do right now.")]));
}

function flash(text, err = false) {
  const n = $("#sync");
  n.textContent = text;
  n.style.color = err ? "var(--stop)" : "";
  const m = $("#setup-msg");
  m.textContent = text;
  m.className = `msg${err ? " err" : ""}`;
}

// ----------------------------------------------------------------------------
// Setup
// ----------------------------------------------------------------------------

function renderTemplates() {
  const list = $("#template-list");
  list.replaceChildren(...Object.values(TEMPLATES).map((t, i) =>
    el("label", { class: "tpl" }, el("input", { type: "radio", name: "tpl", value: t.id, checked: i === 1 }), el("b", {}, t.name), el("span", {}, t.blurb))));
  $("#f-ai").checked = !!Object.values(TEMPLATES)[1].useAi;
  const d = new Date(Date.now() + 86400000);
  $("#f-start").value = d.toISOString().slice(0, 10);
  if (CFG?.inspector) $("#f-ai-addr").value = CFG.inspector;
  $("#setup-form").addEventListener("change", (e) => {
    if (e.target.name === "tpl") $("#f-ai").checked = !!TEMPLATES[e.target.value].useAi;
  });
  $("#setup-form").addEventListener("input", preview);
  $("#setup-form").addEventListener("change", preview);
  $("#setup-form").addEventListener("submit", createPlan);
  preview();
}

function currentSetup() {
  const t = TEMPLATES[document.querySelector('input[name="tpl"]:checked').value];
  const demo = $("#f-demo").checked;
  const ai = $("#f-ai").checked;
  const startDate = new Date(`${$("#f-start").value}T08:00:00`);
  const start = demo ? Math.floor(Date.now() / 1000) + 60 : Math.floor(startDate.getTime() / 1000);
  const addr = (s) => (ethers.isAddress(s.trim()) ? ethers.getAddress(s.trim()) : null);
  const contractor = addr($("#f-contractor").value);
  const supervisor = addr($("#f-supervisor").value);
  const aiInspector = ai ? addr($("#f-ai-addr").value) : null;
  let total = 0n;
  try { total = ethers.parseEther(String($("#f-total").value || "0")); } catch {}
  const rules = buildRules(t, {
    contractor: contractor ?? ethers.ZeroAddress,
    supervisor: supervisor ?? ethers.ZeroAddress,
    aiInspector: aiInspector ?? ethers.ZeroAddress,
    totalWei: total,
    start,
    daySeconds: demo ? 60 : DAY,
    penaltyPeriod: BigInt(demo ? 60 : DAY),
  });
  return { t, rules, contractor, supervisor, ai, aiInspector, total, demo };
}

function preview() {
  const s = currentSetup();
  $("#f-ai-addr-wrap").hidden = !s.ai;
  const names = {};
  if (s.contractor) names[s.contractor.toLowerCase()] = "the contractor";
  if (s.supervisor) names[s.supervisor.toLowerCase()] = "the site supervisor";
  const lines = describeRules(s.t, s.rules, eth, (ts) => new Date(Number(ts) * 1000).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: s.demo ? "short" : undefined }), names);
  $("#rules-preview").replaceChildren(...lines.map((l) => el("li", {}, l)));
  $("#setup-total").textContent = `You pay ${eth(s.total + GAS_BUDGET)} once: ${eth(s.total)} into escrow and ${eth(GAS_BUDGET)} for the autopilot’s callbacks.`;
}

const GAS_BUDGET = ethers.parseEther("0.0003");

async function createPlan(e) {
  e.preventDefault();
  const s = currentSetup();
  const bad = [];
  for (const [id, ok] of [["#f-contractor", s.contractor], ["#f-supervisor", s.supervisor], ["#f-ai-addr", !s.ai || s.aiInspector]]) {
    $(id).setAttribute("aria-invalid", ok ? "false" : "true");
    if (!ok) bad.push(id);
  }
  if (bad.length) { flash("Check the highlighted addresses: each must be a 0x… address.", true); $(bad[0]).focus(); return; }
  if (s.total <= 0n) { flash("Enter a budget above zero.", true); return; }
  try {
    const signer = await signerOn(CFG.chains.vault);
    const vault = new ethers.Contract(CFG.contracts.vault, ABI.vault, signer);
    flash("Confirm the payment in your wallet…");
    const tx = await vault.createPlan(s.rules, $("#f-name").value.trim() || "My plan", s.t.stages.map((x) => x.title), s.ai ? s.t.stages.map((x) => x.check) : [], GAS_BUDGET, { value: s.total + GAS_BUDGET });
    flash("Funding the plan…");
    const rcpt = await tx.wait();
    const ev = rcpt.logs.map((l) => { try { return vault.interface.parseLog(l); } catch { return null; } }).find((x) => x?.name === "PlanCreated");
    flash(`Plan ${ev.args.planId} is funded. The autopilot is arming it now.`);
    location.hash = `#watch`;
    await tick();
    $("#plan-id").value = String(ev.args.planId);
    await showPlan(ev.args.planId);
  } catch (err) {
    flash(err.shortMessage || err.message, true);
  }
}

// ----------------------------------------------------------------------------
// Routing and refresh loop
// ----------------------------------------------------------------------------

function route() {
  const view = (location.hash || "#watch").slice(1);
  for (const v of ["watch", "setup", "how"]) $(`#view-${v}`).hidden = v !== view;
  for (const a of document.querySelectorAll(".views a")) {
    if (a.dataset.view === view) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

async function showPlan(id) {
  const m = await planModel(BigInt(id));
  if (!m) return;
  current = m;
  renderPlan(m);
}

let busy = false;
async function tick() {
  if (busy || !CFG) return;
  busy = true;
  try {
    await refresh();
    const plans = plansList();
    const sel = $("#plan-id");
    if (sel.options.length !== plans.length) {
      const keep = sel.value || params.get("plan") || (CFG.featuredPlan ? String(CFG.featuredPlan) : String(plans.at(-1)?.id ?? ""));
      sel.replaceChildren(...plans.map((p) => el("option", { value: String(p.id) }, `${p.id}: ${p.name}`)));
      if (keep) sel.value = keep;
    }
    if (!plans.length) { $("#plan-empty").hidden = false; $("#plan").hidden = true; }
    else await showPlan(sel.value);
    $("#sync").textContent = `Live · updated ${new Date().toLocaleTimeString("en-GB")}`;
    $("#sync").style.color = "";
  } catch (e) {
    $("#sync").textContent = `Could not reach a chain (${e.shortMessage || e.message}). Retrying…`;
  } finally {
    busy = false;
  }
}

async function main() {
  route();
  window.addEventListener("hashchange", route);
  $("#connect").onclick = () => connect().catch((e) => flash(e.message, true));
  if (!CFG) {
    $("#plan-empty").hidden = false;
    $("#plan-empty").replaceChildren(el("p", {}, `No deployment configured for “${NETWORK}”. Run npm run deploy -- --network ${NETWORK}.`));
    renderTemplates();
    return;
  }
  $("#net").textContent = CFG.chains.vault.chainId === CFG.chains.reactive.chainId ? CFG.chains.vault.name : `${CFG.chains.vault.name} + ${CFG.chains.reactive.name}`;
  renderTemplates();
  $("#plan-id").addEventListener("change", (e) => showPlan(e.target.value));
  await loadSnapshot();
  await tick();
  setInterval(tick, 6000);
}

main();
