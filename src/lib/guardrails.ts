/**
 * Guardrails: a computed second look at the plan, so a week that ramps too
 * fast or stacks hard sessions doesn't rest on the model noticing. Run on
 * each week the plan builder writes (lib/server/planBuilder/) and on every
 * change the coach proposes (lib/server/coach/tools.ts).
 *
 * Adapted from ai-running-coach's arc_guardrails.py (MIT). Its thresholds
 * flagged most weeks of sound plans here, so two are changed: volume is
 * compared with the biggest of the 4 weeks before rather than their mean
 * (coming back from a recovery week isn't a jump), and the long-run share
 * limit is 50% (four-run marathon weeks sit around 45%). Those are rules of
 * thumb. Two have studies behind them: a run over 10% longer than the longest
 * of the 30 days before (Schuster Brandt Frandsen et al., BJSM 2025) and the
 * taper's 41-60% cut (Bosquet et al. 2007, Wang et al. 2023).
 */

import type { TrainingWeek, Workout } from "../schema/training-plan.js";
import { longRunFastZone } from "./intensity.js";

export type GuardrailRule =
  | "volume_jump"
  | "monotony"
  | "long_run_share"
  | "long_run_spike"
  | "no_recovery_week"
  | "no_taper"
  | "too_much_quality"
  | "consecutive_quality"
  | "quality_after_red";

export interface GuardrailFinding {
  rule: GuardrailRule;
  /** A warning is shown; a block refuses the change. */
  severity: "warn" | "block";
  /** Identifies the finding across two versions of the plan. */
  key: string;
  weekNumber: number;
  /** What was measured (percent, ratio), to tell whether a change made it worse. */
  value: number;
  /** The figures and names the message quotes, for the interface's own wording. */
  params: Record<string, string | number>;
  /** In English, for the coach. */
  text: string;
}

/** A finding as a proposal card keeps it. */
export type GuardrailNote = Pick<GuardrailFinding, "rule" | "params" | "text">;

export interface GuardrailContext {
  today: string;
  /** Minutes recorded each day (all sports), or null when the athlete has no
   * recorded activities - the plan's own weeks are the reference then. */
  actualDailyMinutes: Record<string, number> | null;
  /** Longest run recorded each day, in minutes. */
  actualLongestRun?: Record<string, number>;
  /** What the athlete says they do now, for when nothing recorded says it. */
  baseline?: { weeklyMinutes: number; longestRunMinutes: number };
  /** The day the plan builds to: the one race that needs a taper. */
  raceDate?: string;
  /** Days whose morning read red (lib/load.ts redDays). */
  redDays: string[];
}

export const LIMITS = {
  /** A new weekly high, against the biggest of the 4 weeks before. */
  volumeJumpPct: 10,
  /** Foster's monotony: mean daily load over its standard deviation. */
  monotony: 2,
  /** With four runs or more; fewer make the long run a bigger share by construction. */
  longRunSharePct: 50,
  longRunSharePctFewRuns: { 2: 70, 3: 60 } as Record<number, number>,
  /** A run against the longest of the 30 days before: past both. */
  longRunSpikePct: 10,
  longRunSpikeMinutes: 10,
  /** Weeks in a row without a lighter one, and what makes a week lighter. */
  loadingWeeks: 4,
  lighterWeekRatio: 0.8,
  /** The 6 days before the race, against the biggest of the 4 weeks before. */
  taperPct: 65,
  hardRunsPerWeek: 3,
};

/** Sessions that count as hard. */
const HARD_TYPES = ["tempo", "threshold", "intervals", "vo2max", "sprint", "hills", "race"];

/** Effort of a session when it doesn't give its own RPE. */
const RPE_BY_TYPE: Record<string, number> = {
  rest: 0,
  recovery: 2,
  endurance: 3,
  technique: 3,
  openwater: 3,
  long: 4,
  brick: 5,
  tempo: 6,
  hills: 7,
  threshold: 7,
  intervals: 8,
  vo2max: 8,
  sprint: 8,
  race: 9,
};

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function hours(minutes: number): string {
  return `${Math.round((minutes / 60) * 10) / 10} h`;
}

function sessions(week: TrainingWeek): { date: string; workout: Workout }[] {
  return (week.days ?? []).flatMap((d) =>
    (d.workouts ?? [])
      .filter((w) => w.sport !== "rest")
      .map((workout) => ({ date: d.date, workout }))
  );
}

function isHard(w: Workout): boolean {
  return HARD_TYPES.includes(w.type) || w.sport === "race" || longRunFastZone(w) !== null;
}

/** Planned training time in the week, the race itself left out. */
export function plannedMinutes(week: TrainingWeek): number {
  return sessions(week)
    .filter(({ workout }) => workout.sport !== "race")
    .reduce((sum, { workout }) => sum + (workout.durationMinutes ?? 0), 0);
}

function actualMinutes(daily: Record<string, number>, start: string): number {
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += daily[addDays(start, i)] ?? 0;
  return sum;
}

/** The week's volume as it stands: recorded once it's over, planned until then. */
function weekVolume(
  start: string,
  weeks: Map<string, TrainingWeek>,
  ctx: GuardrailContext
): number | null {
  const week = weeks.get(start);
  const over = addDays(start, 6) < ctx.today;
  if (ctx.actualDailyMinutes && (over || !week)) {
    return over ? actualMinutes(ctx.actualDailyMinutes, start) : null;
  }
  return week ? plannedMinutes(week) : null;
}

function volumeJump(
  week: TrainingWeek,
  weeks: Map<string, TrainingWeek>,
  ctx: GuardrailContext
): GuardrailFinding | null {
  const reference = [1, 2, 3, 4]
    .map((k) => weekVolume(addDays(week.startDate, -7 * k), weeks, ctx))
    .filter((v): v is number => v !== null);
  const biggest = Math.max(0, ...reference) || (ctx.baseline?.weeklyMinutes ?? 0);
  const planned = plannedMinutes(week);
  if (!biggest) return null;
  const pct = (planned / biggest - 1) * 100;
  if (pct <= LIMITS.volumeJumpPct) return null;
  return {
    rule: "volume_jump",
    severity: "warn",
    key: `volume_jump:${week.startDate}`,
    weekNumber: week.weekNumber,
    value: pct,
    params: {
      week: week.weekNumber,
      minutes: planned,
      pct: Math.round(pct),
      biggest,
      limit: LIMITS.volumeJumpPct,
    },
    text: `Week ${week.weekNumber}: ${hours(planned)}, ${Math.round(pct)}% above the biggest of the 4 weeks before (${hours(biggest)}) - keep a new high within ~${LIMITS.volumeJumpPct}%`,
  };
}

function monotony(week: TrainingWeek): GuardrailFinding | null {
  const daily = (week.days ?? []).map((d) =>
    (d.workouts ?? []).reduce(
      (sum, w) => sum + (w.durationMinutes ?? 0) * (w.rpe ?? RPE_BY_TYPE[w.type] ?? 3),
      0
    )
  );
  if (daily.length < 7) return null;
  const mean = daily.reduce((a, b) => a + b, 0) / daily.length;
  const sd = Math.sqrt(daily.reduce((a, b) => a + (b - mean) ** 2, 0) / daily.length);
  if (!mean || !sd) return null;
  const value = mean / sd;
  if (value <= LIMITS.monotony) return null;
  return {
    rule: "monotony",
    severity: "warn",
    key: `monotony:${week.startDate}`,
    weekNumber: week.weekNumber,
    value,
    params: { week: week.weekNumber, value: Math.round(value * 10) / 10, limit: LIMITS.monotony },
    text: `Week ${week.weekNumber}: every day carries about the same load (monotony ${value.toFixed(1)}, keep it under ${LIMITS.monotony}) - make the easy days easier or add a rest day`,
  };
}

function longRunShare(week: TrainingWeek): GuardrailFinding | null {
  const runs = sessions(week)
    .map(({ workout }) => workout)
    .filter((w) => w.sport === "run" && w.durationMinutes);
  if (runs.length < 2) return null;
  const limit = LIMITS.longRunSharePctFewRuns[runs.length] ?? LIMITS.longRunSharePct;
  const total = runs.reduce((sum, w) => sum + w.durationMinutes!, 0);
  const longest = runs.reduce((a, b) => (b.durationMinutes! > a.durationMinutes! ? b : a));
  const pct = (longest.durationMinutes! / total) * 100;
  if (pct <= limit) return null;
  return {
    rule: "long_run_share",
    severity: "warn",
    key: `long_run_share:${week.startDate}`,
    weekNumber: week.weekNumber,
    value: pct,
    params: {
      week: week.weekNumber,
      name: longest.name,
      pct: Math.round(pct),
      limit,
    },
    text: `Week ${week.weekNumber}: "${longest.name}" is ${Math.round(pct)}% of the week's running (keep it under ${limit}%) - the rest of the week doesn't support it`,
  };
}

/** The week's longest run against the longest of the 30 days before it. */
function longRunSpike(
  week: TrainingWeek,
  weeks: Map<string, TrainingWeek>,
  ctx: GuardrailContext
): GuardrailFinding | null {
  const runs = (list: TrainingWeek[]) =>
    list.flatMap(sessions).filter(({ workout }) => workout.sport === "run");
  const longest = runs([week]).reduce<{ date: string; workout: Workout } | null>(
    (a, b) => ((b.workout.durationMinutes ?? 0) > (a?.workout.durationMinutes ?? 0) ? b : a),
    null
  );
  if (!longest || longest.date < ctx.today) return null;
  const minutes = longest.workout.durationMinutes!;
  const from = addDays(longest.date, -30);

  const recorded = Math.max(
    0,
    ...Object.entries(ctx.actualLongestRun ?? {})
      .filter(([date]) => date >= from && date < ctx.today)
      .map(([, m]) => m)
  );
  const planned = runs([...weeks.values()])
    .filter(({ date }) => date >= from && date < longest.date)
    // Past days count for what was recorded, when recordings exist.
    .filter(({ date }) => date >= ctx.today || !ctx.actualLongestRun);
  // The week's own runs say nothing about what came before it.
  const known = recorded > 0 || ctx.baseline || planned.some((r) => r.date < week.startDate);
  if (!known) return null;
  const before = Math.max(
    recorded || (ctx.baseline?.longestRunMinutes ?? 0),
    ...planned.map((r) => r.workout.durationMinutes ?? 0)
  );
  if (!before) return null;
  const pct = (minutes / before - 1) * 100;
  if (pct <= LIMITS.longRunSpikePct || minutes - before <= LIMITS.longRunSpikeMinutes) return null;
  return {
    rule: "long_run_spike",
    severity: "warn",
    key: `long_run_spike:${week.startDate}`,
    weekNumber: week.weekNumber,
    value: pct,
    params: {
      week: week.weekNumber,
      name: longest.workout.name,
      minutes,
      before,
      pct: Math.round(pct),
      limit: LIMITS.longRunSpikePct,
    },
    text: `Week ${week.weekNumber}: "${longest.workout.name}" lasts ${minutes} min, ${Math.round(pct)}% more than the longest run of the 30 days before (${before} min) - lengthen it by ~${LIMITS.longRunSpikePct}% (or ${LIMITS.longRunSpikeMinutes} min) at most`,
  };
}

function tooMuchQuality(week: TrainingWeek): GuardrailFinding | null {
  const count = sessions(week).filter(({ workout: w }) => w.sport === "run" && isHard(w)).length;
  if (count <= LIMITS.hardRunsPerWeek) return null;
  return {
    rule: "too_much_quality",
    severity: "warn",
    key: `too_much_quality:${week.startDate}`,
    weekNumber: week.weekNumber,
    value: count,
    params: { week: week.weekNumber, count, limit: LIMITS.hardRunsPerWeek },
    text: `Week ${week.weekNumber}: ${count} hard runs - keep it to ${LIMITS.hardRunsPerWeek} at most, a long run with race-pace blocks included`,
  };
}

/** Every 5th week in a row without a lighter one. */
function missingRecovery(
  weeks: TrainingWeek[],
  byStart: Map<string, TrainingWeek>,
  ctx: GuardrailContext
): GuardrailFinding[] {
  const out: GuardrailFinding[] = [];
  const volumes: number[] = [];
  let loading = 0;
  for (const week of [...weeks].sort((a, b) => a.startDate.localeCompare(b.startDate))) {
    const volume = weekVolume(week.startDate, byStart, ctx) ?? 0;
    const biggest = Math.max(0, ...volumes.slice(-4));
    volumes.push(volume);
    loading = volume <= biggest * LIMITS.lighterWeekRatio ? 0 : loading + 1;
    if (!loading || loading % (LIMITS.loadingWeeks + 1) || week.endDate < ctx.today) continue;
    out.push({
      rule: "no_recovery_week",
      severity: "warn",
      key: `no_recovery_week:${week.startDate}`,
      weekNumber: week.weekNumber,
      value: loading,
      params: { week: week.weekNumber, count: loading },
      text: `Week ${week.weekNumber}: ${loading} weeks in a row without a lighter one - cut one of them by 25-40%`,
    });
  }
  return out;
}

function missingTaper(
  weeks: TrainingWeek[],
  byStart: Map<string, TrainingWeek>,
  ctx: GuardrailContext
): GuardrailFinding | null {
  const { raceDate } = ctx;
  const week = weeks.find((w) => raceDate && w.startDate <= raceDate && raceDate <= w.endDate);
  if (!raceDate || !week || raceDate < ctx.today) return null;
  const biggest = Math.max(
    0,
    ...[1, 2, 3, 4].map((k) => weekVolume(addDays(week.startDate, -7 * k), byStart, ctx) ?? 0)
  );
  const minutes = weeks
    .flatMap(sessions)
    .filter(({ date }) => date >= addDays(raceDate, -6) && date < raceDate)
    .reduce((sum, { workout }) => sum + (workout.durationMinutes ?? 0), 0);
  if (!biggest) return null;
  const pct = (minutes / biggest) * 100;
  if (pct <= LIMITS.taperPct) return null;
  return {
    rule: "no_taper",
    severity: "warn",
    key: "no_taper",
    weekNumber: week.weekNumber,
    value: pct,
    params: { week: week.weekNumber, minutes, biggest, pct: Math.round(pct) },
    text: `Week ${week.weekNumber}: ${hours(minutes)} in the 6 days before the race, ${Math.round(pct)}% of the biggest of the 4 weeks before (${hours(biggest)}) - cut volume by 41-60%, keep some intensity`,
  };
}

/**
 * Checks the weeks (in any order). Hard sessions on consecutive days are
 * looked for across week boundaries too, and charged to the later week.
 */
export function checkWeeks(weeks: TrainingWeek[], ctx: GuardrailContext): GuardrailFinding[] {
  const byStart = new Map(weeks.map((w) => [w.startDate, w]));
  const out: GuardrailFinding[] = [];
  for (const week of weeks) {
    for (const f of [
      volumeJump(week, byStart, ctx),
      longRunSpike(week, byStart, ctx),
      monotony(week),
      longRunShare(week),
      tooMuchQuality(week),
    ]) {
      if (f) out.push(f);
    }
  }
  out.push(...missingRecovery(weeks, byStart, ctx));
  const taper = missingTaper(weeks, byStart, ctx);
  if (taper) out.push(taper);

  // An easy long session needs an easy day beside it too, though two of them
  // may follow each other (a triathlete's weekend).
  const demanding = weeks
    .flatMap((week) => sessions(week).map((s) => ({ ...s, week })))
    .filter(({ workout }) => isHard(workout) || workout.type === "long")
    .sort((a, b) => a.date.localeCompare(b.date));
  const hard = demanding.filter(({ workout }) => isHard(workout));
  for (let i = 1; i < demanding.length; i++) {
    const a = demanding[i - 1];
    const b = demanding[i];
    if (b.date > addDays(a.date, 1)) continue;
    if (!isHard(a.workout) && !isHard(b.workout)) continue;
    // Two hard sessions already done are history, not a plan to fix.
    if (a.workout.completed && b.workout.completed) continue;
    const when = a.date === b.date ? `both on ${b.date}` : `on ${a.date} and ${b.date}`;
    out.push({
      rule: "consecutive_quality",
      severity: "warn",
      key: `consecutive_quality:${a.workout.id}:${b.workout.id}`,
      weekNumber: b.week.weekNumber,
      value: 1,
      params: { a: a.workout.name, b: b.workout.name, dateA: a.date, dateB: b.date },
      text: `"${a.workout.name}" and "${b.workout.name}" are demanding sessions ${when} - put an easy day between them`,
    });
  }

  for (const red of ctx.redDays) {
    for (const { date, workout, week } of hard) {
      if (workout.completed || date < ctx.today) continue;
      if (date !== red && date !== addDays(red, 1)) continue;
      out.push({
        rule: "quality_after_red",
        severity: "block",
        key: `quality_after_red:${workout.id}:${date}`,
        weekNumber: week.weekNumber,
        value: 1,
        params: { name: workout.name, date, red },
        text: `"${workout.name}" is a hard session on ${date}, right after a red morning (${red}: HRV low with resting heart rate up, or readiness poor) - make it easy or rest`,
      });
    }
  }
  return out;
}

/** What `after` flags that `before` didn't, or flags worse. */
export function newFindings(
  before: GuardrailFinding[],
  after: GuardrailFinding[]
): GuardrailFinding[] {
  const was = new Map(before.map((f) => [f.key, f]));
  return after.filter((f) => {
    const old = was.get(f.key);
    return !old || f.value > old.value + 0.01;
  });
}
