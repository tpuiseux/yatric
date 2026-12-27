/**
 * Race-time prediction from recorded training. Several independent
 * estimates, each from a different signal in the athlete's runs, combined
 * into one predicted finish time (see predictAt for how) - recomputed week by week so the plan view
 * can show how it moved as training went on. Shared by the server
 * (lib/server/racePrediction.ts feeds it the runs) and the sidebar card
 * (lib/components/RacePrediction.svelte).
 *
 * Every estimate here is a published, well-known model, kept simple on
 * purpose: the athlete should be able to see why the number moved.
 */

import type { IntensityTarget, TrainingPlan } from "../schema/training-plan.js";
import type { ActivitySeries } from "./activityAnalysis.js";

export interface RaceTarget {
  distanceMeters: number;
  /** The plan's goal finish time, in seconds. */
  goalSeconds: number | null;
  /** The heart rate the plan says to race at (middle of its range). */
  raceHr: number | null;
  /** The plan's run threshold heart rate: tells all-out efforts apart. */
  lthr?: number | null;
}

/** A stretch of a run covered as fast as the athlete covered it. */
export interface Effort {
  distanceMeters: number;
  seconds: number;
  /** Average heart rate over the stretch, when the samples have it. */
  hr?: number;
}

/** One full kilometre of a run: its average speed (m/s) and heart rate. */
export interface Split {
  speed: number;
  hr: number;
}

/** What a run brings to the prediction - computed once per run. */
export interface RunSummary {
  id: number;
  /** Local date, YYYY-MM-DD. */
  date: string;
  distanceMeters: number;
  movingSeconds: number;
  /** Tagged as a race on Garmin. */
  race?: boolean;
  efforts: Effort[];
  splits: Split[];
}

export interface Vo2maxReading {
  date: string;
  value: number;
}

export type Estimate =
  | {
      kind: "effort";
      seconds: number;
      /** The effort it extrapolates from. */
      effort: Effort & { date: string };
    }
  | {
      kind: "heartRate";
      seconds: number;
      hr: number;
      /** m/s the athlete holds at that heart rate. */
      speed: number;
      /** How many kilometres the trend is drawn from. */
      splits: number;
    }
  | { kind: "volume"; seconds: number; kmPerWeek: number; paceSecondsPerKm: number }
  | {
      kind: "vo2max";
      seconds: number;
      vo2max: number;
      date: string;
      /** Set when calibrated on a race: the VDOT that race was worth, and the
       * VO2max actually used (Garmin's, moved by the gap seen on race day). */
      calibration?: { raceDate: string; raceVdot: number; used: number };
    };

export interface Prediction {
  /** The day it's computed as of (YYYY-MM-DD), using training up to that day. */
  date: string;
  /** The predicted finish time; null when no estimate could be made. */
  seconds: number | null;
  estimates: Estimate[];
  /** The estimates `seconds` comes from; the others are shown for context. */
  used: Estimate["kind"][];
  /** The best effort is a recent race Garmin's VO2max couldn't be checked against. */
  raced?: boolean;
}

export interface RacePrediction {
  target: RaceTarget;
  current: Prediction;
  /** One point a week up to `current`, oldest first. */
  history: { date: string; seconds: number }[];
}

const MARATHON = 42195;
const HALF_MARATHON = 21097.5;

/** Riegel's endurance exponent: time grows a little faster than distance. */
const RIEGEL_EXPONENT = 1.06;

/** Stretches looked for inside each run, from its samples. */
const EFFORT_DISTANCES = [3000, 5000, 10000, 15000, HALF_MARATHON, 30000];

/** How far back efforts and volume count. */
const WINDOW_DAYS = 56;
/** How far back heart rate vs pace counts - shorter, so it follows fitness. */
const HR_WINDOW_DAYS = 28;
/** A Garmin VO2max older than this is stale. */
const VO2MAX_MAX_AGE_DAYS = 14;
/** With no reading before a race, one this soon after it still calibrates:
 * VO2max moves slowly, and history often starts after the last race. */
const CALIBRATION_LATE_DAYS = 30;
/** Below this a "run" kilometre is walking or stopped. */
const MIN_RUN_SPEED = 2.0;
/** Above this a stretch is a GPS glitch, not a runner. */
const MAX_RUN_SPEED = 6.5;

// ---------------------------------------------------------------------------
// The race, from the plan
// ---------------------------------------------------------------------------

/** "3:12:00" -> 11520. */
function parseClock(text: string): number | null {
  const m = text.match(/(\d+):(\d{2}):(\d{2})/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

/** "4:33/km" -> 273 (per km), "7:20/mi" -> per km too. */
function parsePacePerKm(text: string): number | null {
  const m = text.match(/(\d+):(\d{2})\s*\/\s*(km|mi)/);
  if (!m) return null;
  const seconds = Number(m[1]) * 60 + Number(m[2]);
  return m[3] === "mi" ? seconds / 1.60934 : seconds;
}

function distanceFromName(name: string): number | null {
  if (/half|semi/i.test(name)) return HALF_MARATHON;
  if (/marathon/i.test(name)) return MARATHON;
  if (/\b10\s?k/i.test(name)) return 10000;
  if (/\b5\s?k/i.test(name)) return 5000;
  return null;
}

/** Share of threshold heart rate a race of this length is run at. */
function raceHrFraction(distanceMeters: number): number {
  if (distanceMeters >= MARATHON - 1000) return 0.87;
  if (distanceMeters >= HALF_MARATHON - 500) return 0.93;
  if (distanceMeters >= 10000) return 0.97;
  return 1.0;
}

/**
 * The race to predict: its distance, goal time and race heart rate, from
 * the plan. Null for anything that isn't a running race - a triathlon's
 * finish depends on far more than the runs.
 */
export function raceTarget(plan: TrainingPlan): RaceTarget | null {
  const event = plan.raceStrategy?.event;
  const distances = event?.distances;
  if (distances?.swim || distances?.bike) return null;

  let distanceMeters: number | null = null;
  if (distances?.run) {
    // Plans give it in km (42.195); accept metres too.
    distanceMeters = distances.run < 300 ? distances.run * 1000 : distances.run;
  } else {
    distanceMeters =
      distanceFromName(event?.type ?? "") ??
      distanceFromName(event?.name ?? "") ??
      distanceFromName(plan.meta?.event ?? "");
  }
  if (!distanceMeters) return null;

  const pacing = plan.raceStrategy?.pacing?.run;
  // goalTime isn't in the schema but the coach writes it next to the paces.
  const goalTime = (plan.zones?.run?.pace as { goalTime?: unknown } | undefined)?.goalTime;
  let goalSeconds = typeof goalTime === "string" ? parseClock(goalTime) : null;
  if (goalSeconds === null && pacing?.targetPace) {
    const pace = parsePacePerKm(pacing.targetPace);
    // A race pace is itself rounded to the second (4:33/km is a 3:12:00
    // marathon, not 3:11:59): the goal it implies, to the minute.
    if (pace) goalSeconds = Math.round((pace * distanceMeters) / 1000 / 60) * 60;
  }

  let raceHr: number | null = null;
  const hrRange = pacing?.targetHR?.match(/(\d{2,3})\s*[-–]\s*(\d{2,3})/);
  if (hrRange) {
    raceHr = (Number(hrRange[1]) + Number(hrRange[2])) / 2;
  } else if (pacing?.targetHR?.match(/^\s*\d{2,3}\b/)) {
    raceHr = parseInt(pacing.targetHR, 10);
  } else if (plan.zones?.run?.hr?.lthr) {
    raceHr = Math.round(plan.zones.run.hr.lthr * raceHrFraction(distanceMeters));
  }

  return { distanceMeters, goalSeconds, raceHr, lthr: plan.zones?.run?.hr?.lthr ?? null };
}

// ---------------------------------------------------------------------------
// What each run brings
// ---------------------------------------------------------------------------

interface Point {
  d: number;
  t: number;
  hr: number | null;
}

function points(series: ActivitySeries): Point[] {
  const { distance, time, heartrate } = series;
  if (!distance || !time) return [];
  const out: Point[] = [];
  for (let i = 0; i < distance.length; i++) {
    const d = distance[i];
    const t = time[i];
    if (d === null || t === null || d === undefined || t === undefined) continue;
    // Samples go forward; a step back is a device glitch.
    if (out.length > 0 && (d < out[out.length - 1].d || t <= out[out.length - 1].t)) continue;
    out.push({ d, t, hr: heartrate?.[i] ?? null });
  }
  return out;
}

/**
 * Seconds of the fastest stretch of `target` metres in the run, or null
 * when the run is shorter. Pauses don't count - the time samples skip them.
 */
export function fastestStretch(pts: Point[], target: number): number | null {
  return fastestEffort(pts, target)?.seconds ?? null;
}

/** fastestStretch, with the stretch's average heart rate when most of it has one. */
function fastestEffort(pts: Point[], target: number): Effort | null {
  let best: { seconds: number; from: number; to: number } | null = null;
  let i = 0;
  for (let j = 1; j < pts.length; j++) {
    // Tightest start that still covers the target.
    while (i + 1 < j && pts[j].d - pts[i + 1].d >= target) i++;
    const covered = pts[j].d - pts[i].d;
    if (covered < target) continue;
    const seconds = ((pts[j].t - pts[i].t) * target) / covered;
    if (!best || seconds < best.seconds) best = { seconds, from: i, to: j };
  }
  if (!best) return null;

  let hrSum = 0;
  let hrSeconds = 0;
  for (let k = best.from + 1; k <= best.to; k++) {
    const hr = pts[k].hr;
    if (hr !== null && hr > 0) {
      hrSum += hr * (pts[k].t - pts[k - 1].t);
      hrSeconds += pts[k].t - pts[k - 1].t;
    }
  }
  const span = pts[best.to].t - pts[best.from].t;
  const effort: Effort = { distanceMeters: target, seconds: best.seconds };
  if (hrSeconds >= span * 0.8) effort.hr = hrSum / hrSeconds;
  return effort;
}

/**
 * An all-out effort, race or not: 20 minutes or more, at the heart rate a
 * race of that length is run at (a touch under, for the warm-up and pacing).
 */
export function isAllOut(effort: Effort, lthr: number | null | undefined): boolean {
  if (!lthr || !effort.hr || effort.seconds < 20 * 60) return false;
  return effort.hr >= lthr * raceHrFraction(effort.distanceMeters) * 0.97;
}

/** Each full kilometre after the first (the warm-up), with its heart rate. */
export function kilometreSplits(pts: Point[]): Split[] {
  const out: Split[] = [];
  let km = 1;
  let start: Point | null = null;
  let hrSum = 0;
  let hrSeconds = 0;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const p = pts[i];
    if (prev.d < km * 1000) continue;
    if (!start) start = prev;
    if (p.hr !== null && p.hr > 0) {
      hrSum += p.hr * (p.t - prev.t);
      hrSeconds += p.t - prev.t;
    }
    if (p.d >= (km + 1) * 1000) {
      const seconds = p.t - start.t;
      const speed = (p.d - start.d) / seconds;
      // Most of the kilometre needs a heart rate, or it says nothing.
      if (hrSeconds >= seconds * 0.8 && speed >= MIN_RUN_SPEED && speed <= MAX_RUN_SPEED) {
        out.push({ speed, hr: hrSum / hrSeconds });
      }
      km = Math.floor(p.d / 1000);
      start = p;
      hrSum = 0;
      hrSeconds = 0;
    }
  }
  return out;
}

/**
 * The run's efforts and splits. With samples, that's its fastest stretch
 * over each standard distance; without (details not fetched yet), the run
 * as a whole is its one effort.
 */
export function summarizeRun(
  run: { id: number; date: string; distanceMeters: number; movingSeconds: number; race?: boolean },
  series: ActivitySeries | null
): RunSummary {
  const efforts: Effort[] = [];
  if (run.distanceMeters > 0 && run.movingSeconds > 0) {
    efforts.push({ distanceMeters: run.distanceMeters, seconds: run.movingSeconds });
  }
  const pts = series ? points(series) : [];
  for (const distanceMeters of EFFORT_DISTANCES) {
    const effort = fastestEffort(pts, distanceMeters);
    if (effort) efforts.push(effort);
  }
  return { ...run, efforts, splits: kilometreSplits(pts) };
}

// ---------------------------------------------------------------------------
// The models
// ---------------------------------------------------------------------------

/** Riegel: a time over one distance carried over to another. */
export function riegel(seconds: number, fromMeters: number, toMeters: number): number {
  return seconds * Math.pow(toMeters / fromMeters, RIEGEL_EXPONENT);
}

/**
 * Tanda (2011): marathon pace from the last 8 weeks of training alone -
 * weekly volume K (km) and average training pace P (s/km):
 * pace = 17.1 + 140·e^(-0.0053·K) + 0.55·P. It's what makes the prediction
 * honest about a thin base: a fast 10K says little about the last 10 km of
 * a marathon run on 40 km weeks.
 */
export function tandaMarathonSeconds(kmPerWeek: number, paceSecondsPerKm: number): number {
  const pace = 17.1 + 140 * Math.exp(-0.0053 * kmPerWeek) + 0.55 * paceSecondsPerKm;
  return (pace * MARATHON) / 1000;
}

/** Daniels & Gilbert: the VO2max a race result corresponds to. */
export function vdot(distanceMeters: number, seconds: number): number {
  const minutes = seconds / 60;
  const v = distanceMeters / minutes; // m/min
  const cost = -4.6 + 0.182258 * v + 0.000104 * v * v;
  const share =
    0.8 + 0.1894393 * Math.exp(-0.012778 * minutes) + 0.2989558 * Math.exp(-0.1932605 * minutes);
  return cost / share;
}

/** The finish time Daniels' tables give for a VO2max - vdot() solved for time. */
export function danielsSeconds(vo2max: number, distanceMeters: number): number {
  // vdot falls as the time grows: bisect between 10 m/s and 1 m/s.
  let fast = distanceMeters / 10;
  let slow = distanceMeters / 1;
  for (let i = 0; i < 60; i++) {
    const mid = (fast + slow) / 2;
    if (vdot(distanceMeters, mid) > vo2max) fast = mid;
    else slow = mid;
  }
  return (fast + slow) / 2;
}

/** Daniels' threshold pace (s/km): the speed that costs 88% of a VDOT. */
export function thresholdPace(vdotValue: number): number {
  const cost = 4.6 + 0.88 * vdotValue;
  const v = (-0.182258 + Math.sqrt(0.182258 ** 2 + 4 * 0.000104 * cost)) / (2 * 0.000104); // m/min
  return 60_000 / v;
}

/**
 * The threshold paces (s/km) the prediction supports. `proven` is what the
 * athlete has shown they can do: a recent effort, or a VO2max calibrated on a
 * race. `possible` is the fastest it allows, and counts Garmin's raw VO2max.
 * Training paces belong between the two. Volume is left out: it costs time in
 * a marathon, not at threshold. `possible` is null without a VO2max or a
 * recent race: the best effort may then be just an easy run, and says nothing
 * about losing form.
 */
export function thresholdRange(prediction: Prediction): {
  proven: number | null;
  possible: number | null;
} {
  const level = (e: Estimate): number | null =>
    e.kind === "effort"
      ? vdot(e.effort.distanceMeters, e.effort.seconds)
      : e.kind === "vo2max"
        ? (e.calibration?.used ?? e.vo2max)
        : null;
  const { estimates, used, raced } = prediction;
  const proven = estimates
    .filter((e) => e.kind === "effort" || (e.kind === "vo2max" && e.calibration))
    .map((e) => level(e)!);
  const best = estimates.find((e) => e.kind === used[0]);
  const top = best && (raced || estimates.some((e) => e.kind === "vo2max")) ? level(best) : null;
  return {
    proven: proven.length ? thresholdPace(Math.max(...proven)) : null,
    possible: top === null ? null : thresholdPace(Math.max(top, ...proven)),
  };
}

/** Whether the training paces follow the prediction (planMutations followForm)
 * - else the threshold pace is the athlete's to enter. */
export function formKnown(prediction: RacePrediction | null): boolean {
  if (!prediction) return false;
  const { proven, possible } = thresholdRange(prediction.current);
  return proven !== null || possible !== null;
}

/** Zones at race pace follow the goal; without a goal, everything follows form. */
export function isRaceZone(zone: string | number, target: RaceTarget | null): boolean {
  if (!target?.goalSeconds) return false;
  const code = String(zone);
  return (
    code === "RP" ||
    ((code === "M" || code === "AM") && Math.abs(target.distanceMeters - MARATHON) < 500)
  );
}

/** How far the threshold has moved a step's own pace bounds since they were
 * set (garminConnect.ts resolveTarget). */
export function thresholdDrift(plan: TrainingPlan, i: IntensityTarget): number {
  const now = plan.zones?.run?.pace?.thresholdPaceSeconds;
  return i.thresholdPaceSeconds && now ? now / i.thresholdPaceSeconds : 1;
}

/**
 * Whether a step's pace follows the goal rather than form: it names a race
 * zone, or no zone at all ("10K pace") and its own bounds are within 1% of
 * race pace.
 */
export function followsGoal(plan: TrainingPlan, i: IntensityTarget): boolean {
  const target = raceTarget(plan);
  if (!target?.goalSeconds || i.unit !== "pace_zone") return false;
  const code = i.description?.trim();
  const zone = plan.zones?.run?.pace?.zones?.find(
    (z) => String(z.zone) === code || z.name === code
  );
  if (zone) return isRaceZone(zone.zone, target);
  if (!i.valueLow || !i.valueHigh) return false;
  const middle = ((i.valueLow + i.valueHigh) / 2) * thresholdDrift(plan, i);
  return Math.abs((middle * target.distanceMeters) / 1000 / target.goalSeconds - 1) <= 0.01;
}

/**
 * Speed held at the race heart rate: a straight line through the recent
 * kilometres' speed vs heart rate, read at that heart rate. With too little
 * spread in heart rate for a line, the kilometres run close to it, averaged.
 */
export function speedAtHr(splits: Split[], hr: number): { speed: number; splits: number } | null {
  const near = splits.filter((s) => s.hr >= hr - 20 && s.hr <= hr + 8);
  if (near.length < 8) return null;

  const hrs = near.map((s) => s.hr);
  const spread = Math.max(...hrs) - Math.min(...hrs);
  if (spread >= 8) {
    const n = near.length;
    const mx = hrs.reduce((a, b) => a + b, 0) / n;
    const my = near.reduce((a, s) => a + s.speed, 0) / n;
    let sxy = 0;
    let sxx = 0;
    for (const s of near) {
      sxy += (s.hr - mx) * (s.speed - my);
      sxx += (s.hr - mx) ** 2;
    }
    const slope = sxy / sxx;
    // Faster at a higher heart rate, or the line is noise.
    if (slope > 0) {
      const speed = my + slope * (hr - mx);
      if (speed >= MIN_RUN_SPEED && speed <= MAX_RUN_SPEED) return { speed, splits: n };
    }
  }
  const close = near.filter((s) => Math.abs(s.hr - hr) <= 4);
  if (close.length < 5) return null;
  return { speed: close.reduce((a, s) => a + s.speed, 0) / close.length, splits: close.length };
}

// ---------------------------------------------------------------------------
// Putting it together
// ---------------------------------------------------------------------------

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * The prediction as it stood on `date`, from runs up to and including that
 * day. `runs` is every run known, in any order - the oldest also tells
 * volume how much history there is to average over.
 */
export function predictAt(
  date: string,
  target: RaceTarget,
  runs: RunSummary[],
  vo2max: Vo2maxReading[]
): Prediction {
  const D = target.distanceMeters;
  const recent = runs.filter((r) => r.date <= date && r.date > addDays(date, -WINDOW_DAYS));
  const estimates: Estimate[] = [];

  // 1. Best recent effort, carried over to race distance. Only stretches long
  // enough to say something about the race: Riegel from a 3K to a marathon
  // is wishful thinking.
  const minEffort = Math.max(3000, Math.min(10000, D / 4.5));
  let best: Estimate | null = null;
  for (const run of recent) {
    for (const effort of run.efforts) {
      if (effort.distanceMeters < minEffort) continue;
      if (effort.distanceMeters / effort.seconds > MAX_RUN_SPEED) continue;
      const seconds = riegel(effort.seconds, effort.distanceMeters, D);
      if (!best || seconds < best.seconds) {
        best = { kind: "effort", seconds, effort: { ...effort, date: run.date } };
      }
    }
  }
  if (best) estimates.push(best);

  // 2. Speed at race heart rate over the last 4 weeks.
  if (target.raceHr) {
    const splits = runs
      .filter((r) => r.date <= date && r.date > addDays(date, -HR_WINDOW_DAYS))
      .flatMap((r) => r.splits);
    const held = speedAtHr(splits, target.raceHr);
    if (held) {
      estimates.push({
        kind: "heartRate",
        seconds: D / held.speed,
        hr: target.raceHr,
        speed: held.speed,
        splits: held.splits,
      });
    }
  }

  // 3. Training volume (Tanda) - a marathon model, fitted on marathoners, so
  // the marathon only, and only with three weeks of history at least.
  const firstRun = runs.reduce<string | null>((m, r) => (!m || r.date < m ? r.date : m), null);
  if (D >= MARATHON - 1000 && firstRun) {
    const days = Math.min(WINDOW_DAYS, daysBetween(firstRun, date) + 1);
    const km = recent.reduce((s, r) => s + r.distanceMeters, 0) / 1000;
    const seconds = recent.reduce((s, r) => s + r.movingSeconds, 0);
    if (days >= 21 && km > 0) {
      const kmPerWeek = km / (days / 7);
      const pace = seconds / km;
      estimates.push({
        kind: "volume",
        seconds: riegel(tandaMarathonSeconds(kmPerWeek, pace), MARATHON, D),
        kmPerWeek,
        paceSecondsPerKm: pace,
      });
    }
  }

  // 4. Garmin's VO2max, through Daniels' tables - calibrated on the latest race.
  const reading = latestReading(vo2max, date, VO2MAX_MAX_AGE_DAYS);
  const calibration = reading ? calibrate(runs, vo2max, date, target.lthr) : null;
  if (reading) {
    const used = reading.value + (calibration?.offset ?? 0);
    estimates.push({
      kind: "vo2max",
      seconds: danielsSeconds(used, D),
      vo2max: reading.value,
      date: reading.date,
      ...(calibration && {
        calibration: { raceDate: calibration.raceDate, raceVdot: calibration.raceVdot, used },
      }),
    });
  }

  // A recent race Garmin's VO2max can't be checked against: trust the race.
  const raced =
    !calibration &&
    recent.some(
      (r) =>
        (r.race && r.distanceMeters >= minEffort) ||
        r.efforts.some((e) => e.distanceMeters >= minEffort && isAllOut(e, target.lthr))
    );
  return { date, ...combine(estimates, raced), estimates, ...(raced && { raced }) };
}

/** The oldest reading in the `days` after `from`, and no later than `until`. */
function firstReadingAfter(
  readings: Vo2maxReading[],
  from: string,
  until: string,
  days: number
): Vo2maxReading | null {
  return readings
    .filter((v) => v.date > from && v.date <= until && v.date <= addDays(from, days))
    .reduce<Vo2maxReading | null>((m, v) => (!m || v.date < m.date ? v : m), null);
}

/** The newest reading in the `maxAgeDays` up to `date`. */
function latestReading(
  readings: Vo2maxReading[],
  date: string,
  maxAgeDays: number
): Vo2maxReading | null {
  return readings
    .filter((v) => v.date <= date && v.date > addDays(date, -maxAgeDays))
    .reduce<Vo2maxReading | null>((m, v) => (!m || v.date > m.date ? v : m), null);
}

/**
 * What a run is worth as a race result: the whole run when it was a race,
 * else its best all-out stretch (isAllOut), else nothing. As a VDOT.
 */
function raceVdot(run: RunSummary, lthr: number | null | undefined): number | null {
  if (run.race && run.distanceMeters >= 3000 && run.movingSeconds > 0) {
    return vdot(run.distanceMeters, run.movingSeconds);
  }
  const allOut = run.efforts
    .filter((e) => e.distanceMeters >= 3000 && isAllOut(e, lthr))
    .map((e) => vdot(e.distanceMeters, e.seconds));
  return allOut.length ? Math.max(...allOut) : null;
}

/**
 * Daniels' tables want a VDOT - the VO2max a race result is worth, economy
 * and endurance included - and Garmin's VO2max usually sits above it. The
 * gap on the athlete's latest race or all-out effort (3 km or more, with a
 * Garmin reading in the two weeks before it, or else the month after) is theirs: it's carried over to
 * later readings.
 */
export function calibrate(
  runs: RunSummary[],
  readings: Vo2maxReading[],
  date: string,
  lthr?: number | null
): { raceDate: string; raceVdot: number; offset: number } | null {
  const candidates = runs
    .filter((r) => r.date <= date)
    .sort((a, b) => b.date.localeCompare(a.date));
  for (const run of candidates) {
    const value = raceVdot(run, lthr);
    if (value === null) continue;
    const reading =
      latestReading(readings, run.date, VO2MAX_MAX_AGE_DAYS) ??
      firstReadingAfter(readings, run.date, date, CALIBRATION_LATE_DAYS);
    if (!reading) continue;
    return { raceDate: run.date, raceVdot: value, offset: value - reading.value };
  }
  return null;
}

/**
 * One finish time from the estimates. Effort and VO2max each say "you can
 * at least run this" - training runs are rarely all-out - so the faster of
 * the two is the athlete's level; averaging them with slower ones only drags
 * it down. A recent race beats both: it's the reference every coach uses,
 * and Garmin's VO2max tends to run optimistic - so with one, VO2max is left
 * out and the best effort (the race or faster) is the level. Speed at race heart rate stands in when neither exists. For a
 * marathon, a thin training volume costs time (Vickers & Vertosick 2016,
 * Tanda 2011): the volume model pulls the prediction halfway towards it
 * when it's slower, never faster.
 */
export function combine(
  estimates: Estimate[],
  raced = false
): Pick<Prediction, "seconds" | "used"> {
  const of = (kind: Estimate["kind"]) => estimates.find((e) => e.kind === kind);
  const level =
    [of("effort"), raced ? undefined : of("vo2max")]
      .filter((e) => e !== undefined)
      .sort((a, b) => a.seconds - b.seconds)[0] ?? of("heartRate");
  if (!level) return { seconds: null, used: [] };

  const volume = of("volume");
  if (volume && volume.seconds > level.seconds) {
    return { seconds: (level.seconds + volume.seconds) / 2, used: [level.kind, "volume"] };
  }
  return { seconds: level.seconds, used: [level.kind] };
}

/**
 * A goal worth offering when the prediction beats the current one by 1% or
 * more: the predicted time rounded up, to the minute from a half marathon,
 * to 10 s below. Null otherwise - behind the goal, there's still training to
 * do, and the athlete can lower it themselves.
 */
export function suggestedGoal(target: RaceTarget, seconds: number | null): number | null {
  if (seconds === null || target.goalSeconds === null) return null;
  const step = target.distanceMeters >= 21000 ? 60 : 10;
  const goal = Math.ceil(seconds / step) * step;
  return goal <= target.goalSeconds * 0.99 ? goal : null;
}

/**
 * The prediction today and one point a week before it, back to 8 weeks
 * before the plan started (or three weeks after the first run, whichever is
 * later). Stops at race day once it's past.
 */
export function racePrediction(
  target: RaceTarget,
  runs: RunSummary[],
  vo2max: Vo2maxReading[],
  today: string,
  planStartDate: string,
  eventDate: string
): RacePrediction {
  const end = eventDate && eventDate < today ? eventDate : today;
  const current = predictAt(end, target, runs, vo2max);

  const firstRun = runs.reduce<string | null>((m, r) => (!m || r.date < m ? r.date : m), null);
  const starts = [addDays(planStartDate || end, -WINDOW_DAYS)];
  if (firstRun) starts.push(addDays(firstRun, 21));
  const start = starts.sort()[starts.length - 1];

  const history: { date: string; seconds: number }[] = [];
  if (current.seconds !== null) history.push({ date: end, seconds: current.seconds });
  for (let date = addDays(end, -7); date >= start; date = addDays(date, -7)) {
    const p = predictAt(date, target, runs, vo2max);
    if (p.seconds !== null) history.unshift({ date, seconds: p.seconds });
  }
  return { target, current, history };
}
