/**
 * End-of-term achievements.
 *
 * These are not a scoring system — the four scores already exist and are
 * deliberately in tension. Achievements do a different job: they name a
 * STRATEGY, so a player who stumbled into one can see they were playing a
 * recognisable game, and a player who missed one by a hair can see exactly
 * which line would have got it. Every locked achievement is a hint at a run
 * you have not played yet.
 *
 * Each is a pure predicate over the finished term. Nothing here feeds back
 * into the model.
 */
import { IMF_BASELINE_2030 } from './weo.js';

export interface AchievementContext {
  headline: number;
  potentialGrowth: number;
  realGrowth: number;          // annualised over the term, %
  invRate: number;
  /** Public investment, % of GDP (the capital budget). */
  pubInvRate?: number;
  debtGdp: number;
  ceiling: number;
  approval: number;
  set: number;
  setChange: number;
  reformStock: number;
  riskPremium: number;
  gap: number;
  primaryBalance: number;
  hhDebt: number;             // household credit, % of GDP
  flags: Set<string>;
  opinion: Record<string, number>;
  fell: boolean;
  /** IMF baseline at the end of the run (lower if it ended early). */
  baseline?: number;
  playerSeats: number;
  coalitionAfter: string[] | null;
  verdict: string;
  maximalPlays: number;      // cards enacted at full scope
  hedgedPlays: number;       // cards enacted on a pilot, a phase-in or a half
  proposalsFull: number;     // partner bills enacted at full scope
  /** Agencies at BBB- (the last investment grade). */
  ratingsAtFloor?: number;
  /** Agencies above the starting BBB+ / Baa1. */
  ratingsUpgraded?: number;
  /** News events that offered a do-nothing option, and how many times it was taken. */
  passiveSeen?: number;
  passiveTaken?: number;
  proposalsSeen: number;     // partner bills that reached the desk at all
}

export interface Achievement {
  id: string;
  name: string;
  requirement: string;         // shown whether or not it was earned
  flavour: string;             // shown only once earned
  rarity: 'common' | 'uncommon' | 'rare' | 'legendary';
  test: (c: AchievementContext) => boolean;
}

const has = (c: AchievementContext, f: string) => c.flags.has(f);

/** Compare at the precision the END SCREEN PRINTS, not at full float precision.
 *  Potential growth of 2.9996 renders as "3.00" and then fails a `> 3` test,
 *  which reads to the player as the game lying to them — it happened in
 *  playtesting and it is indefensible. Every numeric threshold below is
 *  therefore evaluated against the rounded, displayed value, so what you see on
 *  the screen is what the achievement sees. */
const atLeast = (v: number, t: number, dp = 2) => Number(v.toFixed(dp)) >= t;
const atMost  = (v: number, t: number, dp = 2) => Number(v.toFixed(dp)) <= t;

export const ACHIEVEMENTS: Achievement[] = [
  {
    id: 'thailand_number_one',
    name: 'Thailand Number One!',
    requirement: 'Real and potential growth both above 3.75%, private investment above 22%, the SET above 2,500, household debt below 80% of GDP, and an upgrade from at least two of the three rating agencies.',
    flavour: 'Every dial pointing up at once, for the first time since the nineties, and the households and the agencies feel it too. Thai policy has chased this for a quarter of a century.',
    rarity: 'legendary',
    // December 2026: raised from 3.5% / 20% / 2,250, with household debt and
    // the ratings added, so it stays the boom-on-every-front prize and does not
    // collapse into Reinvent Thailand's narrower 3% / 30% targets. The best
    // lines finish at about 3.9% real and potential growth, 23% private
    // investment and 2,780 on the SET, with all three agencies upgraded.
    test: c => atLeast(c.realGrowth, 3.75) && atLeast(c.potentialGrowth, 3.75) &&
               atLeast(c.invRate, 22, 1) && atLeast(c.set, 2500, 0) &&
               atMost(c.hhDebt, 79.9, 1) && (c.ratingsUpgraded ?? 0) >= 2,
  },
  {
    id: 'reinvent_thailand',
    name: 'Reinvent Thailand',
    requirement: 'Play the Reinvent Thailand programme, at least its economy pillar, and meet its 2030 targets: potential growth above 3% and total investment, private and public, of at least 30% of GDP.',
    flavour: 'The government set itself two numbers in December 2026 and hit both. The third, the IMD top 20, is up to the people in Lausanne.',
    rarity: 'rare',
    // The government's own targets (joint public-private committee, 14 Dec
    // 2026). Doing nothing ends near 2.7% and 24%; the best lines reach about
    // 3.9% and 32%.
    test: c => has(c, 'reinvent_thailand') && Number(c.potentialGrowth.toFixed(2)) > 3 &&
               atLeast(c.invRate + (c.pubInvRate ?? 0), 30, 1),
  },
  {
    id: 'five_figures',
    name: 'Into Five Figures',
    requirement: 'Finish the term above USD 10,000 of GDP per capita.',
    flavour: 'Ten thousand dollars a head, years ahead of the trend since 2011. Check the output gap: some of it is borrowed from the next decade.',
    rarity: 'legendary',
    // Verified reachable, and only just: the optimiser's best lines are 10,034
    // (Pheu Thai) and 10,027 (Democrat), against 9,701 for the conservative
    // coalition, which cannot do it at all. It is a frontier rather than a
    // target, and it is deliberately in tension with Sufficiency Economy —
    // there is no route to five figures that leaves the ceiling where it was.
    test: c => atLeast(c.headline, 10000, 0),
  },
  {
    id: 'avenged_1941',
    name: '1941 Avenged',
    requirement: 'Pass the formal annexation of the three 1941 provinces.',
    flavour: 'The 1941 map is back on the wall of every school. Every atlas outside Thailand still shows the old one.',
    rarity: 'rare',
    test: c => has(c, 'territory_annexed'),
  },
  {
    id: 'pax_rattanakosin',
    name: 'Pax Rattanakosin',
    requirement: 'Annex the 1941 provinces with aid as the only reconstruction stance and dissent never reaching 40%, and open dialogue in the Deep South.',
    flavour: 'ID cards, schools and hospitals before anything else. It cost more, and it worked.',
    rarity: 'legendary',
    test: c => has(c, 'territory_annexed') && !has(c, 'war_not_aid_only') && !has(c, 'war_dissent_40') && has(c, 'deep_south_dialogue'),
  },
  {
    id: 'peace_in_the_south',
    name: 'Step by Step',
    requirement: 'Open talks in the Deep South and extend the ceasefire that follows.',
    flavour: 'No settlement, no grand bargain, nothing structural. A longer ceasefire and the next round of talks, which is more than most governments since 2004 managed.',
    rarity: 'uncommon',
    test: c => has(c, 'deep_south_peace'),
  },
  {
    id: 'phi_nong',
    name: 'Phi Nong',
    requirement: 'Take Laos into a baht zone and stand behind Vientiane when Beijing pushes back.',
    flavour: 'Elder brother, younger brother. The kip still circulates, the border is open, and in Vientiane the baht is just money.',
    rarity: 'uncommon',
    test: c => has(c, 'lao_baht_zone') && has(c, 'lao_held'),
  },
  {
    id: 'sufficiency_economy',
    name: 'Sufficiency Economy',
    requirement: 'Complete the term without raising the debt ceiling, and finish inside it.',
    flavour: 'Seventy per cent was the line, and it held without a vote to move it. Moderation, or underspending? Depends what was built.',
    rarity: 'uncommon',
    // Declining to raise the ceiling is not the same as respecting it. A term
    // that left the limit at 70 and finished at 79 did not practise restraint,
    // it just never legislated the number it was ignoring.
    test: c => !has(c, 'debt_ceiling_raised') && !has(c, 'debt_ceiling_raised_again') &&
               atMost(c.debtGdp, c.ceiling, 1) && !c.fell,
  },
  {
    id: 'said_and_done',
    name: 'Said and Done!',
    requirement: 'Force the Land Bridge through the southern protests, fund U-Tapao to specification, accelerate the Northeast high-speed line, keep the Three-Airport Link alive, order both reactors, launch the semiconductor programme, and win the 2030 election.',
    flavour: 'Announced, built, and defended at the ballot box. Thai governments rarely last until the ribbon is cut. This one did.',
    rarity: 'legendary',
    // `land_bridge_forced` rather than merely `land_bridge_committed`: announcing
    // the project in the last quarter of the term sets the commitment flag but
    // outruns the protest, which is not forcing anything through. The land
    // seizures have to have happened, and been faced.
    test: c => has(c, 'land_bridge_forced') && has(c, 'utapao_restored') && has(c, 'smr_both_units') &&
               has(c, 'semiconductor_programme') &&
               has(c, 'hsr_northeast_accelerated') && has(c, 'eastern_hsr_proceeding') && !c.fell &&
               (c.verdict === 'returned' || c.verdict === 'landslide'),
  },
  {
    id: 'horse_before_cart',
    name: 'Horse before the Cart',
    requirement: 'Complete civil service and justice reform in full, with anti-corruption enforcement; finish inside your debt ceiling with risk premium under 0.25pp, primary deficit no worse than 5% of GDP, reform stock above 60.',
    flavour: 'Institutions first, concrete second, paid for. Thailand never lacked money to build things. It lacked a state that could build them well.',
    rarity: 'legendary',
    // Deliberately does NOT forbid megaprojects. The point is sequencing, not
    // abstinence — build whatever you can afford once the machinery works. The
    // ceiling test uses whatever ceiling you legislated, so raising it to 78 and
    // finishing at 71 counts; scraping inside a raised ceiling at 84 does not,
    // because the risk premium will have priced it.
    test: c => has(c, 'civil_service_shrinking') &&
               has(c, 'zero_corruption_act') && has(c, 'anticorruption_enforcement') &&
               has(c, 'justice_reform_done') &&
               atMost(c.debtGdp, c.ceiling, 1) && atMost(c.riskPremium, 0.25) &&
               atLeast(c.primaryBalance, -5.0) && atLeast(c.reformStock, 60, 1) && !c.fell,
  },
  {
    id: 'unlikely_reconciliation',
    name: 'Unlikely Reconciliation',
    requirement: 'Bring the People\'s Party into your coalition after the 2030 election.',
    flavour: 'Four years ago they would not take the call. Both sides can count.',
    rarity: 'legendary',
    test: c => !!c.coalitionAfter?.includes("People's"),
  },
  {
    id: 'vicious_cycle',
    name: 'Vicious Cycle',
    requirement: 'Call a coalition partner\'s bluff and lose the government.',
    flavour: 'They were not bluffing. Thai governments fall on arithmetic, and the arithmetic was visible for quarters.',
    rarity: 'uncommon',
    test: c => has(c, 'called_the_bluff') && c.fell,
  },
  {
    id: 'bhumjai_rak_thai',
    name: 'Bhumjai — Rak Thai',
    requirement: 'Win more than 300 seats in the 2030 election.',
    flavour: 'Thai Rak Thai did it in 2005, on a vote share Bhumjaithai never came near. This is a realignment.',
    rarity: 'rare',
    test: c => c.playerSeats > 300,
  },
  {
    id: 'th_ai_land',
    name: 'TH-AI-land',
    requirement: 'Chart a sovereign AI course, redirect the TH-AI Passport to domestic capacity, and fund the semiconductor programme.',
    flavour: 'Compute, talent and chips, built by a country that cannot buy the accelerators. Magnificent, until someone stops selling.',
    rarity: 'rare',
    test: c => has(c, 'sovereign_ai') && has(c, 'domestic_ai_capacity') && has(c, 'semiconductor_programme'),
  },

  // ---- a few more, to give the locked list something to argue with

  {
    id: 'to_the_moon',
    name: 'To the Moon',
    requirement: 'Finish with the SET above 2,500.',
    flavour: 'For a decade Thai equities were the cheapest bet against Thai growth. Foreign money is back. Whether it stays is the next government\'s problem.',
    rarity: 'rare',
    // From the 1,448 close of March 2026; was 2,800 from an older 1,622 start.
    test: c => atLeast(c.set, 2500, 0),
  },
  {
    id: 'the_quiet_part',
    name: 'The Quiet Part',
    requirement: 'Finish with potential growth above 3.5% and approval below 45%.',
    flavour: 'You fixed the supply side and nobody thanked you. That is why so little of it gets done.',
    rarity: 'rare',
    test: c => atLeast(c.potentialGrowth, 3.5) && c.approval < 45 && !c.fell,
  },
  {
    id: 'revenue_state',
    name: 'A Revenue State at Last',
    requirement: 'Raise VAT, with the higher rate in force before the count, and pass the full Revenue Mobilisation Package in the same term.',
    flavour: 'Thailand collects less of GDP than any peer it likes to be compared to. Two tax rises in one parliament. A feat of politics.',
    rarity: 'uncommon',
    // The rate has to be collected, not merely legislated: a phased rise
    // passed in the last two quarters lands after the count and costs nothing.
    test: c => (has(c, 'vat_8_5') || has(c, 'vat_10')) && has(c, 'revenue_package_done'),
  },
  {
    id: 'grey_capital',
    name: 'Dissolving Grey Capital',
    requirement: 'Pass the Zero Corruption Act, justice system reform, land titling and the Electoral Integrity Act with its enforcement unit in one term.',
    flavour: 'Enforcement with teeth, investigation split from arrest, twenty-two million rai turned from possession into property, and the canvassers out of work. The informal economy felt that, and so did the informal politics.',
    rarity: 'rare',
    test: c => has(c, 'zero_corruption_act') && has(c, 'justice_reform_done') && has(c, 'land_titled') && has(c, 'integrity_enforced'),
  },
  {
    id: 'concrete_and_nothing_else',
    name: 'Concrete and Nothing Else',
    requirement: 'Finish with a primary deficit worse than 3% of GDP and a reform stock below 40.',
    flavour: 'Four years, a lot of money, and a country no more able to grow than in 2026. Every ribbon cut. Nothing underneath changed.',
    rarity: 'common',
    test: c => atMost(c.primaryBalance, -3) && atMost(c.reformStock, 40, 1),
  },
  {
    id: 'kreng_jai',
    name: 'Kreng Jai',
    requirement: 'Enact every bill your coalition partners bring to the desk at full scope, and let none lapse.',
    flavour: 'Too considerate to refuse a partner anything. Junior parties usually get their bills costed and forgotten. This cabinet said yes to all of them, and the deficit shows it.',
    rarity: 'rare',
    // Deliberately demands the FULL option, not merely passage. A partner bill
    // taken as a pilot is the classic Thai coalition compromise — the ally can
    // claim the win, the treasury pays a third of it, and nothing is settled.
    // The denominator is coalition-dependent — Others always brings three bills,
    // and each partner adds two or three more — so the test is "all of them",
    // floored at four, which is the smallest desk any coalition produces.
    test: c => c.proposalsSeen >= 4 && c.proposalsFull >= c.proposalsSeen,
  },
  {
    id: 'i_am_the_senate',
    name: 'I am the Senate',
    requirement: 'Enact at least twelve bills, every one at its maximum: never a pilot, phase-in or partial option.',
    flavour: 'No study phase, no compromise, no targeted version. Total command of the House, or a whip running on borrowed goodwill.',
    rarity: 'legendary',
    test: c => c.maximalPlays >= 12 && c.hedgedPlays === 0 && !c.fell,
  },
  {
    id: 'task_failed_successfully',
    name: 'Task Failed Successfully',
    requirement: 'Finish above 80% approval with a sovereign risk premium above 1pp. That takes debt above 81% of GDP, whatever ceiling you legislated.',
    flavour: 'Adored, and insolvent. Every baht went where voters could see it, and the bond market billed the next government.',
    rarity: 'rare',
    // Priced off the premium rather than off the ceiling, because the ceiling is
    // a number the player legislates and the premium is one the market charges.
    // A cabinet that raised the limit to 85 and then borrowed to 84 has not
    // stayed disciplined — it has moved the goalposts, and the spread knows.
    test: c => c.approval >= 80 && atLeast(c.riskPremium, 1.0),
  },
  {
    id: 'short_of_the_number',
    name: 'Nine Thousand and Change',
    requirement: `Finish ahead of the IMF's ${IMF_BASELINE_2030.toLocaleString('en-US')} baseline, and short of the 15,000 you promised.`,
    flavour: 'Beating the IMF\'s projection is a real result. Fifteen thousand was never a forecast. It was a campaign.',
    rarity: 'common',
    // The promise cannot be met — the ceiling on this model is somewhere under
    // 10,000 — so the earned condition is really the baseline. That is
    // deliberate: the first thing a new player should learn is which of the two
    // numbers on the prologue screen was ever real.
    test: c => atLeast(c.headline, c.baseline ?? IMF_BASELINE_2030, 0) && c.headline < 15000,
  },
  {
    id: 'room_to_cut',
    name: 'Room to Cut',
    requirement: 'Finish with household debt below 80% of GDP.',
    flavour: 'At 86% of GDP, banks tighten against bad loans instead of passing rate cuts on. Below eighty, monetary policy works again. No votes in it.',
    rarity: 'uncommon',
    test: c => atMost(c.hhDebt, 80, 1) && !c.fell,
  },
  {
    id: 'patriot',
    name: 'Patriot',
    requirement: 'Pass the Zero Corruption Act with real enforcement, separate investigation from arrest ' +
                 'nationwide, enforce the Electoral Integrity Act — and then refuse the networks when they come ' +
                 'for the files, whatever it costs your party.',
    flavour: 'Stand up to them.',
    rarity: 'legendary',
    test: c => has(c, 'patriot') && has(c, 'integrity_enforced') && !c.fell,
  },
  {
    id: 'ecological_revolution',
    name: 'Ecological Revolution',
    requirement: 'Take the renewables pathway in the Power Development Plan, fund the 14th Plan energy transition in full, and order both reactors with a regulator behind them.',
    flavour: 'Net zero without betting on carbon capture, a rebuilt grid, and reactors for baseload. Not a kilowatt before 2037. All decided now.',
    rarity: 'uncommon',
    // `energy_transition_funded` is strictly implied by ordering the reactors,
    // since the SMR card only enters the deck once the 14th Plan is funded in
    // full. It is tested anyway so the requirement line reads as the three
    // decisions the player actually made rather than two of them and an
    // invisible precondition.
    test: c => has(c, 'pdp_renewables') && has(c, 'energy_transition_funded') &&
               has(c, 'smr_both_units'),
  },
  {
    id: 'winter_is_coming',
    name: 'Winter Is Coming',
    requirement: 'Complete the term without touching the ageing agenda at all.',
    flavour: 'Super-aged by 2033: 18.4 million over sixty, more than every child in the country. Demographics hold no protests and call no by-elections.',
    rarity: 'common',
    // Only the first card is tested: the other two require it, so a term that
    // never opened the chain never had the option of finishing it.
    test: c => !has(c, 'senior_plus_1') && !c.fell,
  },
  {
    id: 'bond_vigilantes',
    name: 'The Bond Market Votes Too',
    requirement: 'Finish more than 5 points above your debt ceiling.',
    flavour: 'The risk premium is the price lenders charge after reading the budget. The next government pays it, and so does every firm borrowing alongside.',
    rarity: 'common',
    test: c => atLeast(c.debtGdp, c.ceiling + 5, 1),
  },
  {
    id: 'new_social_contract',
    name: 'New Social Contract',
    requirement: 'Ratify a new constitution with a reform score of 6 or more.',
    flavour: 'Not a revolution. New rules, passed by consent through two referendums. They will outlast the people who wrote them.',
    rarity: 'rare',
    test: c => has(c, 'constitution_reformist'),
  },
  {
    id: 'paper_tiger',
    name: 'Paper Tiger',
    requirement: 'Ratify a new constitution with a reform score of 2 or less and no Singapore-lite positions.',
    flavour: 'Sixty per cent voted for a new constitution. They got a new cover on the old one.',
    rarity: 'common',
    test: c => has(c, 'constitution_cosmetic'),
  },
  {
    id: 'asian_values',
    name: 'Asian Values',
    requirement: 'Ratify a constitution with three or more of the four Singapore-lite positions: multi-member constituencies, a delivery unit, the paternalist rights chapter and an integrity bureau.',
    flavour: 'Order, harmony, responsible expression. Singapore took fifty years and a single party to make it work.',
    rarity: 'rare',
    test: c => has(c, 'constitution_sg_all'),
  },
  {
    id: 'singapore_lite',
    name: 'Singapore-Lite',
    requirement: 'Ratify at least two Singapore-lite positions with the civil service cut and anti-corruption enforcement in place.',
    flavour: 'A state that delivers, and a public that is asked to trust it. The trust was earned first, which is the part other governments skip.',
    rarity: 'uncommon',
    test: c => has(c, 'constitution_sg_competent'),
  },
  {
    id: 'tom_yum_kung',
    name: 'Tom Yum Kung',
    requirement: 'Finish with at least two agencies at BBB-, one notch above junk, and GDP per head below the IMF baseline.',
    flavour: 'The region named the 1997 crisis after a Thai soup. The rating agencies have started reaching for the menu again.',
    rarity: 'rare',
    test: c => (c.ratingsAtFloor ?? 0) >= 2 && c.headline < (c.baseline ?? IMF_BASELINE_2030),
  },
  {
    id: 'mai_pen_rai',
    name: 'Mai Pen Rai',
    requirement: 'Answer every news event with its do-nothing option, whenever it has one.',
    flavour: 'The Strait closed, the baht moved, the protesters marched, the ceiling broke. Never mind.',
    rarity: 'common',
    test: c => (c.passiveSeen ?? 0) >= 5 && c.passiveTaken === c.passiveSeen && !c.fell,
  },
];

export function evaluate(c: AchievementContext) {
  return ACHIEVEMENTS.map(a => ({ ...a, earned: (() => { try { return a.test(c); } catch { return false; } })() }));
}
