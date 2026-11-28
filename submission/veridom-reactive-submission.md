# Veridom Autopilot — DoraHacks BUIDL submission (ready to paste)

Hackathon: Reactive Omni Buildathon. Each section below matches one field of the BUIDL form.

---

## BUIDL name
Veridom Autopilot

## Logo
`submission/logo.png` (480 × 480)

## Vision (short description)
Construction payments that run themselves. A homeowner sets the rules once; a reactive contract on Reactive Network pays each stage on sign-off, takes late penalties, refunds abandoned jobs, freezes during disputes and releases the retention after the warranty.

## Tracks
- **Set It and Forget It** (main)
- **Reactive Meets AI** (a CLIP neural network inspects site photos inside the loop)

## Links
- GitHub: https://github.com/khrisdidukh/veridom-reactive
- Live app: https://khrisdidukh.github.io/veridom-reactive/
- Demo video (under 3 minutes): (pending: YouTube link, added after upload)
- Every loop with explorer links: https://github.com/khrisdidukh/veridom-reactive/blob/main/docs/TRANSACTIONS.md
- Parent product: https://veridom.space

## Deployed contract addresses
| Contract | Chain | Address |
|---|---|---|
| PaymentAutopilot (reactive contract) | Reactive Lasna (5318007) | 0x8dD33Ac4736467c17D42aD9D01e58af397aF9915 — https://lasna.reactscan.net/address/0x8dD33Ac4736467c17D42aD9D01e58af397aF9915 |
| SiteJournal (origin) | Base Sepolia (84532) | 0x1CC213A32204Bd9b39FfCd376e30b3A29ebfaa81 — https://sepolia.basescan.org/address/0x1CC213A32204Bd9b39FfCd376e30b3A29ebfaa81 |
| EscrowVault (origin + destination) | Base Sepolia (84532) | 0xaA91e4932eD9A57C99a7495641D84a7eE97adCb9 — https://sepolia.basescan.org/address/0xaA91e4932eD9A57C99a7495641D84a7eE97adCb9 |
| AutopilotGateway (callback contract) | Base Sepolia (84532) | 0x9DD2Ecd0a65EDf876B62ad5027759DbC1E2b51E1 — https://sepolia.basescan.org/address/0x9DD2Ecd0a65EDf876B62ad5027759DbC1E2b51E1 |

## Transaction hashes: the full loop (origin event → reactive transaction → callback)
1. **StageConfirmed → release** (plan 1): supervisor signed off; all sign-offs collected; paying the contractor
   - Origin: https://sepolia.basescan.org/tx/0xa4031aec724a2bbaaaa3a20e186e464b8c8d8a86205328d68de0d4a9aa362050
   - Reactive tx: https://lasna.reactscan.net/tx/0xb538c35c076007adc899c7e8f0313a6bc4536e7bace1f191e138ebc709ba50e2
   - Callback tx: https://sepolia.basescan.org/tx/0x58400c3f9d8bc7b3c04ffc6570b16d50b0367d902b294aa9985c05ca12e8e6c2 (StagePaid)
2. **StageConfirmed → release** (plan 1): supervisor signed off; all sign-offs collected; paying the contractor
   - Origin: https://sepolia.basescan.org/tx/0xec04262e5fad02fd30fd2a790e132d38e3fb19c9b5326c34a7a9b391d0c6131b
   - Reactive tx: https://lasna.reactscan.net/tx/0x327e721d600a0e87a3406267594fe4a6a1dc8fbd5e5d3cdb7433f8e351aac9eb
   - Callback tx: https://sepolia.basescan.org/tx/0x164cb78c2a663c195af181c9f9988b911570b5589c84a9a38f68579550733d1f (StagePaid)
3. **Cron tick → flagOverdue** (plan 2): deadline passed without sign-off: penalty clock started
   - Origin: https://lasna.reactscan.net/tx/0xab16379faf3e784a58a100dfbef19b19909c3578f732bf39927d3ee1ff7e5502
   - Reactive tx: https://lasna.reactscan.net/tx/0x698ad08db8e7c2bf516283c8cff86dc7002725a3764ba220f37a45aa261e1855
   - Callback tx: https://sepolia.basescan.org/tx/0xe7df48cdb14b11b78cc6cc040f92574b307ce28ce49347daf5fd8b314f862e7f (StageOverdue)
4. **Cron tick → cancel** (plan 2): grace period over: cancel and refund the homeowner
   - Origin: https://lasna.reactscan.net/tx/0x91fceb8666ae621fb1e5a4f7188662640dce9370864e9e3628513d3a332fa400
   - Reactive tx: https://lasna.reactscan.net/tx/0xeb2510d42aa964857816047c63dc2e4b576eaf959ab4d8f4cdd930cb45bcf914
   - Callback tx: https://sepolia.basescan.org/tx/0xdcbd62f3ce84fa0527674f35046e9b995bfbf338dce821372163acf7a0e32f45 (PlanCancelled)
5. **DisputeOpened → setFrozen** (plan 1): dispute opened: all payments frozen
   - Origin: https://sepolia.basescan.org/tx/0xc3b3b3ff30daa54e59a3f2519dde52a8de10283d9e304e4d3c58b40a126e0c47
   - Reactive tx: https://lasna.reactscan.net/tx/0x253d394500cb78106857f3f17f5601846414da7f28347ba9d67a8173fdc5c199
   - Callback tx: https://sepolia.basescan.org/tx/0x382c38f42ab4099ec513549c97434615d7a9480095d5fe246f0e46ccd96ada13 (FrozenChanged)
6. **HandoverSigned → startWarranty** (plan 1): contractor signed handover; both signed the handover: warranty clock started
   - Origin: https://sepolia.basescan.org/tx/0x543da450be1acabd240cc9df8855aa31f2ac2a0acbe206f2af15d1cfb9b64c0b
   - Reactive tx: https://lasna.reactscan.net/tx/0x63dd44010ebc2c7676f42b5acf13ca4c3d8d3a62df6bc97bdbf1e20164827d33
   - Callback tx: https://sepolia.basescan.org/tx/0x470a10d3e3e09aed61f1d05430a45b17bf7c5776299430853625ac4f2ee1b1b6 (WarrantyStarted)
7. **Cron tick → releaseRetention** (plan 1): warranty over, no open defects: release retention
   - Origin: https://lasna.reactscan.net/tx/0x4f528bdfbd92e553ad8d20c7c0414913012a2f8c6cd5725884e45233c6191def
   - Reactive tx: https://lasna.reactscan.net/tx/0x6f27f5c342cbeae4db82e515f607b270405c9b90825ad6fc2076adc346cda5a9
   - Callback tx: https://sepolia.basescan.org/tx/0x89327ddccd930b1be3f23d02c97513af9cea35d4b86d11420e1972c55da468a6 (RetentionReleased)

All 22 reactive transactions and 9 full loops (10 callbacks) are listed in docs/TRANSACTIONS.md. Each callback there is matched exactly: the payload the reactive transaction requested equals the payload the callback proxy delivered.

## Details (BUIDL description)

### The problem
I'm buying a plot in the Waldviertel, Lower Austria, and will build a house on it. A house build is paid in instalments over two to three years. Each one needs a sign-off, a check against a deadline, a decision about late penalties, a stop when something is disputed, and part of the money is held back until the warranty ends. Austria even has a legal template for it (Ratenplan B, § 10 BTVG: 10 · 30 · 20 · 12 · 17 · 9 %, the rest held for three years after handover), but in practice the homeowner still watches the calendar and moves the money by hand.

### What I built
Veridom Autopilot turns those rules into a reactive contract. The homeowner picks a template in the web app (new house in Austrian stages, interior works, or one job with a deadline), enters the contractor's and the site supervisor's addresses, a budget and a start date, reads the rules back in plain words, and funds the plan in one transaction. From then on:

- When the supervisor signs off a stage in the site journal (and, if the plan requires it, the AI inspector approves the photos), the autopilot pays that stage. Stages are paid in order.
- When a deadline passes without a sign-off, the network cron wakes the autopilot, which marks the stage overdue. The late penalty (per day, capped) is taken off the payout and returned to the homeowner.
- If the stage is still not done after the grace period, the autopilot cancels the plan and refunds everything not yet paid.
- If either party opens a dispute, every payment and every clock stops; when it is resolved, all open deadlines move back by the time lost.
- When both sign the handover, the warranty clock starts; an open defect holds the retention; when the warranty ends with no open defect, the retention is paid and the plan closes.
- Every payment is confirmed by the vault with an `Ack` event; without it, the autopilot sends the callback again (the vault ignores duplicates).

### How Reactive Network does the real work
- **Time.** Deadlines, grace periods and the warranty only work if something acts at the right moment. The autopilot subscribes to Reactive Network's cron only while some plan has a timer running, and unsubscribes when nothing is pending, so an idle autopilot costs nothing.
- **State across many events.** It mirrors each plan's rules from the vault's `PlanCreated` event and combines sign-offs from people, verdicts from a model, disputes, handover signatures and payment acknowledgements into one state machine.
- **A closed loop.** Callbacks go to a gateway contract that accepts only calls from the callback proxy requested by this autopilot. The vault acknowledges each payment, the autopilot listens for that acknowledgement, and the acknowledgement of one stage triggers the payout of the next if it was already signed off.
- **Traceable.** Each decision is a `Decision` event on Reactive Network with a plain-language reason and the origin chain and transaction hash. The web app shows every loop as event → reactive transaction → callback, with explorer links.

### Reactive Meets AI
The contractor posts a photo request to the site journal. An inspector service runs CLIP (Xenova/clip-vit-base-patch32, locally through ONNX Runtime, no API key) and scores the photo against each stage description of the plan and against distractors, then posts its verdict and the hash of the full scores on-chain. The autopilot counts it as a sign-off only if it comes from the plan's inspector address with enough confidence; a later rejection withdraws an earlier approval. In the testnet run the model approved the right photos (99 %, 74 %, 97 %) and rejected wiring-rough-in.jpg submitted as "Screed poured".

### Craft
- 27 Foundry tests on a small Omni simulator (system contract that only emits events, callback proxy that injects the sender, cron ticks), including retries without double payment, forged callbacks, and the 900,000-gas cap of a reactive transaction (worst case measured ≈ 600k).
- The whole system runs locally in three commands with an Omni emulator (anvil + relayer), so anyone can try it without testnet funds.
- Escrowed money never pays callback fees: fees live in the gateway, prepaid from each plan's small gas budget. Homeowner and contractor can always settle directly on the vault, so funds never depend on the automation alone.
- Plain HTML/CSS/JS web app with no build step; the README explains the architecture, the loop and how to reproduce every transaction.

### Why it matters to me
This is the payment module of Veridom, my app for people who build their own house. I will use it for my own build.

### Tech
Solidity 0.8.30, Foundry, reactive-lib-omni, Reactive Lasna, Base Sepolia, ethers v6, transformers.js (CLIP, ONNX Runtime), Playwright for the demo recording.

## Team
Khrystyna Didukh — founder of Veridom (veridom.space), Vienna. GitHub: khrisdidukh. Solo entry.

## Other form fields (if shown)
- Category / tags: Infrastructure, DeFi automation, AI, Real-world payments
- Is this an AI agent? No: a reactive contract with an AI model (CLIP) inside the loop
- Project website: https://khrisdidukh.github.io/veridom-reactive/
- Social: https://x.com/KhDidukh · https://www.linkedin.com/in/khrystynadidukh358

## How to test (for judges)
1. Open https://khrisdidukh.github.io/veridom-reactive/, pick plan 1 and look at the schedule and the loop table (explorer links in every row).
2. Run locally: `git clone --recursive https://github.com/khrisdidukh/veridom-reactive && cd veridom-reactive && npm install && forge build && forge test`, then `npm run local`, `npm run deploy -- --network local`, `npm run demo -- --network local`, `npm run web`.
