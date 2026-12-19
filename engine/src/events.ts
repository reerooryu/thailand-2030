/**
 * Blocking news events.
 *
 * The distinction from policy cards is the point: a card can be ignored, an
 * event cannot. `pending` must be empty before the turn advances. This is how
 * consequences arrive — imposed, on someone else's timetable, usually because
 * of something you chose two quarters ago.
 */
import type { PolicyEffects } from './policies.js';


/** A gate that applies to any trigger: the event cannot fire unless this flag
 *  is already set. Threshold triggers are ambient — they watch a number and go
 *  off whenever it crosses — which makes them useless for a SECOND crossing
 *  that only exists because of an earlier decision. The debt ceiling is the
 *  case: headroom falls below the line twice, and the second time is only
 *  reachable by a government that legislated the first raise. */
type TriggerGate = { requiresFlag?: string; blockedByFlag?: string };

export type Trigger = TriggerGate & (
  | { type: 'afterOption'; card: string; option: string | string[]; inQuarters: number }
  | { type: 'flag'; flag: string; inQuarters?: number }
  | { type: 'threshold'; variable: string; above?: number; below?: number }
  | { type: 'hazard'; probabilityPerQuarter: number });

export interface EventOption {
  /** Points toward the US or China. See alignment.ts. */
  align?: { us?: number; cn?: number };
  id: string; label: string; body?: string;
  requiresLegislation?: boolean;
  /** Dynamic gates use the same flag vocabulary as policy options. */
  requiresFlags?: string[];
  lockedNote?: string;
  /** Members changing party MID-TERM, not at the count. The House is fixed at
   *  coalition formation everywhere else in this game, which is wrong for the
   *  one thing Thai MPs do constantly: a member elected on a provincial machine
   *  is loyal to the house, not the letterhead, and does not wait four years to
   *  act on that. Applied to the live seat table, so it moves the whip count for
   *  every remaining division and can end a government outright. */
  seatShift?: Record<string, number>;
  /** A crisis can change the governing coalition without changing the House. */
  coalitionChange?: { join?: string[]; leave?: string[] };
  /** Dissolve the House: the count happens at the end of this quarter and the
   *  run ends there. */
  snapElection?: boolean;
  /** The do-nothing answer, for the Mai Pen Rai achievement. */
  passive?: boolean;
  /** Shown for colour, never selectable. Some choices are not choices. */
  unavailable?: boolean;
  opinion?: Record<string, number>;
  effects?: PolicyEffects;
  /** One-off money. Every other effect in the game is a programme that runs
   *  for the rest of the term; relief after a disaster is paid once. When set,
   *  the effects vector is reversed after this many quarters. */
  effectsQuarters?: number;
  /** One-off money that is approved now but paid later: the fiscal part of
   *  `effects` starts this many quarters after the decision, then runs for
   *  `effectsQuarters`. Approval and opinion still move at once. */
  startsInQuarters?: number;
  /** Cancels a card already played: its fiscal stance comes back out and
   *  anything it still had scheduled is dropped. */
  cancels?: string;
  sets?: string[]; clears?: string[];
  flavour?: string;
  /** How this answer changes the event's own shock: a price cap holds the
   *  energy component down, conceding a tariff mostly avoids the export hit.
   *  Multiplies the event's `shock` (gap also scales investment). */
  shockScale?: { gap?: number; energy?: number };
  /** A shock this answer brings on its own, in the event's units: capturing
   *  or losing a wave of private investment, a construction boom. */
  shock?: { gap?: number; investment?: number; energy?: number; quarters?: number; decay?: number };
}
export interface GameEvent {
  id: string; headline: string; body: string;
  trigger: Trigger; blocking: boolean;
  /** Fires on this quarter of the run regardless of player action — the things
   *  that were already happening in 2026 and are inherited, not chosen. */
  scriptedQuarter?: number;
  /** What the event does to the economy whatever the answer: the flood
   *  happens before the cabinet meets. Added to the quarter's exogenous
   *  shocks, in percentage points of the output gap and of the private
   *  investment rate (the same units as config/shocks.json).
   *  `energy` is added to raw food and energy inflation (y/y %, the series the
   *  Phillips curves read). A shock lasts one quarter unless `quarters` says
   *  otherwise; each quarter it is added again, so a lasting gap shock settles
   *  at about twice its size. */
  shock?: { gap?: number; investment?: number; energy?: number; quarters?: number; decay?: number };
  options: EventOption[];
}


/** Deterministic PRNG so runs replay exactly (DESIGN §13). */
export function makeRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export interface Scheduled { eventId: string; dueQuarter: number; because: string; }

/** Register any events a just-enacted option schedules. */
export function scheduleFrom(
  scheduled: Scheduled[],
  events: GameEvent[],
  cardId: string,
  optionId: string,
  quarter: number,
): Scheduled[] {
  const out = [...scheduled];
  for (const e of events) {
    const t = e.trigger;
    if (t.type === 'afterOption' && t.card === cardId && ([] as string[]).concat(t.option).includes(optionId)) {
      out.push({ eventId: e.id, dueQuarter: quarter + t.inQuarters,
                 because: `${cardId}/${optionId}` });
    }
  }
  return out;
}

/** Everything that fires this quarter: scheduled chains, thresholds, hazards. */
export function due(
  events: GameEvent[],
  scheduled: Scheduled[],
  quarter: number,
  state: Record<string, number>,
  flags: Set<string>,
  rng: () => number,
  alreadyFired: Set<string>,
): { fired: GameEvent[]; remaining: Scheduled[] } {
  const fired: GameEvent[] = [];
  const remaining: Scheduled[] = [];

  for (const s of scheduled) {
    if (s.dueQuarter <= quarter) {
      const e = events.find(x => x.id === s.eventId);
      if (e && !alreadyFired.has(e.id) && !(e.trigger?.blockedByFlag && flags.has(e.trigger.blockedByFlag))) fired.push(e);
    } else remaining.push(s);
  }

  for (const e of events) {
    if (alreadyFired.has(e.id) || fired.includes(e)) continue;
    if (e.trigger?.requiresFlag && !flags.has(e.trigger.requiresFlag)) continue;
    if (e.trigger?.blockedByFlag && flags.has(e.trigger.blockedByFlag)) continue;
    if (e.scriptedQuarter != null) { if (e.scriptedQuarter === quarter) fired.push(e); continue; }
    const t = e.trigger;
    if (t.type === 'threshold') {
      const v = state[t.variable];
      if (v == null) continue;
      if ((t.above != null && v > t.above) || (t.below != null && v < t.below)) fired.push(e);
    } else if (t.type === 'hazard') {
      if (rng() < t.probabilityPerQuarter) fired.push(e);
    } else if (t.type === 'flag') {
      if (flags.has(t.flag)) fired.push(e);
    }
  }
  return { fired, remaining };
}

/** Apply a resolution: opinion moves, flags, and the effects vector. */
export function resolve(
  opinion: Record<string, number>,
  flags: Set<string>,
  option: EventOption,
) {
  const nextOpinion = { ...opinion };
  for (const [party, d] of Object.entries(option.opinion ?? {})) {
    nextOpinion[party] = Math.round(Math.max(0, Math.min(100, (nextOpinion[party] ?? 50) + d)));
  }
  const nextFlags = new Set(flags);
  for (const f of option.clears ?? []) nextFlags.delete(f);
  for (const f of option.sets ?? []) nextFlags.add(f);
  return { opinion: nextOpinion, flags: nextFlags, effects: option.effects ?? {} };
}

/** Event-option gate used by both the headless and browser hosts. */
export function isEventOptionUnlocked(option: EventOption, flags: Set<string>): boolean {
  if (option.unavailable) return false;
  return (option.requiresFlags ?? []).every(f => flags.has(f));
}
