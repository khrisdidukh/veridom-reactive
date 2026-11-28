# Veridom Autopilot

**Construction payments that run themselves.** A homeowner sets the rules once: pay each stage when
the site supervisor signs it off, take a late penalty off a stage that missed its deadline, cancel and
refund if a job is abandoned, stop everything during a dispute, and keep the retention until the warranty
ends. A reactive contract on [Reactive Network](https://reactive.network) does the rest. Nobody has
to press a button, and no server runs the rules.

Built for the Reactive Omni Buildathon, track **Set It and Forget It**, with an AI photo inspector for
**Reactive Meets AI**.

- Web app: <https://khrisdidukh.github.io/veridom-reactive/>
- Every on-chain loop with explorer links: [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md)
- Demo video (under 3 minutes): see the BUIDL page

<!-- DEPLOYMENT:START -->
### Deployed on testnets

| Contract | Chain | Address |
|---|---|---|
| PaymentAutopilot (reactive) | Reactive Lasna | [0x8dD33Ac4736467c17D42aD9D01e58af397aF9915](https://lasna.reactscan.net/address/0x8dD33Ac4736467c17D42aD9D01e58af397aF9915) |
| SiteJournal (origin) | Base Sepolia | [0x1CC213A32204Bd9b39FfCd376e30b3A29ebfaa81](https://sepolia.basescan.org/address/0x1CC213A32204Bd9b39FfCd376e30b3A29ebfaa81) |
| EscrowVault (origin + destination) | Base Sepolia | [0xaA91e4932eD9A57C99a7495641D84a7eE97adCb9](https://sepolia.basescan.org/address/0xaA91e4932eD9A57C99a7495641D84a7eE97adCb9) |
| AutopilotGateway (callback) | Base Sepolia | [0x9DD2Ecd0a65EDf876B62ad5027759DbC1E2b51E1](https://sepolia.basescan.org/address/0x9DD2Ecd0a65EDf876B62ad5027759DbC1E2b51E1) |

### One loop of each kind

| Origin event | Reactive tx (Reactive Lasna) | Callback tx (Base Sepolia) | Result |
|---|---|---|---|
| StageConfirmed [0xa4031aec…](https://sepolia.basescan.org/tx/0xa4031aec724a2bbaaaa3a20e186e464b8c8d8a86205328d68de0d4a9aa362050) | [0xb538c35c…](https://lasna.reactscan.net/tx/0xb538c35c076007adc899c7e8f0313a6bc4536e7bace1f191e138ebc709ba50e2) | [0x58400c3f…](https://sepolia.basescan.org/tx/0x58400c3f9d8bc7b3c04ffc6570b16d50b0367d902b294aa9985c05ca12e8e6c2) | `release` → StagePaid |
| Cron tick [0xab16379f…](https://lasna.reactscan.net/tx/0xab16379faf3e784a58a100dfbef19b19909c3578f732bf39927d3ee1ff7e5502) | [0x698ad08d…](https://lasna.reactscan.net/tx/0x698ad08db8e7c2bf516283c8cff86dc7002725a3764ba220f37a45aa261e1855) | [0xe7df48cd…](https://sepolia.basescan.org/tx/0xe7df48cdb14b11b78cc6cc040f92574b307ce28ce49347daf5fd8b314f862e7f) | `flagOverdue` → StageOverdue |
| Cron tick [0x91fceb86…](https://lasna.reactscan.net/tx/0x91fceb8666ae621fb1e5a4f7188662640dce9370864e9e3628513d3a332fa400) | [0xeb2510d4…](https://lasna.reactscan.net/tx/0xeb2510d42aa964857816047c63dc2e4b576eaf959ab4d8f4cdd930cb45bcf914) | [0xdcbd62f3…](https://sepolia.basescan.org/tx/0xdcbd62f3ce84fa0527674f35046e9b995bfbf338dce821372163acf7a0e32f45) | `cancel` → PlanCancelled |
| DisputeOpened [0xc3b3b3ff…](https://sepolia.basescan.org/tx/0xc3b3b3ff30daa54e59a3f2519dde52a8de10283d9e304e4d3c58b40a126e0c47) | [0x253d3945…](https://lasna.reactscan.net/tx/0x253d394500cb78106857f3f17f5601846414da7f28347ba9d67a8173fdc5c199) | [0x382c38f4…](https://sepolia.basescan.org/tx/0x382c38f42ab4099ec513549c97434615d7a9480095d5fe246f0e46ccd96ada13) | `setFrozen` → FrozenChanged |
| DisputeResolved [0x77ef437c…](https://sepolia.basescan.org/tx/0x77ef437c3eeba807d7c6271c77e9bcfe722903f6791759ab50531d4dad308e6c) | [0x03375096…](https://lasna.reactscan.net/tx/0x03375096101c05e5b3097ec2e70b7d9794a77078621d09a97b6678d3e8714c28) | [0x5e11fa82…](https://sepolia.basescan.org/tx/0x5e11fa82aa9799444481d1ea669693583b238961fd3c92a9208672329172e603) | `setFrozen` → FrozenChanged |
| DisputeResolved [0x77ef437c…](https://sepolia.basescan.org/tx/0x77ef437c3eeba807d7c6271c77e9bcfe722903f6791759ab50531d4dad308e6c) | [0x03375096…](https://lasna.reactscan.net/tx/0x03375096101c05e5b3097ec2e70b7d9794a77078621d09a97b6678d3e8714c28) | [0x8c154b45…](https://sepolia.basescan.org/tx/0x8c154b45812cae9aa8311be436751a948d385451503e77a6de0ab5388d814c3e) | `release` → StagePaid |
| HandoverSigned [0x543da450…](https://sepolia.basescan.org/tx/0x543da450be1acabd240cc9df8855aa31f2ac2a0acbe206f2af15d1cfb9b64c0b) | [0x63dd4401…](https://lasna.reactscan.net/tx/0x63dd44010ebc2c7676f42b5acf13ca4c3d8d3a62df6bc97bdbf1e20164827d33) | [0x470a10d3…](https://sepolia.basescan.org/tx/0x470a10d3e3e09aed61f1d05430a45b17bf7c5776299430853625ac4f2ee1b1b6) | `startWarranty` → WarrantyStarted |
| Cron tick [0x4f528bdf…](https://lasna.reactscan.net/tx/0x4f528bdfbd92e553ad8d20c7c0414913012a2f8c6cd5725884e45233c6191def) | [0x6f27f5c3…](https://lasna.reactscan.net/tx/0x6f27f5c342cbeae4db82e515f607b270405c9b90825ad6fc2076adc346cda5a9) | [0x89327ddc…](https://sepolia.basescan.org/tx/0x89327ddccd930b1be3f23d02c97513af9cea35d4b86d11420e1972c55da468a6) | `releaseRetention` → RetentionReleased |

All 22 reactive transactions and 9 full loops: [docs/TRANSACTIONS.md](docs/TRANSACTIONS.md).
<!-- DEPLOYMENT:END -->

## Why I built it

I'm buying a plot in the Waldviertel, Lower Austria, and will build a house on it. Paying for a house
build is a long series of small, stressful decisions: is the stage really done, is it late, how much
of the money should I hold back, what happens if the builder walks away? In Austria the law already
gives a template for this (Ratenplan B, § 10 BTVG: 10 · 30 · 20 · 12 · 17 · 9 % plus a 2 % remainder
held for three years after handover), but in practice someone still has to watch the calendar and
move the money by hand for two or three years.

I run [Veridom](https://veridom.space), an app for people who build their own house. Veridom
Autopilot is its payment module: the rules a homeowner and a builder agree on become a contract that
watches the site log and the calendar and acts on its own.

## What the autopilot does

| When this happens | The autopilot does this |
|---|---|
| The homeowner funds a plan on the escrow vault | Copies the rules to Reactive Network and arms the plan |
| The site supervisor signs off a stage in the site journal (and, if the plan asks for it, the AI inspector approves the photos) | Pays that stage to the contractor. Stages are always paid in order |
| A stage passes its deadline without a sign-off | Marks it overdue on the vault. When it is finally signed off, the late penalty (e.g. 0.1 % per day, at most 5 %) goes back to the homeowner |
| A stage is still not done when the grace period ends | Cancels the plan and refunds everything not yet paid to the homeowner |
| The homeowner or the contractor opens a dispute | Freezes every payment and every clock. When the supervisor (or whoever opened it) resolves it, all open deadlines move back by the time lost |
| Both parties sign the handover | Starts the warranty clock |
| The homeowner reports a defect during the warranty | Holds the retention until the defect is closed |
| The warranty ends with no open defect | Pays the retention to the contractor and closes the plan |
| The vault did not confirm a payment within 10 minutes | Sends the callback again (the vault ignores duplicates) |
| Homeowner and contractor agree on a split directly on the vault | Stands down for that plan |

Three ready-made templates in the web app cover a new house (Austrian Ratenplan B), interior works
(wiring, floor heating, screed, with AI photo checks) and a single job with a deadline. The homeowner
fills in two addresses, a budget and a start date, reads the rules back in plain words, and pays once.

## How Reactive Network is used

![Architecture](web/architecture.svg)

Four contracts:

| Contract | Chain | Role |
|---|---|---|
| [`SiteJournal`](src/SiteJournal.sol) | Base Sepolia | Origin. A public site log: sign-offs, photo inspection requests, AI verdicts, disputes, handover, defects. Holds no money and no rules |
| [`EscrowVault`](src/EscrowVault.sol) | Base Sepolia | Origin and destination. Holds the money, emits `PlanCreated` (the rules) and `Ack` (a payment landed), and only moves money when its gateway tells it to. Enforces invariants: each stage once and in order, penalty under its cap, nothing while frozen |
| [`AutopilotGateway`](src/AutopilotGateway.sol) | Base Sepolia | Callback contract. Accepts calls only from Reactive's callback proxy **and** only when they were requested by our autopilot. Holds the callback fee balance, so fees can never be paid out of escrow |
| [`PaymentAutopilot`](src/PaymentAutopilot.sol) | Reactive Lasna | Reactive contract. The state machine with all the rules and timers |

Why this needs a reactive contract rather than a plain escrow:

- **Time.** A smart contract cannot wake up on its own. Deadlines, grace periods and a three-year
  warranty only work if something acts at the right moment. The autopilot subscribes to Reactive
  Network's cron (`Cron10` in the demo, `Cron1000` is enough in production) and checks its timers on
  every tick. When no plan has a timer running, it **unsubscribes** from the cron and costs nothing;
  it subscribes again the moment a deadline matters (`_syncClock` in `PaymentAutopilot.sol`).
- **Several sources of truth.** Sign-offs come from people, verdicts from a model, the rules and
  payment confirmations from the vault. The autopilot combines events from two contracts (on the same
  or on different chains; `npm run deploy -- --network testnet-x` puts the journal on Ethereum Sepolia)
  and keeps the state that ties them together: which sign-offs are in, how late a stage is, who opened
  a dispute, whether both handover signatures arrived.
- **A closed loop.** Every money action is acknowledged by the vault with an `Ack` event, which the
  autopilot also subscribes to. A payment is only "done" when the acknowledgement arrives; otherwise
  the autopilot sends it again. The `Ack` of one stage is also what triggers the payout of the next
  stage if it was already signed off.
- **Explainability.** Every decision is a `Decision` event on Reactive Network with a plain-language
  reason and the origin chain and transaction hash, so each loop can be followed from the explorer.

Subscriptions are narrow: seven journal event types and two vault event types. Inspection requests
are not subscribed, because they are for the AI inspector, not the autopilot.

## The AI inspector (Reactive Meets AI)

[`inspector/`](inspector/) runs a neural network inside the loop:

1. The contractor posts `InspectionRequested(plan, stage, photoUrl, sha256)` to the site journal.
2. The inspector downloads the photo, checks its hash, and asks **CLIP** (`Xenova/clip-vit-base-patch32`,
   running locally through ONNX Runtime) which description fits the photo best: each stage of the plan
   (e.g. "white underfloor heating pipes laid in loops on black floor panels") plus distractors such as
   "an empty building plot" or "a selfie".
3. It posts `AiVerdict(plan, stage, approved, confidence, evidenceHash, model)` to the journal. The full
   scores are saved in [`inspector/evidence/`](inspector/evidence/); their keccak256 is the on-chain evidence hash.
4. The autopilot counts the verdict only if it comes from the plan's AI inspector address and the
   confidence is above the plan's threshold. A later rejection withdraws an earlier approval. When the
   plan requires both, a stage is paid only after the supervisor **and** the model agree.

On the demo photos the model approves the right stage (99 %, 74 %, 97 %) and rejects a wiring photo
submitted as "screed poured". The model never moves money itself; it is one of the sign-offs the reactive
contract weighs.

## Try it

**Watch the live testnet deployment** in the [web app](https://khrisdidukh.github.io/veridom-reactive/):
pick a plan and see the schedule and every loop (event → reactive transaction → callback) with links.

**Run the whole system locally** (Foundry and Node 20+). One anvil chain plays Base Sepolia, and
[`scripts/local-omni.mjs`](scripts/local-omni.mjs) plays Reactive Network: it relays matching events to
`react()` as the system contract, delivers callbacks through a mock proxy, and emits cron ticks.

```bash
git clone --recursive https://github.com/khrisdidukh/veridom-reactive && cd veridom-reactive
npm install && forge build
npm run local                                # terminal 1: anvil + Omni emulator
npm run deploy -- --network local            # terminal 2
npm run demo -- --network local              # the scripted story below, about 15 minutes
npm run web                                  # http://localhost:5173/?network=local
```

**Deploy to testnets yourself.** Put a testnet-only private key in `keys/deployer.key` (git-ignored)
and send it about 0.05 testnet ETH (Ethereum Sepolia, Base Sepolia, or both). Then one command does
everything below, skipping steps that are already done:

```bash
npm run finish     # lREACT + Base Sepolia funding, deploy, demo with the AI inspector, trace, video, submission text
```

or step by step:

```bash
npm run fund -- --react 0.04 --bridge 0.01   # SepETH -> lREACT (Reactive faucet, 1 ETH = 100 lREACT) and -> Base Sepolia
npm run deploy -- --network testnet          # journal + vault on Base Sepolia, autopilot on Lasna
npm run demo -- --network testnet            # starts the AI inspector and runs the story
npm run trace -- --network testnet           # proves every loop and writes docs/TRANSACTIONS.md
```

The scripted demo compresses time (a "day" lasts a minute) and runs two plans side by side:

- **Interior works** (supervisor + AI): stage 1 is approved by the model and the supervisor and paid at
  once; stage 2 is signed off late, so the cron flags it overdue and the payout carries a penalty back to
  the homeowner; during stage 3 the homeowner opens a dispute, the model rejects a wrong photo and approves
  the right one, the supervisor signs off, nothing moves until the dispute is resolved, and then the stage is
  paid immediately; both sign the handover, the warranty clock runs out, the retention is released and the
  plan closes.
- **Window installer**: nobody ever signs off. The cron flags the stage overdue, and after the grace period
  the autopilot cancels the plan and refunds the homeowner.

## Tests

```bash
forge test
```

27 tests run the contracts against [`test/utils/OmniSim.sol`](test/utils/OmniSim.sol), a small Omni
simulator: a mock system contract at `0x8888…8888` that, like the real one, only emits `Subscribe`,
`Unsubscribe` and `CallbackRequest` events; a mock callback proxy that injects the reactive contract's
address into the first callback argument; and a relay that delivers matching logs and cron ticks
until the system is quiet. They cover the full lifecycle, stage order, penalties and their cap,
cancel and refund, disputes and deadline shifting, defects holding the retention, AI approval and
rejection, lost callbacks and retries without double payment, the settlement escape hatch, the
cron subscription switching on and off, forged callbacks, and the 900,000-gas cap of a reactive
transaction (worst case measured: 10 plans of 12 stages with AI, about 600k gas).

## Security notes and limits

- The gateway checks both the callback proxy (`onlyServiceProvider`) and the requesting reactive
  contract (`onlyCallbackSender`). The vault accepts money instructions only from its gateway.
- Callback fees live in the gateway and are prepaid from each plan's small gas budget at creation;
  escrowed ETH is never used for fees.
- Payments are pushed with a gas stipend; if a recipient rejects ETH, the amount is kept for `withdrawOwed`.
- If Reactive Network were unavailable, homeowner and contractor can always settle directly on the vault.
- One autopilot watches at most 10 open plans so that every cron tick stays under the reactive gas cap.
  More plans need another vault and autopilot pair.
- The site supervisor is trusted for sign-offs, as on a real building site. The AI inspector is trusted
  for its verdicts only when the plan names it; its evidence is public.
- Testnet only; the contracts are not audited.

## Repository

```
src/        Solidity contracts (Foundry)
test/       Foundry tests and the Omni simulator
scripts/    deploy, fund, demo, trace, local emulator, static server
inspector/  AI inspector service (CLIP via ONNX Runtime) and its evidence files
web/        the web app (plain HTML, CSS and ES modules; no build step)
docs/       generated transaction tables
```

## Credits

Demo photos from Wikimedia Commons: "Electrical-wiring-rough-in.jpg" by Amy Bonilla (CC BY-SA 2.0),
"Dornbirn-Ebnit-underfloor heating-system-03ASD.jpg" and "Dornbirn-liquid screed-02ASD.jpg" by Asurnipal
(CC BY-SA 4.0), "Mansard-window-installation-vapor-barrier-before-finishing.jpg" by WorkerDi (CC BY-SA 4.0).
Resized for the web. Reactive Network libraries: [reactive-lib-omni](https://github.com/Reactive-Network/reactive-lib-omni).

MIT licence. © 2026 Khrystyna Didukh.
