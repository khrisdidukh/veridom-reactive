// Ready-made automations. A homeowner picks one, fills in names, money and dates, and is done.
// Shared by the web app and scripts/demo.mjs.

export const DAY = 86400;

export const TEMPLATES = {
  btvg: {
    id: "btvg",
    name: "New house: Austrian staged plan",
    blurb:
      "Six instalments as in Ratenplan B of the Austrian Bauträgervertragsgesetz (§ 10 BTVG): 10 · 30 · 20 · 12 · 17 · 9 %, " +
      "and the remaining 2 % held for three years after handover.",
    stages: [
      { title: "Construction start (building permit)", pct: 10, check: "a photo of an excavated building site with a concrete foundation" },
      { title: "Shell and roof", pct: 30, check: "a photo of a house shell with brick walls and a finished roof" },
      { title: "Rough-in installations", pct: 20, check: "a photo of electrical cables being installed inside open walls" },
      { title: "Facade and windows", pct: 12, check: "a photo of a new house with installed windows and a rendered facade" },
      { title: "Ready to move in", pct: 17, check: "a photo of a finished empty room with painted walls and a floor" },
      { title: "Whole project finished", pct: 9, check: "a photo of a finished house with a landscaped garden" },
    ],
    retentionPct: 2,
    stageDays: [30, 150, 210, 270, 360, 420],
    warrantyDays: 3 * 365,
    penaltyBpsPerDay: 10, // 0.1 % of the stage amount per day late
    penaltyCapBps: 500, // at most 5 %
    cancelGraceDays: 60,
  },
  interior: {
    id: "interior",
    name: "Interior works: wiring, floor heating, screed",
    blurb: "Three trades in a row. Each stage is paid when the site supervisor signs off and the AI inspector agrees with the photos.",
    stages: [
      { title: "Electrical rough-in", pct: 35, check: "a photo of electrical cables being installed inside open walls" },
      { title: "Underfloor heating", pct: 35, check: "a photo of white underfloor heating pipes laid in loops on black floor panels" },
      { title: "Screed poured", pct: 30, check: "a photo of wet grey liquid screed being poured over a floor" },
    ],
    retentionPct: 5,
    stageDays: [14, 28, 42],
    warrantyDays: 2 * 365,
    penaltyBpsPerDay: 20,
    penaltyCapBps: 500,
    cancelGraceDays: 21,
    useAi: true,
  },
  single: {
    id: "single",
    name: "One job with a deadline",
    blurb: "A single trade, e.g. a window installer. Paid on sign-off; if the job is not done by the deadline plus a grace period, all the money comes back to you.",
    stages: [{ title: "Windows installed", pct: 100, check: "a photo of a new house with installed windows and a rendered facade" }],
    retentionPct: 0,
    stageDays: [21],
    warrantyDays: 0,
    penaltyBpsPerDay: 50,
    penaltyCapBps: 1000,
    cancelGraceDays: 14,
  },
};

/**
 * Turns a template + the homeowner's inputs into the on-chain Rules struct.
 * @param {object} t template
 * @param {object} o { contractor, supervisor, aiInspector, totalWei (bigint), start (unix s), daySeconds }
 */
export function buildRules(t, o) {
  const day = BigInt(o.daySeconds ?? DAY);
  const total = BigInt(o.totalWei);
  const retention = (total * BigInt(Math.round(t.retentionPct * 100))) / 10000n;
  const toStages = total - retention;
  const sumPct = t.stages.reduce((a, s) => a + s.pct, 0);
  const amounts = t.stages.map((s) => (toStages * BigInt(Math.round(s.pct * 100))) / BigInt(sumPct * 100));
  amounts[amounts.length - 1] += toStages - amounts.reduce((a, b) => a + b, 0n); // rounding dust to the last stage
  const start = BigInt(o.start);
  const deadlines = (o.stageSeconds ?? t.stageDays.map((d) => BigInt(d) * day)).map((s) => start + BigInt(s));
  return {
    contractor: o.contractor,
    supervisor: o.supervisor,
    aiInspector: o.aiInspector ?? "0x0000000000000000000000000000000000000000",
    aiMinConfidenceBps: o.aiMinConfidenceBps ?? 6000,
    amounts,
    deadlines,
    retention,
    warrantyDuration: BigInt(o.warrantySeconds ?? BigInt(t.warrantyDays) * day),
    penaltyBpsPerPeriod: o.penaltyBps ?? t.penaltyBpsPerDay,
    penaltyPeriod: o.penaltyPeriod ?? day,
    penaltyCapBps: t.penaltyCapBps,
    cancelGrace: BigInt(o.cancelGraceSeconds ?? BigInt(t.cancelGraceDays) * day),
  };
}

/** Plain-language description of the rules, shown before the homeowner signs. */
export function describeRules(t, r, fmtMoney, fmtDate, names = {}) {
  const who = (a, fallback) => names[a?.toLowerCase?.()] || fallback;
  const lines = [];
  t.stages.forEach((s, i) => {
    const approvers = r.aiInspector && !/^0x0+$/.test(r.aiInspector)
      ? `${who(r.supervisor, "the supervisor")} signs off and the AI inspector approves the photos`
      : `${who(r.supervisor, "the supervisor")} signs off`;
    lines.push(`When ${approvers} for “${s.title}”, pay ${who(r.contractor, "the contractor")} ${fmtMoney(r.amounts[i])}. Deadline: ${fmtDate(r.deadlines[i])}.`);
  });
  if (r.penaltyBpsPerPeriod > 0) {
    lines.push(`Late stages cost the contractor ${(r.penaltyBpsPerPeriod / 100).toFixed(2)} % per ${Number(r.penaltyPeriod) === DAY ? "day" : `${r.penaltyPeriod} s`}, at most ${(r.penaltyCapBps / 100).toFixed(0)} %. The penalty comes back to you.`);
  }
  if (r.cancelGrace > 0n) {
    lines.push(`If a stage is still not signed off ${humanDuration(r.cancelGrace)} after its deadline, the plan is cancelled and everything not yet paid comes back to you.`);
  }
  lines.push(`If you or the contractor open a dispute, every payment stops. When it is resolved, all open deadlines move back by the time lost.`);
  if (r.retention > 0n) {
    lines.push(`${fmtMoney(r.retention)} is held back until ${humanDuration(r.warrantyDuration)} after you both sign the handover, and longer while a defect you reported is open.`);
  }
  return lines;
}

export function humanDuration(sec) {
  const s = Number(sec);
  if (s >= 365 * DAY) return `${+(s / (365 * DAY)).toFixed(1)} years`;
  if (s >= DAY) return `${Math.round(s / DAY)} days`;
  if (s >= 3600) return `${Math.round(s / 3600)} hours`;
  if (s >= 60) return `${Math.round(s / 60)} minutes`;
  return `${s} seconds`;
}
