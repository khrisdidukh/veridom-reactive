# Narration script (optional voice-over, about 2 minutes 50 seconds)

The video already carries burned-in captions, so it works silently. If you record a voice-over, read
one block per scene; the blocks follow the order of `video/record.mjs` (timings are approximate: the explorer pages load at their own pace).

**0:00 – Title (6 s)**
Veridom Autopilot: construction payments that run themselves.

**0:06 – Why (11 s)**
I'm about to build a house in Lower Austria. Paying the builder takes two to three years of
instalments, each with a sign-off, a deadline, penalties, disputes, and money held back for the warranty.
I want to set those rules once and stop watching the calendar.

**0:17 – Set up (20 s)**
I pick a template: here, interior works. I enter who builds and who signs off on site, a budget and a
start date. The app reads the rules back in plain words, and one payment funds the escrow and switches
the autopilot on.

**0:37 – The plan (24 s)**
This plan ran on Base Sepolia and Reactive Lasna. After funding, nobody pressed a payment button.
Stage two was signed off late: Reactive Network's cron woke the autopilot, it flagged the stage overdue,
and the payout sent a two per cent penalty back to me. Stage three was signed off during a dispute, so it
stayed frozen until the dispute was resolved, and was paid the same minute.

**1:01 – Every loop (15 s)**
Each row is one loop: the event that woke the autopilot, its decision on Reactive Network, and the
callback it sent to the vault on Base Sepolia. Sign-offs, AI verdicts, disputes, the handover and clock
ticks all go through the same reactive contract.

**1:16 – On the explorers (16 s)**
Here is the reactive transaction on Reactive Lasna that ordered the late payout with its penalty,
and here is the callback it caused on Base Sepolia: the callback proxy delivered it to the gateway,
and inside that one transaction the vault paid the contractor and sent the penalty back to me.

**1:32 – AI (11 s)**
The AI inspector runs CLIP on the contractor's site photo. A wrong photo is rejected; the right one
counts as a sign-off next to the supervisor's.

**1:43 – Missed deadline (12 s)**
The window job was never signed off. The clock flagged it, then cancelled the plan and refunded me.

**1:55 – How it works (9 s)**
The autopilot only subscribes to the cron while a deadline or a warranty is running, so an idle
autopilot costs nothing.

**2:04 – Close (7 s)**
Set it once, and forget it. The code, the tests and every transaction are on GitHub.
