/**
 * Browser entry point. Re-implements the four fs-backed loaders against the
 * generated inline data, then re-exports the same Game class the headless
 * harnesses use — one engine, two hosts.
 */
import { DATA } from './gen/data.js';
import { step, nextPeriod, reformEffort } from './engine.js';
import { runElection } from './election.js';
import { evaluate as evaluateAchievements, ACHIEVEMENTS as ACHIEVEMENT_LIST } from './achievements.js';
import { classify } from './ideology.js';
import {
  initialConstitution, tally, tallyClause, keepIndex, reformScore, backbenchPressure,
  referendumYes, listSeats, sgCount, blockVote, type ConstitutionCfg, type ConstitutionState, type Whip,
} from './constitution.js';
import { closedChapters, CAPACITY_PER_CHAPTER, FDI_PER_CHAPTER } from './oecd.js';
import { initialFta, stepFta, tradeAccess, type FtaState } from './eufta.js';
import { initialAlign, addAlign, alignLabel, type AlignState } from './alignment.js';
import { initialWar, startWar, stepWar, warLevels, warApproval, chinaArming, avgDissent, applyOrders, stanceOrders, warDecision, mobilisationDrag, brigadePool, brigadesUsed, PROVINCES as WAR_PROVINCES, type WarState, type WarStance, type ReconStance, type Orders } from './war.js';
import { initialAgencies, targetNotch, review, ratingPremium, START_NOTCH, type Agency } from './ratings.js';
import { BASE } from './params.js';
import { IMF_PATH, IMF_2025, IMF_BASELINE_2030, PRICE_ALIGN } from './weo.js';
import { formCoalition, band, type CoalitionCfg, type PoliticalState } from './politics.js';
import {
  availableCards, applyFlags, lapsedProposals, attempt, effectiveEffects, isUnlocked,
  type PolicyCatalogue, type PolicyCard, type PolicyEffects, type PolicyOption, scaleEffects,
} from './policies.js';
import {
  scheduleFrom, due, resolve, isEventOptionUnlocked, makeRng,
  type GameEvent, type Scheduled,
} from './events.js';
import type { Params, State, Exog, Policy } from './types.js';

const cfg = DATA.coalitions as unknown as CoalitionCfg;
const cat = DATA.policies as unknown as PolicyCatalogue;
const events = DATA.events.events as unknown as GameEvent[];
const conCfg = DATA.constitution as unknown as ConstitutionCfg;
const pl = DATA.playability as unknown as
  { gains: Record<string, number>; gestation: { infraQuarters: number } };

function gains(p: Params): Params {
  const g = pl.gains;
  return { ...p,
    multCapital: p.multCapital * g.fiscal, multGovCons: p.multGovCons * g.fiscal,
    multTransfer: p.multTransfer * g.fiscal, multTax: p.multTax * g.fiscal,
    isRealRate: p.isRealRate * g.monetary, invRateRealRate: p.invRateRealRate * g.monetary,
    reformToInvestment: p.reformToInvestment * g.reformToInvestment,
    reformToTfp: p.reformToTfp * g.reformToTfp,
    infraTfpBonus: p.infraTfpBonus * g.infraTfp,
    invRateCrowding: p.invRateCrowding * g.crowdingOut,
    infraGestation: pl.gestation.infraQuarters };
}

const BASELINE = { capitalSpend: 6.1, govConsumption: 16.7, transfers: 0, taxRate: 21.1 };
const n = (v: number | null | undefined, d = 0) => (v == null || Number.isNaN(v) ? d : v);

export interface Deferred { cardId: string; returnsAtQuarter: number; }
export interface LogEntry { quarter: number; kind: string; text: string; }

/** The IMF's 2030 projection is a forecast for a Thailand whose government does
 *  the ordinary things — which is exactly this model's passive path. Ours landed
 *  337 dollars below it, because the estimated trend growth here is slightly
 *  under the Fund's assumption. That made the comparison unwinnable by
 *  construction: a do-nothing term started 337 in the hole and no amount of good
 *  policy recovered it. This factor aligns the passive path with 9,092 so the
 *  baseline means what the end screen says it means. It scales every outcome
 *  equally and changes no ranking.
 *
 *  It is fitted to the August 2026 WEO (9,092). A newer vintage is aligned
 *  only for its price revision (PRICE_ALIGN in weo.ts): the IMF expecting more
 *  inflation at a fixed baht raises its dollar number, and no government earns
 *  that. Its real revision is NOT aligned. The October 2026 vintage builds in
 *  the 400-billion-baht energy decree, so a term that issues the decree lands
 *  near the IMF's 9,399 and a term that does nothing at all falls short.
 *  scripts/passive_check.ts reports both. Refitted (1.0385 → 1.0472) in
 *  November 2026, after the fiscal block and the BOT rule were corrected and
 *  the Hormuz and tariff events began to move the economy, to keep the passive
 *  term where it was; and again (1.0472 → 1.0484) when the baht began to move, and (→ 1.0190) when potential growth was recalibrated to the BOT's 2.7%, and (→ 1.0182) when the term began from 2026 Q1, and (→ 1.0271) when the December 2026
 *  recalibration took the cycle out of the starting productivity level. */
/** Where the term starts: the last full quarter before the first one played,
 *  2026 Q1. Public debt is the PDMO's end-March 2026 figure (66.38% of GDP),
 *  household debt the BOT's Q1 2026 figure (85.9%), the SET its 31 March close.
 *  Later quarters stay in the panel for the backtest but are not the start. */
const START_PERIOD = '2026Q1';
const START_DEBT = 66.4;
const START_HH_DEBT = 85.9;
export const SET_START = 1448.14;
/** Baht per dollar, Q1 2026 average (BOT). */
const BAHT_START = 31.62;

const BASELINE_ALIGN = 1.0271;

/** The baht. An outcome, never a lever (DESIGN §3.4): each quarter the real
 *  exchange rate moves a quarter of the way toward a target set by what
 *  markets can see, measured as a percent deviation from where it started
 *  (the start is the IMF's path, which already has the baht easing to 34.6).
 *  - growth: Balassa-Samuelson and growth expectations, per point of
 *    potential growth above the 2.65% the passive term delivers;
 *  - fdi: inflows following reform, per unit of the FDI signal;
 *  - carry: per point of real rate (core) above where it started;
 *  - risk: per point of sovereign risk premium, ratings included;
 *  - war: while the guns fire, and while a ceasefire line is frozen.
 *  The BOT leans against appreciation, buying dollars into reserves: only
 *  `passUp` of upward pressure reaches the rate, and `passUpLean` once the
 *  government has publicly pressed it to weaken the baht for tourism, which
 *  also shifts the target down by `lean`. Downward pressure passes in full,
 *  and the baht can strengthen at most `maxUp` percent in a term.
 *  A stronger baht costs tourism and tradables margins: `tourism` points of
 *  output gap per percent of appreciation, each quarter. */
const FX = { speed: 0.25, growth: 1.5, fdi: 0.75, carry: 0.5, risk: 3.0, war: 2.0, frozen: 1.0,
  passUp: 0.5, passUpLean: 0.3, lean: 1.5, tourism: 0.05, maxUp: 4, maxDown: -20 } as const;
const SEN_NEED = 67;

/** Stance keys that are money, in % of GDP a year. */
const FISCAL_KEYS = ['capitalSpend', 'govConsumption', 'transfers', 'taxRate'];

export class BrowserGame {
  cfg = cfg; cat = cat; events = events;
  ps: PoliticalState;
  opinion: Record<string, number>;
  flags: Set<string>;
  quarter = 0;
  params: Params;
  stance: Record<string, number> = {
    capitalSpend: 0, govConsumption: 0, transfers: 0, taxRate: 0, reformIndex: 0,
    executionBonus: 0, fdiSignal: 0, humanCapital: 0, formalisation: 0,
    savingsRate: 0, setSupport: 0, approvalBoost: 0, institutionalSupport: 0,
  };
  approval = 48;
  /** Mutable — the ceiling event genuinely raises it. */
  debtCeiling = 70;
  /** The SET's close on 31 March 2026, the eve of the term. */
  set = SET_START;
  /** Mean-reverting deviation of the SET from its nominal-GDP fundamental. */
  sentiment = 0;
  scheduled: Scheduled[] = [];
  deferred: Deferred[] = [];
  firedEvents = new Set<string>();
  playedCards = new Set<string>();
  /** Quarter each flag was first set by a card or news option (for revealAfter). */
  flagSince: Record<string, number> = {};
  /** Enacted cards split by whether the unhedged option was taken. Recorded at
   *  passage, not at selection: a maximal bill defeated on the floor is a
   *  government that tried, and the end screen does not count trying. */
  maximalPlays = new Set<string>();
  hedgedPlays = new Set<string>();
  /** Partner bills enacted at full scope, and the ones that reached the desk at
   *  all — the denominator has to be built as the term runs, because which
   *  partners bring bills depends on the coalition and on flags set along the
   *  way. */
  proposalsFull = new Set<string>();
  proposalsSeen = new Set<string>();
  /** Actions taken this quarter. A government cannot pass its whole programme
   *  in one sitting — cabinet time, drafting capacity and floor time are all
   *  finite. Three per quarter. */
  actionsThisTurn = 0;
  readonly actionCap = 3;
  pending: GameEvent[] = [];
  log: LogEntry[] = [];
  history: State[] = [];
  setHistory: number[] = [];
  /** The four quarters before the start, for year-on-year figures on the opening turns. */
  before: State[] = [];
  private rng: () => number;

  /** The February 2026 result, frozen. `ps.seats` is the LIVE House and moves
   *  when members defect, so the original has to be kept or every comparison on
   *  the end screen silently rebases itself. */
  seats2026: Record<string, number>;

  /** S&P, Fitch, Moody's. Reviewed every quarter; see ratings.ts. */
  agencies: Agency[] = initialAgencies();

  /** Set when the PM dissolves the House mid-term. The quarter still runs; the
   *  count happens at its end and the run ends there, like a collapse does. */
  snap = false;
  /** OECD chapters already reported closed. */
  oecdClosed = new Set<string>();
  /** The EU FTA track. See eufta.ts. */
  fta: FtaState = initialFta();
  /** US and China alignment tallies. See alignment.ts. */
  align: AlignState = initialAlign();
  alignLabel() { return alignLabel(this.align); }
  /** Status of the 1941 provinces, by id. Empty until the Cambodia track sets
   *  one: 'disputed' draws an outline, 'occupied' red hatching, 'annexed' a
   *  province of Thailand. Any card or news option can set it with a
   *  `territory` field, e.g. { "phra_tabong": "occupied" }. */
  territory: Record<string, 'disputed' | 'occupied' | 'annexed'> = {};
  /** The Cambodian war and occupation. See war.ts. */
  war: WarState = initialWar();
  private warApplied: Record<string, number> = {};
  warView() {
    const w = this.war;
    return { ...w, avgDissent: avgDissent(w), chinaArming: chinaArming(this.align.us, this.align.cn, w),
      annexed: this.flags.has('territory_annexed'), pool: brigadePool(w), used: brigadesUsed(w) };
  }
  /** War orders from the panel. Free, and allowed any time during the turn. */
  warOrders(o: Orders) { if (this.war.stage !== 'none') { this.war = applyOrders(this.war, o); this.syncWar(); } }
  /** Shortcuts: one posture for every front, one reconstruction stance everywhere. */
  setWarStance(s: WarStance) { this.warOrders(stanceOrders(s)); }
  setRecon(r: ReconStance) { this.warOrders({ fronts: Object.fromEntries(WAR_PROVINCES.map(p => [p, { recon: r }])) as any }); }
  /** Keep the stance vector, flags and map in line with the war state. */
  private syncWar() {
    const w = this.war;
    if (w.stage === 'none') return;
    const lv = warLevels(w);
    // Integration boom: once annexed, Thai firms and land buyers move in and the
    // Poipet crossing becomes domestic trade. Larger with hastened integration.
    if (this.flags.has('territory_annexed'))
      lv.fdiSignal = (lv.fdiSignal ?? 0) + 0.05 + (this.flags.has('integration_hastened') ? 0.04 : 0);
    const delta: Record<string, number> = {};
    for (const k of new Set([...Object.keys(lv), ...Object.keys(this.warApplied)]))
      delta[k] = (lv[k] ?? 0) - (this.warApplied[k] ?? 0);
    for (const [k, v] of Object.entries(delta)) this.stance[k] = (this.stance[k] ?? 0) + v;
    this.warApplied = lv;
    const t: Record<string, 'disputed' | 'occupied' | 'annexed'> = {};
    for (const p of WAR_PROVINCES)
      t[p] = this.flags.has('territory_annexed') ? 'annexed' : w.fronts[p].occ > 0 ? 'occupied' : 'disputed';
    this.territory = t;
    if (w.stage === 'won') this.flags.add('war_won');
    if (w.stage === 'won' && WAR_PROVINCES.every(p => w.fronts[p].dissent < 10)) this.flags.add('occupation_dissent_low');
    else this.flags.delete('occupation_dissent_low');
    if (!w.onlyAid) this.flags.add('war_not_aid_only');
    if (w.maxDissent >= 40) this.flags.add('war_dissent_40');
    // Triggers for the six war decisions (flag events in events.json).
    const F = w.fronts;
    if (w.stage === 'war') {
      if (F.phra_tabong.occ >= 60 && w.battambang === 'open') this.flags.add('war_battambang');
      if (F.nakhon_champassak.occ >= 40 && w.preahVihear === 'open') this.flags.add('war_preah_vihear');
      if (F.phibunsongkhram.entered) this.flags.add('war_poipet');
      if (w.displaced >= 150000) this.flags.add('war_refugees');
      if (WAR_PROVINCES.reduce((a, p) => a + F[p].occ, 0) / 3 >= 50) this.flags.add('war_talks');
    }
  }
  private applyTerritory(t: Record<string, string> | undefined) {
    if (t) this.territory = { ...this.territory, ...(t as any) };
  }
  /** Provinces with an elected governor from the ratified constitution's pilot, if any. */
  pilotGovernors(): string[] {
    if (this.con.stage !== 'ratified' || !this.con.adopted) return [];
    const part = conCfg.parts.find(p => p.id === 'decentral');
    const pos = part && part.positions[this.con.adopted[part.id]];
    const meta = (DATA.provinces as any)._meta;
    if (pos?.id === 'overhaul')
      return ((DATA.provinces as any).provinces as { id: string; water?: boolean }[]).filter(p => !p.water).map(p => p.id);
    return pos?.id === 'adjust' ? meta.pilotAdjust : pos?.id === 'tilt' ? meta.pilotTilt : [];
  }
  passiveSeen = 0;
  passiveTaken = 0;

  /** The new constitution. See constitution.ts. */
  con: ConstitutionState = initialConstitution(conCfg);
  conCfg = conCfg;

  constructor(coalitionId: string, seed = 20260201) {
    this.ps = formCoalition(cfg, coalitionId);
    this.seats2026 = { ...this.ps.seats };
    this.opinion = { ...this.ps.opinion };
    this.flags = new Set((cat._meta as any).initial_flags ?? []);
    this.rng = makeRng(seed);
    this.params = gains(BASE);
    this.seed();
  }

  private seed() {
    const P = DATA.panel, S = DATA.supply;
    const g = (c: string, i: number, d = 0) => n((P.series as any)[c]?.[i], d);
    // NESDC's expenditure components are not seasonally adjusted. GDP is
    // seeded SA, and the consumption and trade series grow year on year from
    // the same quarter a year earlier, so their seasons are consistent. But
    // the investment rate and the investment volumes move quarter on quarter
    // from the last seeded quarter, and Q1 is a seasonal high: seeding them raw
    // started every term about half a point of investment too high. Divide
    // them by average quarterly factors over the two full years in the panel.
    const seasonal = (num: string, den?: string) => {
      const f = [0, 0, 0, 0], c = [0, 0, 0, 0];
      const periods = P.periods as readonly string[];
      for (let y = 2024; y <= 2025; y++) {
        const idx = [1, 2, 3, 4].map(q => periods.indexOf(`${y}Q${q}`));
        if (idx.some(i => i < 0)) continue;
        const v = idx.map(i => den ? g(num, i) / g(den, i) : g(num, i));
        const m = v.reduce((a, b) => a + b, 0) / 4;
        v.forEach((x, k) => { f[k] += x / m; c[k]++; });
      }
      return f.map((x, k) => (c[k] ? x / c[k] : 1));
    };
    const sInv = seasonal('gfcf_priv_n', 'ngdp'), sPriv = seasonal('gfcf_priv_r'), sPub = seasonal('gfcf_pub_r');
    const qOf = (i: number) => +String(P.periods[i]).slice(-1) - 1;
    const mk = (i: number): State => ({
      period: P.periods[i], gap: g('gap', i), rgdp: g('rgdp_sa', i),
      potential: g('rgdp_sa', i) / (1 + g('gap', i) / 100),
      // supply.json's TFP is the Solow residual at ACTUAL output, so it carries
      // the cycle. Seeding it raw put the +1% gap of early 2026 into potential:
      // potential jumped a point at the first simulated quarter, the gap fell
      // from +1.0 to -0.4 with output unchanged, and the term then grew above
      // potential for two years closing a gap that was never there. Dividing
      // out the gap makes TFP·K^α·L^(1-α) equal the potential seeded here.
      capital: S.K[i], labour: S.L[i], tfp: S.TFP[i] / (1 + g('gap', i) / 100),
      potentialGrowthYoy: 2.7, infraPipeline: [], reformStock: 0,
      exportsR: g('exp_r', i), importsR: g('imp_r', i),
      invPrivR: g('gfcf_priv_r', i) / sPriv[qOf(i)], invPubR: g('gfcf_pub_r', i) / sPub[qOf(i)], consR: g('cons_r', i),
      invRate: g('gfcf_priv_n', i) / g('ngdp', i) * 100 / sInv[qOf(i)],
      cpi: g('cpi', i), cpiCore: g('cpi_core', i),
      cpiYoy: g('cpi_yoy', i), cpiCoreYoy: g('cpi_core_yoy', i),
      policyRate: g('policy_rate', i, 1), realRate: g('real_rate_cpi', i),
      reer: g('reer', i, 100), hhDebt: g('hh_debt', i, START_HH_DEBT),
      debtGdp: START_DEBT, primaryBalance: 0, riskPremium: 0,
      capitalSpend: BASELINE.capitalSpend, govConsumption: BASELINE.govConsumption,
      transfers: 0, taxRate: BASELINE.taxRate,
    });
    // The first quarter played is 2026 Q2, so the term starts from 2026 Q1.
    // (It used to start from the panel's last quarter, 2026 Q2 itself, which
    // put the April Hormuz inflation print in the opening state and then
    // simulated it again.)
    const at = P.periods.indexOf(START_PERIOD);
    const last = at >= 0 ? at : P.periods.length - 1;
    for (let k = 3; k >= 0; k--) this.history.push(mk(last - k));
    // Four earlier quarters, only so the opening turns can show true
    // year-on-year growth rather than an annualised shorter window.
    for (let k = 7; k >= 4; k--) this.before.push(mk(last - k));
    // SET quarter closes, June 2025 to March 2026.
    this.setHistory = [1089.56, 1274.17, 1259.67, SET_START];
  }

  get state(): State { return this.history[this.history.length - 1]; }
  get label(): string {
    const y = 2026 + Math.floor((this.quarter + 1) / 4);
    return `${y} Q${((this.quarter + 1) % 4) + 1}`;
  }
  labelAt(q: number): string {
    return `${2026 + Math.floor((q + 1) / 4)} Q${((q + 1) % 4) + 1}`;
  }
  get turnsLeft(): number { return 16 - this.quarter; }
  bandOf(p: string) { return band(cfg.bands, this.opinion[p]); }


  /** The House votes on CURRENT relations, not the ones you formed the coalition
   *  with. Without this sync every opinion point earned through events was
   *  invisible to every division — which made courting the opposition pointless
   *  and VAT unwinnable by construction. */

  /** Enacting a policy moves relations. A party that likes what you just did
   *  warms to you; one that does not, cools. Without this the only way to shift
   *  the House was through events, and governing in a way the opposition
   *  respects counted for nothing. Deliberately small — roughly four points at
   *  full ideological alignment — so it is a five-year accumulation, not a
   *  transaction. */
  private shiftOpinionFromPolicy(fit: Record<string, number>, scale = 4) {
    for (const [party, f] of Object.entries(fit)) {
      if (this.opinion[party] == null || party === 'Bhumjaithai') continue;
      const d = Math.round(f * scale);
      if (d) this.opinion[party] =
        Math.max(0, Math.min(100, this.opinion[party] + d));
    }
  }

  private whipState() {
    this.ps.opinion = this.opinion;
    return this.ps;
  }

  /** Cumulative record of every partner bill that has reached the desk. Run at
   *  both ends of the turn because a card can be unlocked by a flag set inside
   *  the turn that opened it — and once a partner has asked, letting the bill
   *  lapse still counts against you at the end. */
  /** Flags that mirror CONTINUOUS state, refreshed every quarter.
   *  Option gating in the card schema is flag-based only, so a condition like
   *  "approval above 50%" has no way to be expressed — and some choices are
   *  genuinely unavailable to a weak government rather than merely expensive.
   *  Stamping the condition as a flag lets the existing `requiresFlags` machinery
   *  grey the option out on its own, and the flag clears again the moment the
   *  polling does. Nothing persistent should ever be keyed off these. */
  private syncStateFlags() {
    if (this.approval > 50) this.flags.add('approval_over_50');
    else this.flags.delete('approval_over_50');
    if (this.approval >= 55) this.flags.add('approval_over_55');
    else this.flags.delete('approval_over_55');
    if ((this.opinion["People's"] ?? 0) > 60) this.flags.add('peoples_opinion_over_60');
    else this.flags.delete('peoples_opinion_over_60');
  }

  private censusProposals() {
    for (const c of availableCards(cat, this.flags, this.quarter, this.ps.coalition))
      if (c.proposal) this.proposalsSeen.add(c.id);
  }

  deck(): PolicyCard[] {
    return availableCards(cat, this.flags, this.quarter, this.ps.coalition, this.flagSince).filter(c =>
      !this.playedCards.has(c.id) &&
      !this.deferred.some(d => d.cardId === c.id && d.returnsAtQuarter > this.quarter));
  }

  previewVote(card: PolicyCard, opt: PolicyOption) {
    if (!opt.requiresLegislation) return null;
    return attempt(this.whipState(), card, opt.id).result;
  }

  /** Shocks from events: the flood, the energy spikes, the tariffs. Each runs
   *  from the quarter its event fires until `until`, and the answer to the
   *  event can scale it (EventOption.shockScale). */
  /** Live shocks. With `decay`, each quarter after the first is that much
   *  smaller (a cycle that fades rather than stopping dead). */
  shocks: { id: string; until: number; gap: number; investment: number; energy: number; start?: number; decay?: number }[] = [];
  /** The baht's real deviation from its starting level, percent (+ = stronger). */
  fx = 0;
  /** One-off money (EventOption.effectsQuarters). Emergency spending sits
   *  outside the budget, so it is paid at full size from the first quarter
   *  instead of ramping in with the programme stance, and outside the
   *  coalition's stimulus and megaproject caps. It stops when it expires. */
  temp: Record<string, number> = { capitalSpend: 0, govConsumption: 0, transfers: 0, taxRate: 0 };
  /** One-off effects waiting to be reversed. */
  expiring: { at: number; effects: PolicyEffects }[] = [];
  /** One-off money approved but not yet paid (EventOption.startsInQuarters). */
  delayedTemp: { at: number; effects: Record<string, number> }[] = [];
  /** Card effects still to land: capital ramps and later steps. */
  pendingCard: { at: number; cardId: string; effects: PolicyEffects; sets?: string[] }[] = [];
  /** Fiscal stance each card has put in, so a cancellation can remove it. */
  cardFiscal: Record<string, Record<string, number>> = {};

  openTurn(): GameEvent[] {
    const st = { debtGdp: this.state.debtGdp, gap: this.state.gap,
                 cpiYoy: this.state.cpiYoy, approval: this.approval,
                 debtHeadroom: this.debtCeiling - this.state.debtGdp,
                 debtOverCeiling: this.state.debtGdp - this.debtCeiling };
    const { fired, remaining } = due(events, this.scheduled, this.quarter, st,
                                     this.flags, this.rng, this.firedEvents);
    this.scheduled = remaining;
    for (const e of fired) {
      this.firedEvents.add(e.id);
      if (e.blocking) this.pending.push(e);
      if (e.shock) {
        // Data centres on an LNG grid: more load on imported gas makes every
        // later energy spike bite harder, unless the power is contracted from
        // renewables.
        const lng = e.shock.energy && this.flags.has('datacentre_grid_guaranteed')
          && !this.flags.has('pdp_renewables') && !this.flags.has('dc_green_power') ? 1.15 : 1;
        this.shocks.push({ id: e.id, until: this.quarter + (e.shock.quarters ?? 1),
          gap: e.shock.gap ?? 0, investment: e.shock.investment ?? 0, energy: (e.shock.energy ?? 0) * lng,
          start: this.quarter, decay: e.shock.decay });
      }
    }
    for (const d of this.deferred.filter(d => d.returnsAtQuarter === this.quarter)) {
      const c = cat.policies.find(x => x.id === d.cardId);
      if (c) this.log.push({ quarter: this.quarter, kind: 'note', text: `${c.name} returns to the desk` });
    }
    this.deferred = this.deferred.filter(d => d.returnsAtQuarter > this.quarter);

    this.censusProposals();
    this.syncStateFlags();
    if (this.con.stage === 'drafting' && this.quarter >= (this.con.draftingUntil ?? 0)) {
      this.con = { ...this.con, stage: 'final' };
      this.log.push({ quarter: this.quarter, kind: 'note',
        text: 'The drafting assembly delivers the new constitution. It needs a final referendum.' });
    }

    // A partner's bill left to die on the desk. They notice, and they say so.
    for (const c of lapsedProposals(cat, this.quarter, this.flags, this.ps.coalition, this.playedCards)) {
      for (const [party, delta] of Object.entries(c.proposal!.onIgnore)) {
        if (this.opinion[party] == null) continue;
        this.opinion[party] = Math.max(0, Math.min(100, Math.round(this.opinion[party] + delta)));
      }
      this.log.push({ quarter: this.quarter, kind: 'note',
        text: `${c.proposal!.party} withdraws ${c.name} after ` +
              `${c.proposal!.expiresAfter} quarters ignored` });
    }
    return this.pending;
  }

  playCard(cardId: string, optionId: string) {
    if (this.actionsThisTurn >= this.actionCap) return { ok: false, msg: 'No actions left this quarter' };
    const card = this.deck().find(c => c.id === cardId);
    if (!card) return { ok: false, msg: 'not in the deck' };
    const chosen = card.options.find(o => o.id === optionId);
    if (!chosen) return { ok: false, msg: `no option '${optionId}' on this card` };
    if (!isUnlocked(chosen, this.flags)) return { ok: false, msg: chosen.lockedNote || 'Locked' };
    this.actionsThisTurn++;
    const r = attempt(this.whipState(), card, optionId);
    if (!r.passed) {
      this.log.push({ quarter: this.quarter, kind: 'fail',
        text: `${card.name} — ${r.option.label} FAILS (${r.result!.yes} yes, ${-r.result!.margin} short)` });
      return { ok: false, msg: `Defeated — ${r.result!.yes} yes, ${-r.result!.margin} short`, vote: r.result };
    }
    const opt = r.option;
    if (opt.returnsInQuarters) this.deferred.push({ cardId, returnsAtQuarter: this.quarter + opt.returnsInQuarters });
    else this.playedCards.add(cardId);
    if (opt.maximal) { this.maximalPlays.add(cardId); this.hedgedPlays.delete(cardId); }
    else { this.hedgedPlays.add(cardId); this.maximalPlays.delete(cardId); }
    if (card.proposal) { if (opt.maximal) this.proposalsFull.add(cardId); else this.proposalsFull.delete(cardId); }
    this.flags = applyFlags(this.flags, opt);
    for (const f of opt.sets ?? []) this.flagSince[f] ??= this.quarter;
    this.align = addAlign(this.align, opt.align, this.quarter, `${card.name}: ${opt.label}`);
    this.applyTerritory((opt as any).territory);
    if (cardId === 'annexation_bill' && optionId === 'annex') this.annexedQuarter = this.quarter;
    if (cardId === 'annexation_bill' && optionId === 'annex' && this.flags.has('migrant_dividend')) {
      this.apply({ approvalBoost: 4, institutionalSupport: 3, fdiSignal: 0.1, setSupport: 0.3 } as any);
      this.log.push({ quarter: this.quarter, kind: 'note', text: 'Annexation: with migrant workers already legal, citizenship for the new provinces passes without a labour shock.' });
    }
    this.syncWar();
    this.scheduled = scheduleFrom(this.scheduled, events, cardId, optionId, this.quarter);
    const discounted = opt.dependsOn && !this.flags.has(opt.dependsOn.flag);
    this.applyCard(cardId, opt, discounted ? opt.dependsOn!.withoutFactor : 1);
    this.shiftOpinionFromPolicy(opt.fit);
    // enacting a partner's proposal is worth more to them than the policy itself
    if (card.proposal) {
      for (const [party, delta] of Object.entries(card.proposal.onPass)) {
        if (this.opinion[party] == null) continue;
        this.opinion[party] = Math.max(0, Math.min(100, Math.round(this.opinion[party] + delta)));
      }
    }
    this.syncStateFlags();   // approval moved: re-grade any approval-gated option on screen
    this.log.push({ quarter: this.quarter, kind: 'card',
      text: `${card.name} — ${opt.label}` + (discounted ? ` [×${opt.dependsOn!.withoutFactor}]` : '') });
    return { ok: true, msg: r.executive ? 'Executive action' : `Passed by ${r.result!.margin}`,
             vote: r.result, discounted };
  }

  resolveEvent(eventId: string, optionId: string) {
    const i = this.pending.findIndex(e => e.id === eventId);
    if (i < 0) return;
    const e = this.pending[i];
    const opt = e.options.find(o => o.id === optionId);
    if (!opt) return;   // no such option: leave the event on the desk
    // Defensive: the UI greys locked options, but nothing stopped a caller
    // resolving one directly, and every headless harness does exactly that.
    this.syncStateFlags();
    if (!isEventOptionUnlocked(opt, this.flags)) return;
    const res = resolve(this.opinion, this.flags, opt);
    this.align = addAlign(this.align, opt.align, this.quarter, `${e.headline}: ${opt.label}`);
    this.applyTerritory((opt as any).territory);
    this.opinion = res.opinion; this.flags = res.flags;
    for (const f of opt.sets ?? []) this.flagSince[f] ??= this.quarter;
    const wd = (opt as any).war as string | undefined;
    if (wd && this.war.stage !== 'none') {
      const r = warDecision(this.war, wd, this.quarter);
      this.war = r.war;
      if (r.effects) this.apply(r.effects as any);
      this.syncWar();
    }
    if ((e as any).costsAction) this.actionsThisTurn = Math.min(this.actionCap, this.actionsThisTurn + 1);
    if (this.flags.has('war_begins') && this.war.stage === 'none') {
      this.war = startWar(this.war, this.quarter);
      this.approval = Math.min(100, this.approval + 12);   // the rally
      this.syncWar();
    }
    if (opt.cancels) this.cancelCard(opt.cancels);
    if (opt.shock) this.shocks.push({ id: `${e.id}:${opt.id}`, until: this.quarter + (opt.shock.quarters ?? 1),
      gap: opt.shock.gap ?? 0, investment: opt.shock.investment ?? 0, energy: opt.shock.energy ?? 0,
      start: this.quarter, decay: opt.shock.decay });
    if (opt.shockScale) for (const x of this.shocks.filter(x => x.id === e.id)) {
      x.gap *= opt.shockScale.gap ?? 1; x.investment *= opt.shockScale.gap ?? 1;
      x.energy *= opt.shockScale.energy ?? 1;
    }
    if (opt.effectsQuarters) {
      // Fiscal money goes to the one-off pot; the rest (approval, opinion,
      // signals) lands as usual and its stance part is withdrawn on expiry.
      const rest: PolicyEffects = {};
      const money: Record<string, number> = {};
      for (const [k, v] of Object.entries(res.effects)) {
        if (k in this.temp) money[k] = v as number; else (rest as any)[k] = v;
      }
      this.apply(rest);
      const start = this.quarter + (opt.startsInQuarters ?? 0);
      if (start > this.quarter) this.delayedTemp.push({ at: start, effects: money });
      else for (const [k, v] of Object.entries(money)) this.temp[k] += v;
      this.expiring.push({ at: start + opt.effectsQuarters, effects: res.effects });
    } else this.apply(res.effects);
    this.syncStateFlags();
    this.syncCeiling();
    // Members leaving the party. Mutates the live seat table, so the whip count
    // for every later division reflects it — and a large enough exodus ends the
    // government the same way a partner walking out does.
    const shift = (opt as any).seatShift as Record<string, number> | undefined;
    if (shift) {
      for (const [party, d] of Object.entries(shift)) {
        if (this.ps.seats[party] == null) continue;
        this.ps.seats[party] = Math.max(0, this.ps.seats[party] + d);
      }
      const lost = Object.entries(shift).filter(([, d]) => d < 0)
        .map(([p, d]) => `${p} ${d}`).join(', ');
      if (lost) this.log.push({ quarter: this.quarter, kind: 'note', text: `Seats change hands — ${lost}` });
    }
    if (e.options.some(o => (o as any).passive)) {
      this.passiveSeen++;
      if ((opt as any).passive) this.passiveTaken++;
    }
    if ((opt as any).snapElection) this.snap = true;
    const coalitionChange = opt.coalitionChange;
    if (coalitionChange) {
      const leaving = new Set(coalitionChange.leave ?? []);
      this.ps.coalition = this.ps.coalition.filter(p => !leaving.has(p));
      for (const party of coalitionChange.join ?? []) {
        if (!this.ps.coalition.includes(party)) this.ps.coalition.push(party);
      }
    }
    this.pending.splice(i, 1);
    // Events can schedule follow-ups exactly as cards do. They could not before:
    // scheduleFrom was only ever called from playCard, so an `afterOption`
    // trigger naming an EVENT never fired and consequence chains had to start
    // from a card.
    this.scheduled = scheduleFrom(this.scheduled, events, e.id, opt.id, this.quarter);
    this.log.push({ quarter: this.quarter, kind: 'event', text: `${e.headline} → ${opt.label}` });
  }

  /** The ceiling event sets a flag; this is what makes the flag mean something. */
  private syncCeiling() {
    this.debtCeiling = this.flags.has('debt_ceiling_raised_again') ? 85
      : this.flags.has('debt_ceiling_raised') ? 78 : 70;
    this.params = { ...this.params, debtCeiling: this.debtCeiling };
  }

  /** Bureaucratic cooperation, from the establishment's opinion of you. Neutral
   *  at 55 — the civil service is not owed enthusiasm, only consent. Runs from
   *  0.78 at open hostility to 1.15 where they are actively helping. */

  /** Approval was a ratchet: every card added to it, nothing ever took any
   *  away, and a median term finished in the nineties. Real approval is a
   *  STOCK THAT DECAYS toward what the economy is actually delivering, and
   *  incumbency erodes it regardless — Thai governments do not get more popular
   *  by staying in office. A boost is now a temporary asset you spend, which is
   *  what every piece of flavour text in this game already claimed it was. */
  private approvalDrift() {
    const s = this.state;
    const lag4 = this.history[this.history.length - 5] ?? this.history[0];
    const growthFelt = (s.rgdp / lag4.rgdp - 1) * 100;
    const target =
      44
      + 4.0 * (growthFelt - 2.4)                              // growth people feel
      - 2.5 * Math.max(0, s.cpiYoy - 3)                       // the cost of living
      - 0.6 * Math.max(0, s.debtGdp - this.debtCeiling)       // visible fiscal trouble
      - 5.0 * (this.quarter / 16);                            // incumbency
    this.approval = Math.max(0, Math.min(100,
      Math.round((this.approval + 0.13 * (target - this.approval)) * 10) / 10));
  }

  cooperation(): number {
    const others = this.opinion.Others ?? 55;
    return Math.max(0.78, Math.min(1.15, 1 + (others - 55) / 200));
  }

  /** A card's effects, with its timing: one-off money, a capital ramp, and
   *  anything that lands later. The fiscal part is recorded per card so an
   *  event that cancels the project can take it back out. */
  private applyCard(cardId: string, opt: PolicyOption, k: number) {
    const eff = { ...scaleEffects(opt.effects, k) } as Record<string, number>;
    const record = (e: Record<string, number>) => {
      const r = (this.cardFiscal[cardId] ??= {});
      for (const key of FISCAL_KEYS) if (e[key]) r[key] = (r[key] ?? 0) + e[key];
    };
    if (opt.effectsQuarters) {
      const rest: Record<string, number> = {};
      for (const [key, v] of Object.entries(eff)) {
        if (key in this.temp) this.temp[key] += v; else rest[key] = v;
      }
      this.apply(rest as PolicyEffects);
      this.expiring.push({ at: this.quarter + opt.effectsQuarters, effects: eff as PolicyEffects });
    } else {
      const n = opt.rampQuarters ?? 1;
      if (n > 1 && eff.capitalSpend) {
        const step = eff.capitalSpend / n;
        eff.capitalSpend = step;
        for (let i = 1; i < n; i++) this.pendingCard.push({ at: this.quarter + i, cardId, effects: { capitalSpend: step } as PolicyEffects });
      }
      this.apply(eff as PolicyEffects);
      record(eff);
    }
    for (const L of opt.later ?? [])
      this.pendingCard.push({ at: Math.max(this.quarter + L.inQuarters, L.atQuarter ?? 0), cardId, effects: scaleEffects(L.effects, k), sets: L.sets });
  }

  /** Take a card's money back out: its recorded fiscal stance, and anything
   *  still scheduled. Used when an event cancels the project. */
  private cancelCard(cardId: string) {
    const r = this.cardFiscal[cardId] ?? {};
    for (const [key, v] of Object.entries(r)) this.stance[key] = (this.stance[key] ?? 0) - v;
    delete this.cardFiscal[cardId];
    this.pendingCard = this.pendingCard.filter(x => x.cardId !== cardId);
  }

  private apply(e: PolicyEffects) {
    for (const [k, v] of Object.entries(e)) this.stance[k] = (this.stance[k] ?? 0) + (v as number);
    if (e.approvalBoost) this.approval = Math.max(0, Math.min(100, this.approval + e.approvalBoost));
    if (e.institutionalSupport)
      this.opinion.Others = Math.round(
        Math.max(0, Math.min(100, this.opinion.Others + e.institutionalSupport)));
  }

  /** Advance one quarter. `exogOverride` replaces the default world (scenario
   *  runs and the optimiser pass their own); the UI calls it with nothing. */
  endTurn(exogOverride?: Exog): { ok: boolean; msg?: string; fallen?: boolean; walked?: string[]; snap?: boolean } {
    if (this.pending.length) return { ok: false, msg: 'Resolve the news first' };
    this.censusProposals();
    this.syncStateFlags();
    const h = this.history, s = h[h.length - 1], lag4 = h[h.length - 4];
    // The real rate that moves borrowing is the ex-ante one, against CORE
    // inflation: nobody borrows on the assumption that an oil spike lasts.
    // Against headline, the Hormuz shock drove it to -4% and turned an oil
    // shock into a boom.
    const simRr = h.slice(-4).reduce((a, v) => a + (v.policyRate - v.cpiCoreYoy), 0) / 4;
    const prev = { ...h[h.length - 2], realRate: simRr } as State;
    const ramp = Math.min(1, (this.quarter + 1) / 6);
    const cap = this.ps.effects.megaprojectCap ?? 9.0;
    const stimCap = this.ps.effects.stimulusCap ?? 2.0;
    if (this.war.stage !== 'none') {
      const wasWon = this.war.stage === 'won';
      const r = stepWar(this.war, this.quarter, chinaArming(this.align.us, this.align.cn, this.war), this.flags.has('migrants_regularised'));
      this.war = r.war;
      if (r.notes.some(n => n.startsWith('Cambodian counterattack'))) this.flags.add('war_counterattack');
      // Regularised before the war ended: Cambodian workers stayed, factories
      // kept running, and the provinces have family on the Thai side.
      if (!wasWon && this.war.stage === 'won' && this.flags.has('migrants_regularised')) {
        this.flags.add('migrant_dividend');
        this.apply({ formalisation: 0.15, fdiSignal: 0.08, approvalBoost: 3 } as any);
        this.log.push({ quarter: this.quarter, kind: 'note', text: 'Regularised Cambodian workers stayed through the war. Factories kept running, and the new provinces have family on the Thai side.' });
      }
      this.approval = Math.max(0, Math.min(100, this.approval + warApproval(this.war)));
      for (const text of r.notes) this.log.push({ quarter: this.quarter, kind: 'note', text });
      this.syncWar();
    }
    {
      // Brussels suspends the agreement over a full offensive, or over an
      // annexation that was not benevolent. It restores it only once the
      // annexation is done, aid was the policy throughout, and dissent is
      // below 5% in every province.
      const annexed = this.flags.has('territory_annexed');
      const benevolent = annexed && this.war.onlyAid && WAR_PROVINCES.every(p => this.war.fronts[p].dissent < 5);
      const offensive = this.war.stage === 'war' && this.war.attention >= 40;
      if (!this.fta.suspended && (offensive || (annexed && !benevolent && !this.flags.has('eu_fta_restored')))) {
        this.fta = { ...this.fta, suspended: true };
        this.log.push({ quarter: this.quarter, kind: 'note', text: 'EU FTA: Brussels suspends the agreement over the war in Cambodia' });
      } else if (this.fta.suspended && benevolent) {
        this.fta = { ...this.fta, suspended: false };
        this.flags.add('eu_fta_restored');
      }
      const r = stepFta(this.fta, this.quarter, this.flags, this.maximalPlays);
      if (r.fta.stage === 'in_force' && this.fta.stage !== 'in_force') this.flags.add('eu_fta_in_force');
      this.fta = r.fta;
      for (const text of r.notes) this.log.push({ quarter: this.quarter, kind: 'note', text });
    }
    const chapters = closedChapters(this.flags);
    for (const c of chapters) if (!this.oecdClosed.has(c)) {
      this.oecdClosed.add(c);
      this.log.push({ quarter: this.quarter, kind: 'note', text: `OECD accession: the ${c} chapter closes` });
    }
    {
      const fdiNow = (this.stance.fdiSignal ?? 0) * ramp + FDI_PER_CHAPTER * chapters.length;
      const rr0 = this.history.slice(0, 4).reduce((a, v) => a + (v.policyRate - v.cpiCoreYoy), 0) / 4;
      const lean = this.flags.has('baht_lean');
      let target = FX.growth * (s.potentialGrowthYoy - 2.65) + FX.fdi * fdiNow
        + FX.carry * (simRr - rr0) - FX.risk * s.riskPremium
        - (this.war.stage === 'war' && !this.war.ceasefire ? FX.war : this.war.stage === 'frozen' ? FX.frozen : 0)
        - (lean ? FX.lean : 0);
      if (target > 0) target *= lean ? FX.passUpLean : FX.passUp;
      this.fx = Math.max(FX.maxDown, Math.min(FX.maxUp, this.fx + FX.speed * (target - this.fx)));
      if ((globalThis as any).process?.env?.FXDBG) console.log(`Q${this.quarter + 1} fx ${this.fx.toFixed(2)} target ${target.toFixed(2)} pot ${s.potentialGrowthYoy.toFixed(2)} fdi ${fdiNow.toFixed(2)} rr ${(simRr - rr0).toFixed(2)} risk ${s.riskPremium.toFixed(2)}`);
    }
    const policy: Policy = {
      // The Bank of Thailand. A Taylor rule on CORE inflation with a 2% target
      // and a 0.5% neutral real rate, i = 0.5 + core + 0.5(core - 2), which is
      // 1.0 + 1.5(core - 1); plus a lean against a gap above 2%; floored at
      // 1.0%. It looks through energy, as it did in 2008 and 2022, but not
      // through second-round effects: when core rises it tightens before the
      // real rate turns negative, so an oil shock cannot become a boom. It
      // moves halfway to its target each quarter: the MPC meets eight times a
      // year and rarely moves more than 50bp at once. Decisions come in steps
      // of 25 basis points: a move that rounds to less than that is a hold.
      policyRate: Math.round(4 * (s.policyRate + 0.5 * ((1.0 + 1.5 * Math.max(0, s.cpiCoreYoy - 1.0) + 0.25 * Math.max(0, s.gap - 2)) - s.policyRate))) / 4,
      reer: this.history[3].reer * (1 + this.fx / 100),
      capitalSpend: Math.min(cap, BASELINE.capitalSpend + this.stance.capitalSpend * ramp) + this.temp.capitalSpend,
      govConsumption: BASELINE.govConsumption + this.stance.govConsumption * ramp + this.temp.govConsumption,
      transfers: Math.min(stimCap, this.stance.transfers * ramp) + this.temp.transfers,
      taxRate: BASELINE.taxRate + this.stance.taxRate * ramp + this.temp.taxRate,
      reformIndex: reformEffort(this.stance.reformIndex) * ((this.ps.effects.reformCapacity ?? 0.7) + CAPACITY_PER_CHAPTER * chapters.length),
      fdiSignal: (this.stance.fdiSignal ?? 0) * ramp + FDI_PER_CHAPTER * chapters.length,
      humanCapital: (this.stance.humanCapital ?? 0) * ramp,
      formalisation: (this.stance.formalisation ?? 0) * ramp,
      savingsRate: (this.stance.savingsRate ?? 0) * ramp,
      ratingPremium: ratingPremium(this.agencies),
      tradeAccess: tradeAccess(this.fta, this.quarter),
      tradeAccessLag4: tradeAccess(this.fta, this.quarter - 4),
      territoryGain: this.war.stage !== 'won' ? 0 : this.flags.has('integration_hastened') ? 2 : 1,
      mobilisationDrag: mobilisationDrag(this.war),
    };
    const rngEnergy = 1.5 + (this.rng() - 0.5) * 3;   // drawn either way, so the sequence never shifts
    const world: Exog = exogOverride ?? { worldDemandGrowth: 3.0, globalActivity: 10.0,
                         energyInflation: rngEnergy, shock: 0 };
    // Disasters, price spikes and tariffs arrive through events, on top of
    // whatever world was passed in.
    const live = this.shocks.filter(x => x.until > this.quarter);
    const sum = (k: 'gap' | 'investment' | 'energy') => live.reduce((a, x) =>
      a + x[k] * (x.decay ? Math.pow(x.decay, this.quarter - (x.start ?? this.quarter)) : 1), 0);
    const exog: Exog = { ...world,
      energyInflation: world.energyInflation + sum('energy'),
      shock: (world.shock ?? 0) + sum('gap') - FX.tourism * this.fx,
      investmentShock: (world.investmentShock ?? 0) + sum('investment') };
    const params: Params = { ...this.params,
      // Disbursement is a RATE, not a multiplier: 1.0 means every baht of the
      // capital budget actually gets spent in the year it was voted. Reform can
      // approach that ceiling; it cannot manufacture spending above the budget.
      executionCapital: Math.min(1.0,
        this.params.executionCapital + this.stance.executionBonus) };
    const next = step({ state: s, prev, lag4, exog, policy, params });
    this.history.push(next);
    this.quarter++; this.approvalDrift(); this.quarter--;

    // SET: a fundamental anchored to nominal GDP (earnings track it with a beta
    // above one), plus a sentiment deviation that DECAYS. The previous version
    // was a random walk whose drift terms never decayed, which compounded to
    // absurd levels — 3,000 by 2030 on a 1,620 start.
    const base = this.history[3];
    const nominalIdx = (next.rgdp / base.rgdp) * (next.cpi / base.cpi);
    const fundamental = SET_START * Math.pow(nominalIdx, 1.15);
    const shock = (next.gap - s.gap) * 1.6
                + (this.stance.fdiSignal ?? 0) * 1.2
                + (this.stance.setSupport ?? 0) * 1.5
                + (this.approval - 48) * 0.05
                + (this.rng() - 0.5) * 5.5;
    this.sentiment = this.sentiment * 0.72 + shock / 100;
    this.sentiment = Math.max(-0.45, Math.min(0.45, this.sentiment));
    this.set = Math.max(400, fundamental * (1 + this.sentiment));
    this.setHistory.push(this.set);
    this.quarter++;
    this.actionsThisTurn = 0;
    this.shocks = this.shocks.filter(x => x.until > this.quarter);
    // One-off money runs out. Approval and opinion already moved and are left
    // to drift on their own; only the money and the stance shift are withdrawn.
    for (const x of this.expiring.filter(x => x.at <= this.quarter)) {
      for (const [k, v] of Object.entries(x.effects)) {
        if (k in this.temp) this.temp[k] -= v as number;
        else this.stance[k] = (this.stance[k] ?? 0) - (v as number);
      }
    }
    this.expiring = this.expiring.filter(x => x.at > this.quarter);
    // Money approved earlier that starts paying out this quarter.
    for (const x of this.delayedTemp.filter(x => x.at <= this.quarter))
      for (const [k, v] of Object.entries(x.effects)) this.temp[k] += v;
    this.delayedTemp = this.delayedTemp.filter(x => x.at > this.quarter);
    // Nothing scheduled lands once the term is over: a step due after the
    // final quarter belongs to the next government, and must not set the
    // flags (a VAT rate in force, say) that the end screen reads.
    for (const x of this.pendingCard.filter(x => x.at <= this.quarter && this.quarter < 16)) {
      this.apply(x.effects);
      for (const f of x.sets ?? []) { this.flags.add(f); this.flagSince[f] ??= this.quarter; }
      const r = (this.cardFiscal[x.cardId] ??= {});
      for (const key of FISCAL_KEYS) {
        const v = (x.effects as Record<string, number>)[key];
        if (v) r[key] = (r[key] ?? 0) + v;
      }
    }
    this.pendingCard = this.pendingCard.filter(x => x.at > this.quarter);
    this.reviewRatings();
    // A dissolution pre-empts a collapse: the House is gone before anyone can walk.
    if (this.snap) return { ok: true, snap: true };
    const gov = this.government();
    if (gov.fallen) return { ok: true, fallen: true, walked: gov.walked };
    return { ok: true };
  }

  // ---- the constitution ---------------------------------------------------
  private whip(): Whip {
    return { seats: this.ps.seats, coalition: this.ps.coalition, othersOpinion: this.opinion.Others ?? 50 };
  }

  /** Everything the Constitution panel needs, computed fresh. */
  constitutionView() {
    const c = this.con, w = this.whip();
    const editing = c.stage === 'idle' || c.stage === 'principles';
    const pkg = editing ? c.draft : (c.adopted ?? c.draft);
    const pt = (party: string) => this.ps.coalition.includes(party);
    return {
      stage: c.stage,
      editing,
      parts: conCfg.parts.map(p => ({
        id: p.id, name: p.name, selected: pkg[p.id], keep: keepIndex(p),
        struck: (c.struck ?? []).includes(p.id),
        proposal: p.proposal && pt(p.proposal.party)
          ? { party: p.proposal.party, index: p.positions.findIndex(x => x.id === p.proposal!.position) } : null,
        positions: p.positions.map((pos, i) => ({
          id: pos.id, label: pos.label, text: pos.text, score: pos.score, sgLite: !!pos.sgLite,
          halfStrength: !!pos.competentIf && !pos.competentIf.every(f => this.flags.has(f)),
          warning: pos.warning ?? null,
          tally: i === keepIndex(p) ? null : tallyClause(p, i, w),
        })),
      })),
      score: reformScore(conCfg, pkg),
      sg: sgCount(conCfg, pkg),
      pressure: backbenchPressure(conCfg, pkg),
      backbench: conCfg.backbench,
      referendum: referendumYes(conCfg, pkg, this.approval),
      s256: tally(conCfg.s256.stances, w),
      draftingUntil: c.draftingUntil,
      principlesYes: c.principlesYes, finalYes: c.finalYes,
      ratifiedQuarter: c.ratifiedQuarter,
      electoralDeadline: conCfg.electoralDeadlineQuarter,
    };
  }

  setDraft(partId: string, index: number) {
    if (this.con.stage !== 'idle' && this.con.stage !== 'principles') return;
    this.con = { ...this.con, draft: { ...this.con.draft, [partId]: index } };
  }

  private bumpOpinion(o: Record<string, number> | undefined) {
    for (const [party, d] of Object.entries(o ?? {})) {
      if (this.opinion[party] == null) continue;
      this.opinion[party] = Math.max(0, Math.min(100, Math.round(this.opinion[party] + d)));
    }
  }

  /** Take the next step on the constitution. Costs one action. */
  constitutionAct(): { ok: boolean; msg: string } {
    const c = this.con;
    if (!['idle', 'principles', 'final'].includes(c.stage)) return { ok: false, msg: 'Nothing to do this quarter' };
    if (this.actionsThisTurn >= this.actionCap) return { ok: false, msg: 'No actions left this quarter' };
    if (c.lastActQuarter === this.quarter) return { ok: false, msg: 'One constitutional step per quarter' };
    this.actionsThisTurn++;
    this.con = { ...this.con, lastActQuarter: this.quarter };
    const cur = this.con;
    const w = this.whip();
    const say = (text: string) => this.log.push({ quarter: this.quarter, kind: 'note', text });

    if (c.stage === 'idle') {
      const t = tally(conCfg.s256.stances, w);
      if (!t.passes) {
        say(`Section 256 amendment FAILS (${t.house} MPs, ${t.senate} senators)`);
        return { ok: false, msg: `Defeated: ${t.senate} senators, ${SEN_NEED} needed` };
      }
      this.con = { ...cur, stage: 'principles' };
      say(`Section 256 amendment passes (${t.house} MPs, ${t.senate} senators). The drafting assembly is set up.`);
      return { ok: true, msg: 'Section 256 amended' };
    }

    if (c.stage === 'principles') {
      const adopted: Record<string, number> = {};
      const struck: string[] = [];
      for (const p of conCfg.parts) {
        const i = c.draft[p.id];
        if (i === keepIndex(p)) { adopted[p.id] = i; continue; }
        const t = tallyClause(p, i, w);
        if (t.passes) adopted[p.id] = i;
        else { adopted[p.id] = keepIndex(p); struck.push(p.id); }
      }
      if (struck.length) say(`Joint sitting strikes: ${struck.map(id => conCfg.parts.find(p => p.id === id)!.name).join(', ')}`);
      // Pheu Thai's positions, when they are in government to table them.
      for (const p of conCfg.parts) {
        if (!p.proposal || !this.ps.coalition.includes(p.proposal.party)) continue;
        const key = `const_${p.id}`;
        this.proposalsSeen.add(key);
        const want = p.positions.findIndex(x => x.id === p.proposal!.position);
        if (adopted[p.id] === want) { this.bumpOpinion({ [p.proposal.party]: 4 }); this.proposalsFull.add(key); }
        else this.bumpOpinion({ [p.proposal.party]: -4 });
      }
      // Bhumjaithai's own limit.
      const pressure = backbenchPressure(conCfg, adopted);
      if (pressure >= conCfg.backbench.revolt) this.flags.add('const_backbench_revolt');
      else if (pressure >= conCfg.backbench.warning) this.flags.add('const_backbench_warning');
      const yes = referendumYes(conCfg, adopted, this.approval);
      if (yes < 50) {
        this.con = { ...cur, stage: 'failed', adopted, struck, principlesYes: yes };
        this.apply({ approvalBoost: -3 } as PolicyEffects);
        say(`Second referendum rejects the principles, ${yes}% yes. The rewrite is dead for this parliament.`);
        return { ok: false, msg: `Referendum lost, ${yes}% yes` };
      }
      this.con = { ...cur, stage: 'drafting', adopted, struck, principlesYes: yes,
                   draftingUntil: this.quarter + conCfg.draftingQuarters };
      this.flags.add('constitution_principles');
      say(`Second referendum approves the principles, ${yes}% yes. Drafting begins.`);
      return { ok: true, msg: `Principles approved, ${yes}% yes` };
    }

    // final referendum
    const pkg = c.adopted!;
    const yes = referendumYes(conCfg, pkg, this.approval);
    if (yes < 50) {
      this.con = { ...cur, stage: 'failed', finalYes: yes };
      this.apply({ approvalBoost: -4 } as PolicyEffects);
      say(`Final referendum rejects the new constitution, ${yes}% yes.`);
      return { ok: false, msg: `Referendum lost, ${yes}% yes` };
    }
    const competent = (fs?: string[]) => (fs ?? []).every(f => this.flags.has(f));
    for (const p of conCfg.parts) {
      const pos = p.positions[pkg[p.id]];
      const without = !!pos.competentIf && !competent(pos.competentIf);
      const fx = without ? pos.withoutEffects : pos.effects;
      if (fx) this.apply(fx as PolicyEffects);
      this.bumpOpinion(pos.opinion);
      for (const f of pos.sets ?? []) this.flags.add(f);
      if (without) for (const f of pos.withoutSets ?? []) this.flags.add(f);
    }
    const score = reformScore(conCfg, pkg);
    this.flags.add('constitution_ratified');
    if (score >= 6) this.flags.add('constitution_reformist');
    const sg = sgCount(conCfg, pkg);
    if (score <= 2 && sg === 0) this.flags.add('constitution_cosmetic');
    if (sg >= 2) this.flags.add('constitution_sg');
    if (sg >= 3) this.flags.add('constitution_sg_all');
    if (sg >= 2 && competent(['civil_service_shrinking', 'anticorruption_enforcement']))
      this.flags.add('constitution_sg_competent');
    this.con = { ...cur, stage: 'ratified', finalYes: yes, ratifiedQuarter: this.quarter };
    say(`The new constitution is ratified, ${yes}% yes.`);
    return { ok: true, msg: `Ratified, ${yes}% yes` };
  }

  private reviewRatings() {
    const h = this.history, s = h[h.length - 1], y = h[h.length - 5] ?? h[0];
    const target = targetNotch({
      debtGdp: s.debtGdp, ceiling: this.debtCeiling, primaryBalance: s.primaryBalance,
      realGrowthYoy: (s.rgdp / y.rgdp - 1) * 100, reformStock: s.reformStock,
      approval: this.approval,
    });
    const r = review(this.agencies, target);
    this.agencies = r.agencies;
    for (const text of r.actions) this.log.push({ quarter: this.quarter - 1, kind: 'rating', text });
    this.lastRatingActions = r.actions;
  }
  lastRatingActions: string[] = [];

  /** The IMF path for GDP per head, by game quarter (IMF_BASELINE_2030 at the
   *  count); a term that ends early is measured against where the Fund
   *  expected Thailand to be at that date, not in 2030. */
  baseline(q = this.quarter): number {
    const path = IMF_PATH;   // 2026..2030
    const t = Math.max(0, Math.min(16, q)) / 4;
    const i = Math.min(3, Math.floor(t));
    return Math.round(path[i] + (path[i + 1] - path[i]) * (t - i));
  }

  headline(): number {
    const end = this.state, start = this.history[3];
    // Inflation above the IMF's projected path (about 1.2% a year in the
    // August 2026 WEO this formula was fitted to) does not raise dollar GDP:
    // the baht depreciates to offset it (relative PPP). Otherwise overheating
    // would buy headline.
    const priceFactor = Math.min(end.cpi / start.cpi, Math.pow(1.012, this.quarter / 4));
    // The baht: the IMF's path has it easing to 34.6, and a real appreciation
    // against that path converts at a better rate (FX above).
    return IMF_2025 * BASELINE_ALIGN * PRICE_ALIGN * (end.rgdp / start.rgdp) * priceFactor
         * (71.62 / 71.215) * (32.88 / 34.6) * (end.reer / start.reer);
  }
  /** Baht per US dollar. Starts at the Q1 2026 average (31.62), follows the
   *  IMF's implied path from there (WEO October 2026, nominal GDP in baht over
   *  GDP in dollars: 32.9 in 2025, 33.0 in 2026, 34.3 in 2027, 34.6 from 2028,
   *  about 5% weaker over the term), and moves with the baht's real deviation
   *  from it. */
  bahtPath(q = this.quarter): number {
    const path = [32.88, 33.0, 34.3, 34.6, 34.6, 34.6];
    const at = (qq: number) => { const t = Math.max(0, Math.min(16, qq)) / 4, i = Math.min(4, Math.floor(t));
      return path[i] + (path[i + 1] - path[i]) * (t - i); };
    return BAHT_START * at(q) / at(0);
  }
  baht(q = this.quarter): number {
    return this.bahtPath(q) * this.history[3].reer / this.state.reer;
  }
  /** Population and fertility. Thai population follows the IMF path the headline
   *  uses (71.62m in 2026 to 71.215m in 2030). TFR starts at 0.9 and falls about
   *  0.03 a year; family policy nudges it by hundredths. The 1941 provinces add
   *  about 3.0 million people at a TFR near 2.3 once annexed. */
  demography() {
    const q = this.quarter;
    const thaiPop = 71.62 + (71.215 - 71.62) * Math.min(1, q / 15);
    const has = (f: string) => this.flags.has(f), played = (c: string) => this.playedCards.has(c);
    const thaiTfr = 0.9 - 0.0075 * q
      + (has('allowances_raised') ? 0.03 : 0) + (has('education_fully_funded') ? 0.02 : 0)
      + (has('village_nurse') ? 0.01 : 0) + (played('negative_income_tax') ? 0.01 : 0)
      + (played('thai_chuay_thai') ? 0.01 : 0) + (this.approval > 70 ? 0.01 : 0);
    const annexed = has('territory_annexed');
    const held = WAR_PROVINCES.some(p => this.war.fronts[p].occ > 0);
    const newPop = annexed ? 3.0 : 0;
    const tfr = annexed ? (thaiTfr * thaiPop + 2.3 * newPop) / (thaiPop + newPop) : thaiTfr;
    // GDP per head of the enlarged Kingdom: the new provinces start near 2,300
    // USD a head and converge, faster with hastened integration.
    let kingdomPc: number | null = null;
    if (annexed) {
      const since = Math.max(0, q - (this.annexedQuarter ?? q));
      const newPc = 2300 * Math.pow(this.flags.has('integration_hastened') ? 1.025 : 1.015, since);
      kingdomPc = (this.headline() * thaiPop + newPc * newPop) / (thaiPop + newPop);
    }
    return { thaiPop, newPop, total: thaiPop + newPop, heldNotAnnexed: held && !annexed, thaiTfr, tfr, kingdomPc };
  }
  annexedQuarter?: number;
  /** Not what they called themselves — what the budget composition says they were. */
  ideology() {
    const s: any = this.state;
    return classify({
      capitalSpend: this.stance.capitalSpend ?? 0,
      transfers: this.stance.transfers ?? 0,
      taxRate: this.stance.taxRate ?? 0,
      govConsumption: this.stance.govConsumption ?? 0,
      reformStock: s.reformStock,
      fdiSignal: this.stance.fdiSignal ?? 0,
      debtStart: this.history[3].debtGdp,
      debtEnd: s.debtGdp,
      primaryBalance: s.primaryBalance,
      invRate: s.invRate,
      singaporeLite: this.flags.has('constitution_sg'),
      cleanState: this.flags.has('civil_service_shrinking') && this.flags.has('anticorruption_enforcement'),
      patronageReforms: +this.flags.has('integrity_enforced') + +this.flags.has('party_system_reformed'),
      industrialPolicy: this.flags.has('semiconductor_programme') || this.flags.has('semiconductor_champion'),
      marketOpening: this.flags.has('oecd_accelerating') || this.flags.has('super_licence_done'),
      alignCn: this.align.cn, alignUs: this.align.us,
      warOccupied: WAR_PROVINCES.some(p => this.war.fronts[p].occ > 0),
      warWon: this.war.stage === 'won',
      warAnnexed: this.flags.has('territory_annexed'),
      warDissent: avgDissent(this.war),
      warCeasefire: this.war.stage === 'frozen' || (this.war.stage === 'war' && this.war.ceasefire),
    });
  }

  /** What the term will be remembered for, beyond the four scores. */
  achievements(elec: any) {
    const s: any = this.state;
    const start = this.history[3];
    const yrs = Math.max(this.quarter / 4, 0.5);
    return evaluateAchievements({
      headline: this.headline(),
      potentialGrowth: s.potentialGrowthYoy,
      realGrowth: (Math.pow(s.rgdp / start.rgdp, 1 / yrs) - 1) * 100,
      invRate: s.invRate, pubInvRate: s.capitalSpend, debtGdp: s.debtGdp, ceiling: this.debtCeiling,
      approval: this.approval, set: this.set, setChange: (this.set / SET_START - 1) * 100,
      reformStock: s.reformStock, riskPremium: s.riskPremium, gap: s.gap,
      primaryBalance: s.primaryBalance, hhDebt: s.hhDebt,
      flags: this.flags, opinion: this.opinion,
      fell: this.government().fallen,
      playerSeats: elec ? elec.playerSeats : 0,
      coalitionAfter: elec ? elec.bestCoalition : null,
      verdict: elec ? elec.verdict : 'none',
      maximalPlays: this.maximalPlays.size, hedgedPlays: this.hedgedPlays.size,
      proposalsFull: this.proposalsFull.size, proposalsSeen: this.proposalsSeen.size,
      ratingsAtFloor: this.agencies.filter(a => a.notch === 0).length,
      ratingsUpgraded: this.agencies.filter(a => a.notch > START_NOTCH).length,
      passiveSeen: this.passiveSeen, passiveTaken: this.passiveTaken,
      baseline: this.baseline(),
    });
  }

  /** The count. The House elected in February 2026 expires in 2030Q1, so the
   *  game ends here rather than in December — and the promise the government
   *  made for December can only be answered by winning. */
  election() {
    const gov = this.government();
    const start = this.history[3];
    const yrs = this.quarter / 4;
    const realGrowth = (Math.pow(this.state.rgdp / start.rgdp, 1 / Math.max(yrs, 0.5)) - 1) * 100;
    return runElection({
      seats: this.ps.seats,
      seatsAt2026: this.seats2026,
      coalition: this.ps.coalition.filter(p => !gov.walked.includes(p)),
      opinion: this.opinion,
      approval: this.approval,
      headline: this.headline(),
      baseline: this.baseline(),
      listSeats: this.con.stage === 'ratified' && (this.con.ratifiedQuarter ?? 99) <= conCfg.electoralDeadlineQuarter
        ? listSeats(conCfg, this.con.adopted!) : 100,
      blockVote: this.con.stage === 'ratified' && (this.con.ratifiedQuarter ?? 99) <= conCfg.electoralDeadlineQuarter
        && blockVote(conCfg, this.con.adopted!),
      realGrowth,
      potentialGrowth: this.state.potentialGrowthYoy,
      setChange: (this.set / SET_START - 1) * 100,
      invRate: this.state.invRate,
      reformStock: this.state.reformStock,
      debtGdp: this.state.debtGdp,
      ceiling: this.debtCeiling,
      machineBroken: this.flags.has('patriot'),
      partySystemReformed: this.flags.has('party_system_reformed'),
      integrity: this.flags.has('integrity_enforced') ? 'enforced' : this.flags.has('integrity_disclosure') ? 'disclosure' : undefined,
      flags: [...this.flags],
      annexed: this.flags.has('territory_annexed')
        ? Object.fromEntries(WAR_PROVINCES.map(p => [p, this.war.fronts[p].dissent])) : undefined,
    });
  }

  government(): { seats: number; fallen: boolean; walked: string[] } {
    const walked = this.ps.coalition.filter(p =>
      p !== 'Bhumjaithai' && this.opinion[p] < 25 && this.approval < 35);
    const seats = this.ps.coalition.reduce((a, p) =>
      a + (walked.includes(p) ? 0 : this.ps.seats[p]), 0);
    return { seats, fallen: seats < 251, walked };
  }
  coalitionSeats() { return this.government().seats; }
}

export { band, effectiveEffects, isUnlocked, nextPeriod };
/** Every achievement, for the record of past playthroughs kept on the title screen. */
export const ACHIEVEMENTS = ACHIEVEMENT_LIST.map(({ name, requirement, flavour, rarity }) => ({ name, requirement, flavour, rarity }));
export const COALITIONS = cfg;
export { IMF_BASELINE_2030 };
/** Province outlines and one-line descriptions, for the map. */
/** The 400 constituencies of 2026, in the province map's coordinates. */
export const CONSTITUENCIES = (DATA as any).constituencies as { viewBox: string; districts: Record<string, string> };
export const PROVINCES = DATA.provinces as unknown as {
  viewBox: string; _meta: { pilotAdjust: string[]; pilotTilt: string[] };
  provinces: { id: string; name: string; blurb?: string; path: string; water?: boolean }[];
  /* _meta also carries warMarkers (map coordinates) and warView (x, y, w, h). */
  historic: { id: string; name: string; modern: string; blurb: string; path: string }[] };
