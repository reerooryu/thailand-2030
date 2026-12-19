import type { State, StepInput, Params } from './types.js';

/** Year-on-year percent change given levels at t and t-4. */
const yoy = (now: number, back: number) => (now / back - 1) * 100;

/**
 * Advance the model one quarter.
 *
 * PURE: no I/O, no randomness, no mutation of inputs. Given identical inputs it
 * returns an identical State. This is what makes the engine testable, replayable
 * and backtestable (DESIGN §13).
 *
 * Note the sign conventions: `gap` is in percentage points of potential; all
 * inflation terms are y/y percent; `reer` up = real appreciation.
 */
export function step(input: StepInput): State {
  const { state: s, prev, lag4, exog, policy, params: p } = input;

  // ---- exchange rate: an OUTCOME, never a lever (DESIGN §3.4).
  // In backtest mode it is fed from data via policy.reer.
  const reer = policy.reer;
  const dReer4 = yoy(reer, lag4.reer);

  // ---- real interest rate, using headline inflation
  const realRate = policy.policyRate - s.cpiYoy;

  // ---- monetary transmission, impaired by household debt.
  // The bank lending channel is the dominant one (>50% of transmission, BIS),
  // and at 87.5% of GDP Thai household debt bottlenecks it: banks tighten
  // standards against bad loans, so cuts do not become credit growth.
  const impairment = debtImpairment(s.hhDebt, p);
  const effectiveRateResponse = p.isRealRate * impairment;

  // ---- fiscal impulse, decomposed by instrument.
  // A single multiplier cannot represent Thai fiscal policy: capital spending
  // is roughly three times as potent as transfers, and tax changes are stronger
  // still in the other direction (LITERATURE.md §1).
  // Impulses are YEAR-ON-YEAR changes in each instrument's GDP share. The
  // underlying NESDC fiscal series are 'original', not seasonally adjusted, so
  // a quarter-on-quarter difference is mostly seasonality, not policy.
  //
  // The published multipliers are TOTAL responses: how much output moves, in
  // all, for a sustained change of 1% of GDP. The gap carries every quarter's
  // impulse forward at gapPersistence, so entering the whole multiplier each
  // quarter counted it about 1/(1 - persistence) ≈ 1.9 times over. Scaling the
  // quarterly impulse by (1 - persistence) makes the peak response to a
  // permanent change land on the multiplier itself (1 - persistence^4 of it,
  // since the year-on-year impulse lasts four quarters).
  //
  // Taxes carry a collection factor, as spending carries an execution rate:
  // the card states the legislated yield, and only part of a legislated rise
  // reaches household spending within the year (compliance, the informal
  // sector, and the part of indirect tax paid by visitors and absorbed in
  // margins). Without it a baht of tax moved output three times as far as a
  // baht of capital spending.
  const toTotal = 1 - p.gapPersistence;
  const fiscalImpulse = toTotal * (
    p.multCapital  * p.executionCapital * (policy.capitalSpend   - lag4.capitalSpend) +
    p.multGovCons  * p.executionOther    * (policy.govConsumption - lag4.govConsumption) +
    p.multTransfer * p.executionOther    * (policy.transfers      - lag4.transfers) +
    p.multTax      * p.collectionTax     * (policy.taxRate        - lag4.taxRate));

  const gap =
    p.gapPersistence * s.gap +
    effectiveRateResponse * prev.realRate +
    fiscalImpulse +
    p.isWorldDemand * exog.worldDemandGrowth +
    p.isGlobalActivity * exog.globalActivity +
    (p.ftaDemand ?? 0) * (policy.tradeAccess ?? 0) +
    (p.ftaExportPass ?? 0) * (p.ftaExports ?? 0) *
      ((policy.tradeAccess ?? 0) - (policy.tradeAccessLag4 ?? 0)) +
    exog.shock;

  // ---- SUPPLY SIDE. Y_pot = TFP · K^alpha · L^(1-alpha).
  //
  // This is where the game's long horizon lives. Investment made this quarter
  // becomes capital, capital becomes potential output, and potential output at
  // the END of the run is the Legacy score (DESIGN §3.2). Public infrastructure
  // is delayed further by a gestation pipeline, which is precisely why the
  // correct decision frequently loses inside twenty turns.

  // private investment converts to capital immediately; public capex queues
  const privInvest = (s.invRate / 100) * s.rgdp;
  // Only spending ABOVE the baseline programme is staged, so the passive path
  // (and the baseline calibration in browser.ts) is unchanged.
  const aboveBase = Math.max(0, policy.capitalSpend - p.infraBaselineShare) / 100 * s.rgdp;
  const staged = aboveBase * (p.infraStagedShare ?? 0);
  const newPublic  = (policy.capitalSpend / 100) * s.rgdp - staged;

  const pipeline = [...s.infraPipeline, newPublic];
  let delivered = 0;
  if (pipeline.length > p.infraGestation) delivered = pipeline.shift()!;

  const stagedPipe = [...(s.infraStaged ?? []), staged];
  let stagedDelivered = 0;
  if (stagedPipe.length > (p.infraStagedLag ?? 8)) stagedDelivered = stagedPipe.shift()!;

  const capital = (1 - p.depreciation) * s.capital + privInvest + delivered + stagedDelivered;

  // labour from demographics — exogenous and declining, and no five-year policy
  // can reverse it (DESIGN §5.5)
  // Held 1941 provinces add to effective labour input, slowly (war.ts).
  const terrStep = (policy.territoryGain ?? 0) > 0
    ? Math.min((p.territoryLabour ?? 0) * (policy.territoryGain ?? 0), Math.max(0, (p.territoryLabourCap ?? 0) - (s.territoryCum ?? 0))) : 0;
  const labour = s.labour * (1 + p.labourGrowth / 100) * (1 + terrStep / 100);

  // TFP grows at trend, with a bonus from the infrastructure capital that has
  // actually landed rather than from what was merely budgeted
  // only infrastructure ABOVE the baseline programme earns a TFP bonus —
  // otherwise every strategy inherits the same free productivity boost
  const infraShare = Math.max(0,
    delivered / Math.max(s.rgdp, 1) * 100 - p.infraBaselineShare)
    + stagedDelivered / Math.max(s.rgdp, 1) * 100;
  // A one-off level gain: the FTA's TFP boost stops once the cap is reached.
  const ftaTfpStep = Math.min((p.ftaTfp ?? 0) * (policy.tradeAccess ?? 0),
    Math.max(0, (p.ftaTfpCap ?? 1) - (s.ftaTfpCum ?? 0)));
  const tfp = s.tfp * (1 +
    (p.tfpTrendGrowth + p.infraTfpBonus * infraShare + p.reformToTfp * s.reformStock
     + p.humanCapitalToTfp * (policy.humanCapital ?? 0)
     + ftaTfpStep) / 100);

  // Reservists called up for the war are away from their jobs.
  const labourAtWork = labour * (1 - (policy.mobilisationDrag ?? 0) / 100);
  const potential = tfp * Math.pow(capital, p.alpha) * Math.pow(labourAtWork, 1 - p.alpha);
  const potentialGrowthYoy = (potential / lag4.potential - 1) * 100;
  const rgdp = potential * (1 + gap / 100);

  // ---- Phillips. Core is the anchored process; headline adds energy.
  // Above the hot-gap threshold both curves bend upward (linear + quadratic in
  // the excess gap), and a slow drift in expectations shifts their level.
  const hot = Math.max(0, s.gap - (p.hotGapThreshold ?? 2));
  const drift = s.inflDrift ?? 0;
  const coreYoy =
    p.coreConst +
    p.corePersistence * s.cpiCoreYoy +
    p.coreGap * s.gap +
    (p.hotGapCore ?? 0) * hot + (p.hotGapCore2 ?? 0) * hot * hot +
    (1 - p.corePersistence) * drift +
    p.coreFx * dReer4 +
    p.coreEnergy * exog.energyInflation;

  const cpiYoy =
    p.headlineConst +
    p.headlinePersistence * s.cpiYoy +
    p.headlineGap * s.gap +
    (p.hotGapHeadline ?? 0) * hot + (p.hotGapHeadline2 ?? 0) * hot * hot +
    (1 - p.headlinePersistence) * drift +
    p.headlineFx * dReer4 +
    p.headlineEnergy * exog.energyInflation;
  const inflDrift = (p.expDecay ?? 1) * drift + (p.expDrift ?? 0) * Math.max(0, s.cpiYoy - (p.expThreshold ?? 3));

  const cpi = lag4.cpi * (1 + cpiYoy / 100);
  const cpiCore = lag4.cpiCore * (1 + coreYoy / 100);

  // ---- trade. World demand dominates; the REER term is small and provisional.
  // EU FTA: the export LEVEL rises by ftaExports as access phases in. Export
  // growth is year on year, so the impulse is the change in access over a year.
  const ftaExpImpulse = (p.ftaExports ?? 0) *
    ((policy.tradeAccess ?? 0) - (policy.tradeAccessLag4 ?? 0));
  const expGrowth = ftaExpImpulse +
    p.expConst +
    p.expWorldDemand * exog.worldDemandGrowth +
    p.expGlobalActivity * exog.globalActivity +
    p.expReer * dReer4;
  const exportsR = lag4.exportsR * (1 + expGrowth / 100);

  const impGrowth =
    p.impConst +
    p.impWorldDemand * exog.worldDemandGrowth +
    p.impDomestic * s.gap;
  const importsR = lag4.importsR * (1 + impGrowth / 100);

  // ---- investment. The variable the whole game turns on (CALIBRATION §9.1).
  // Modelled as a RATE with partial adjustment toward a target set by the cycle,
  // the real rate and the exchange rate. Long-run attractor ~17.9% of GDP; the
  // 1996 level was 31.2%, and closing any of that gap is the game's real problem.
  // Government consumption crowds out private investment over the medium term
  // (BOT / Thammasat BVAR) — so a government that buys growth through the
  // consumption line is spending the game's central variable to do it.
  // reform stock: effort accumulates slowly and decays if abandoned
  const reformStock =
    (1 - p.reformDecay) * s.reformStock + p.reformAdoption * policy.reformIndex;

  // sovereign risk premium on last quarter's debt stock
  const riskPremium = riskPremiumOf(s.debtGdp, p) + (policy.ratingPremium ?? 0);

  const invRate =
    p.invRateConst +
    p.riskToInvestment * -riskPremium +
    p.reformToInvestment * reformStock +
    p.invRatePersistence * s.invRate +
    p.invRateGap * s.gap +
    p.invRateRealRate * prev.realRate * impairment +
    p.invRateReer * dReer4 +
    p.invRateCrowding * (policy.govConsumption - lag4.govConsumption) +
    p.fdiToInvestment * (policy.fdiSignal ?? 0) +
    p.savingsToInvestment * (policy.savingsRate ?? 0) +
    (exog.investmentShock ?? 0);
  const invPrivR = s.invPrivR * (invRate / (s.invRate || invRate));
  const invPubR = s.invPubR * (1 + (policy.publicInvestmentGrowth ?? 0) / 100);

  // ---- consumption, with the household-debt deleveraging damper
  const dHhDebt4 = s.hhDebt - lag4.hhDebt;
  const consGrowth = p.consConst + p.consGap * s.gap + p.consHhDebt * dHhDebt4;
  const consR = lag4.consR * (1 + consGrowth / 100);

  // ---- debt. The binding constraint: Thailand starts at 66.4% (March 2026)
  // against a 70% ceiling, and the do-nothing baseline drifts towards it
  // (CALIBRATION.md §1.4). Every spending decision is drawn against ~5pp.
  // Formalisation is revenue you did not have to legislate a rate for: the
  // collection side of a tax package, and the reason a negative income tax that
  // brings households into the system is not purely a cost.
  const revenue = policy.taxRate + p.formalisationToRevenue * (policy.formalisation ?? 0);
  const primaryBalance =
    revenue - policy.capitalSpend - policy.govConsumption - policy.transfers;
  // Nominal growth for the debt ratios uses core inflation as the GDP-deflator
  // proxy. Headline CPI includes imported fuel: an oil shock raises it without
  // raising Thai nominal GDP (the deflator barely moved in 2026 while headline
  // jumped three points), so dividing by headline let a Hormuz-type shock
  // shrink the debt ratio. It did the opposite: 66.4% in March, 68.6% by
  // September.
  const nominalGrowthQ = (potentialGrowthYoy + coreYoy) / 4;

  // ---- household credit, as a share of GDP.
  // Previously carried forward unchanged, which made the largest single
  // constraint on Thai consumption a decorative constant: the impairment term
  // was frozen, and `dHhDebt4` was structurally zero, so the consumption damper
  // never fired. The ratio is a stock over a denominator — it falls whenever
  // nominal GDP outruns credit growth. That is the only way Thailand has ever
  // reduced it, and it is slow enough that a single term barely moves it.
  const hhCreditGrowth =
    p.hhCreditTrend
    + p.hhCreditRealRate * realRate
    + p.transfersToHhCredit * policy.transfers
    + p.formalisationToHhCredit * (policy.formalisation ?? 0);
  const hhDebt = Math.max(40, Math.min(120,
    s.hhDebt * (1 + (hhCreditGrowth / 4 - nominalGrowthQ) / 100)));
  const debtGdp =
    s.debtGdp * (1 + ((p.effectiveInterestRate + riskPremium) / 4 - nominalGrowthQ) / 100)
    - primaryBalance / 4;

  return {
    period: nextPeriod(s.period),
    primaryBalance, riskPremium, 
    gap, rgdp, potential,
    capital, labour, tfp, potentialGrowthYoy, infraPipeline: pipeline, infraStaged: stagedPipe, ftaTfpCum: (s.ftaTfpCum ?? 0) + ftaTfpStep, territoryCum: (s.territoryCum ?? 0) + terrStep, reformStock,
    exportsR, importsR, invPrivR, invPubR, consR, invRate,
    cpi, cpiCore, cpiYoy, cpiCoreYoy: coreYoy, inflDrift,
    policyRate: policy.policyRate,
    realRate,
    reer,
    hhDebt,
    debtGdp,
    capitalSpend: policy.capitalSpend,
    govConsumption: policy.govConsumption,
    transfers: policy.transfers,
    taxRate: policy.taxRate,
  };
}

/**
 * How much of nominal monetary transmission survives, given household debt.
 * Returns 1.0 when debt is at or below the threshold, falling linearly to a
 * floor. At Thailand's current 87.5% of GDP this returns ~0.65.
 */
/**
 * Raw accumulated reform effort -> effective reform index.
 *
 * This used to be `Math.min(100, effort)`, and the clamp bound from the SECOND
 * QUARTER of a normal term: even a light reform strategy accumulates ~290 and a
 * committed one ~340, so every reform card after the first two or three added
 * exactly nothing. Three completely different playthroughs finished on the same
 * reform stock of 64.4, because they were all sitting on the same ceiling.
 *
 * A saturating curve keeps the top of the range where it was — 336 of raw
 * effort still maps to 100, so a maximal reformer scores what they always did —
 * while restoring the gradient underneath it. Half-hearted reform now earns
 * roughly half the index rather than all of it, and pushing past the old cap
 * still pays, at a declining rate, toward an asymptote of 120.
 */
export function reformEffort(raw: number): number {
  return 120 * (1 - Math.exp(-Math.max(0, raw) / 187.5));
}

export function debtImpairment(hhDebt: number, p: Params): number {
  const excess = Math.max(0, hhDebt - p.debtImpairThreshold);
  return Math.max(p.debtImpairFloor, 1 - p.debtImpairSlope * excess);
}

/**
 * Sovereign risk premium, in percentage points over the base borrowing rate.
 * Zero up to `riskFreeDebt`, then convex. At 75% of GDP this is roughly half a
 * point; at 85% roughly a point and a half — which compounds into the debt
 * stock AND raises the real rate private investment faces.
 */
export function riskPremiumOf(debtGdp: number, p: Params): number {
  const excess = Math.max(0, debtGdp - p.riskFreeDebt);
  return p.riskSlope * Math.pow(excess, p.riskExponent);
}

export function nextPeriod(period: string): string {
  const y = parseInt(period.slice(0, 4), 10);
  const q = parseInt(period.slice(5), 10);
  return q === 4 ? `${y + 1}Q1` : `${y}Q${q + 1}`;
}
