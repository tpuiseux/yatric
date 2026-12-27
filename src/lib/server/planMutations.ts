import type {
  TrainingPlan,
  Workout,
  AthleteZones,
  UnitPreferences,
  IntensityTarget,
  PaceZones,
} from "../../schema/training-plan.js";
import { isRestPlaceholder } from "../utils.js";
import {
  followsGoal,
  isRaceZone,
  raceTarget,
  thresholdDrift,
  thresholdRange,
  type Prediction,
  type RaceTarget,
} from "../racePrediction.js";
import { paceToSeconds, recalculateRunPaceZones, secondsToPace } from "../settings.js";
import { ValidationError } from "./validation.js";

/**
 * Direct, immediate mutations on a plan object. The DB row is the single
 * source of truth, so each mutation just edits the plan in place and the
 * caller persists it immediately via savePlanForUser.
 */

/** A session placed on a rest day replaces the day's "Rest" placeholder. */
function placeOnDay(workouts: Workout[], workout: Workout): Workout[] {
  const kept = workout.sport === "rest" ? workouts : workouts.filter((w) => !isRestPlaceholder(w));
  kept.push(workout);
  return kept;
}

class WorkoutNotFoundError extends Error {
  constructor(workoutId: string) {
    super(`Workout ${workoutId} not found in this plan`);
  }
}

function findWorkout(
  plan: TrainingPlan,
  workoutId: string
): { workout: Workout; workouts: Workout[]; index: number } | null {
  for (const week of plan.weeks ?? []) {
    for (const day of week.days ?? []) {
      const index = (day.workouts ?? []).findIndex((w) => w.id === workoutId);
      if (index !== -1) {
        return { workout: day.workouts[index], workouts: day.workouts, index };
      }
    }
  }
  return null;
}

export function toggleWorkoutComplete(plan: TrainingPlan, workoutId: string): TrainingPlan {
  const found = findWorkout(plan, workoutId);
  if (!found) throw new WorkoutNotFoundError(workoutId);

  found.workout.completed = !found.workout.completed;
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}

/** Idempotent counterpart to toggleWorkoutComplete, for callers that know the
 * state they want (e.g. logging feedback implies the workout was done). */
export function setWorkoutCompleted(
  plan: TrainingPlan,
  workoutId: string,
  completed: boolean
): TrainingPlan {
  const found = findWorkout(plan, workoutId);
  if (!found) throw new WorkoutNotFoundError(workoutId);
  if (found.workout.completed === completed) return plan;

  found.workout.completed = completed;
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}

export function moveWorkout(plan: TrainingPlan, workoutId: string, newDate: string): TrainingPlan {
  const found = findWorkout(plan, workoutId);
  if (!found) throw new WorkoutNotFoundError(workoutId);

  const targetDay = (plan.weeks ?? [])
    .flatMap((week) => week.days ?? [])
    .find((day) => day.date === newDate);
  if (!targetDay) {
    throw new Error(`No day with date ${newDate} exists in this plan`);
  }

  found.workouts.splice(found.index, 1);
  targetDay.workouts = placeOnDay(targetDay.workouts ?? [], found.workout);
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}

export function editWorkout(
  plan: TrainingPlan,
  workoutId: string,
  updates: Partial<Workout>
): TrainingPlan {
  const found = findWorkout(plan, workoutId);
  if (!found) throw new WorkoutNotFoundError(workoutId);

  // Routes validate updates with parseWorkoutUpdates first (validation.ts);
  // identity fields are dropped here too, so no caller can ever repoint a
  // workout's id (duplicates break findWorkout) or bypass toggle-complete.
  const { id: _id, completed: _completed, ...safeUpdates } = updates;
  Object.assign(found.workout, safeUpdates);
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}

export function deleteWorkout(plan: TrainingPlan, workoutId: string): TrainingPlan {
  const found = findWorkout(plan, workoutId);
  if (!found) throw new WorkoutNotFoundError(workoutId);

  found.workouts.splice(found.index, 1);
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}

export function addWorkout(plan: TrainingPlan, date: string, workout: Workout): TrainingPlan {
  const targetDay = (plan.weeks ?? [])
    .flatMap((week) => week.days ?? [])
    .find((day) => day.date === date);
  if (!targetDay) {
    throw new Error(`No day with date ${date} exists in this plan`);
  }

  targetDay.workouts = placeOnDay(targetDay.workouts ?? [], workout);
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}

/**
 * Full replace of zones/preferences, not a deep merge - the client (Settings
 * UI) always holds a complete Settings copy derived from the current plan.
 * Run paces are the exception: race pace comes from the goal and the others
 * from form, so of those only the threshold pace is read, and only when no
 * prediction drives it (`formDriven`).
 */
export function updatePlanSettings(
  plan: TrainingPlan,
  update: { preferences: UnitPreferences; zones: AthleteZones },
  formDriven: boolean
): TrainingPlan {
  const pace = plan.zones?.run?.pace;
  const typed = update.zones.run?.pace?.thresholdPace;
  plan.preferences = update.preferences;
  plan.zones = update.zones;
  if (pace) {
    plan.zones.run = { ...plan.zones.run, pace };
    const ratio = typed ? paceToSeconds(typed) / paceToSeconds(pace.thresholdPace) : 1;
    if (!formDriven && ratio !== 1) {
      const to = Math.round(pace.thresholdPaceSeconds * ratio);
      // 2:00-15:00/km: anything else is a typo, and would wreck every pace.
      if (!(to >= 120 && to <= 900)) throw new ValidationError("Threshold pace is out of range");
      moveThreshold(plan, pace, to);
    }
  } else if (typed && plan.zones.run?.pace) {
    // First paces of a plan that had none: standard zones around the threshold.
    plan.zones.run.pace.zones = recalculateRunPaceZones(typed).map((z) => ({
      ...z,
      zone: String(z.zone),
      paceSeconds: paceToSeconds(z.pace),
    }));
  }
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}

/** "5:41/km" scaled by `ratio`, keeping its unit. */
function scaledPace(pace: string | undefined, ratio: number): string | undefined {
  if (!pace || !(paceToSeconds(pace) > 0)) return pace;
  return secondsToPace(Math.round(paceToSeconds(pace) * ratio)) + (pace.match(/\/.*$/)?.[0] ?? "");
}

function scaleZone(z: PaceZones["zones"][number], ratio: number): void {
  z.pace = scaledPace(z.pace, ratio) ?? z.pace;
  z.paceSeconds = paceToSeconds(z.pace);
  z.low = scaledPace(z.low, ratio);
  z.high = scaledPace(z.high, ratio);
}

/** Steps still to run at race pace that name no zone, so carry their own bounds. */
function racePaceSteps(plan: TrainingPlan): IntensityTarget[] {
  const zones = plan.zones?.run?.pace?.zones ?? [];
  const named = new Set(zones.flatMap((z) => [String(z.zone), z.name]));
  return (plan.weeks ?? [])
    .flatMap((w) => w.days)
    .flatMap((d) => d.workouts)
    .flatMap(({ completed, structure }) => {
      if (completed || !structure) return [];
      const { warmup = [], main, cooldown = [] } = structure;
      const steps = main.flatMap((item) => ("repeats" in item ? item.steps : [item]));
      return [...warmup, ...steps, ...cooldown].map((step) => step.intensity);
    })
    .filter((i) => !named.has(i.description?.trim() ?? "") && followsGoal(plan, i));
}

/** A pace in a session's text: "4:17/km", or either end of "5:28-5:55/km". */
const PACE_IN_TEXT = /\d{1,2}:\d{2}(?=(?:\s*[-–]\s*\d{1,2}:\d{2})?\s*\/\s*(km|mi)\b)/g;

/**
 * Scales the paces written in the sessions still to run, by one ratio for
 * race pace (within 1% of it, in s/km) and another for the rest. A pace that
 * is exactly a training zone's counts as training, however close to race pace.
 */
function scaleWrittenPaces(
  plan: TrainingPlan,
  target: RaceTarget | null,
  ratios: { race: number; training: number }
): void {
  const racePace = target?.goalSeconds ? (target.goalSeconds / target.distanceMeters) * 1000 : null;
  const clock = (pace: string) => secondsToPace(paceToSeconds(pace));
  const zones = plan.zones?.run?.pace?.zones ?? [];
  const race = new Set(zones.filter((z) => isRaceZone(z.zone, target)).map((z) => clock(z.pace)));
  const training = new Set(
    zones.filter((z) => !isRaceZone(z.zone, target)).map((z) => clock(z.pace))
  );
  const rewrite = (text: string) =>
    text.replace(PACE_IN_TEXT, (written: string, unit: string) => {
      const perKm = paceToSeconds(written) / (unit === "mi" ? 1.60934 : 1);
      const atRacePace =
        racePace !== null &&
        Math.abs(perKm / racePace - 1) <= 0.01 &&
        (race.has(written) || !training.has(written));
      const ratio = atRacePace ? ratios.race : ratios.training;
      return ratio === 1 ? written : secondsToPace(Math.round(paceToSeconds(written) * ratio));
    });
  for (const workout of (plan.weeks ?? []).flatMap((w) => w.days).flatMap((d) => d.workouts)) {
    if (workout.completed) continue;
    // Race day's splits hang on the goal, not on form.
    if (ratios.race === 1 && (workout.type === "race" || workout.sport === "race")) continue;
    if (workout.description) workout.description = rewrite(workout.description);
    if (workout.humanReadable) workout.humanReadable = rewrite(workout.humanReadable);
  }
}

/**
 * A new goal finish time. Only race pace follows it - the race-pace zone, and
 * the steps and written paces still to run at it. Easy, threshold and interval paces
 * come from current fitness, which a goal doesn't change (moveThreshold).
 */
export function setGoalTime(plan: TrainingPlan, goalSeconds: number): TrainingPlan {
  const target = raceTarget(plan);
  if (!target) throw new ValidationError("This plan has no running race to set a goal for");
  const goal = Math.round(goalSeconds);
  const speed = target.distanceMeters / goal;
  // 1.5-7 m/s: slower than a brisk walk or faster than the world record is a typo.
  if (!Number.isFinite(goal) || speed < 1.5 || speed > 7) {
    throw new ValidationError("Goal time is out of range for this distance");
  }

  const pace = plan.zones?.run?.pace;
  if (pace && target.goalSeconds) {
    const ratio = goal / target.goalSeconds;
    for (const i of racePaceSteps(plan)) {
      i.valueLow = Math.round(i.valueLow! * ratio);
      i.valueHigh = Math.round(i.valueHigh! * ratio);
    }
    scaleWrittenPaces(plan, target, { race: ratio, training: 1 });
    for (const z of pace.zones ?? []) {
      if (isRaceZone(z.zone, target)) scaleZone(z, ratio);
    }
  }

  // h:mm:ss always - raceTarget reads goalTime with three fields.
  const two = (n: number) => String(n).padStart(2, "0");
  const clock = `${Math.floor(goal / 3600)}:${two(Math.floor((goal % 3600) / 60))}:${two(goal % 60)}`;
  if (pace) (pace as unknown as Record<string, unknown>).goalTime = clock;
  alignRacePace(plan);

  const run = plan.raceStrategy?.pacing?.run;
  if (run) {
    const perMile = /\/\s*mi/.test(run.targetPace ?? "");
    const perUnit = (goal / target.distanceMeters) * (perMile ? 1609.34 : 1000);
    run.targetPace = `${secondsToPace(Math.round(perUnit))}/${perMile ? "mi" : "km"}`;
  }
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}

/**
 * Puts the race-pace zone on the goal, when edits from before Settings made
 * zones read-only have pulled it away. Returns whether the plan changed.
 */
export function alignRacePace(plan: TrainingPlan): boolean {
  const target = raceTarget(plan);
  if (!target?.goalSeconds) return false;
  let changed = false;
  for (const z of plan.zones?.run?.pace?.zones ?? []) {
    if (!isRaceZone(z.zone, target)) continue;
    const unit = /\/\s*mi/.test(z.pace) ? 1609.34 : 1000;
    const ratio = ((target.goalSeconds / target.distanceMeters) * unit) / paceToSeconds(z.pace);
    if (!Number.isFinite(ratio) || Math.abs(ratio - 1) <= 0.01) continue;
    scaleZone(z, ratio);
    changed = true;
  }
  if (changed) plan.meta.updatedAt = new Date().toISOString();
  return changed;
}

/**
 * Moves the threshold pace to `to` (s/km), and with it every training zone
 * and step, and the paces written in the sessions to come. Race pace stays:
 * it follows the goal (setGoalTime).
 */
function moveThreshold(plan: TrainingPlan, pace: PaceZones, to: number): void {
  const target = raceTarget(plan);
  const ratio = to / pace.thresholdPaceSeconds;
  // Bounds tied to the threshold would move with it: set them against the new one.
  for (const i of racePaceSteps(plan)) {
    if (!i.thresholdPaceSeconds) continue;
    const moved = thresholdDrift(plan, i);
    i.valueLow = Math.round(i.valueLow! * moved);
    i.valueHigh = Math.round(i.valueHigh! * moved);
    i.thresholdPaceSeconds = to;
  }
  scaleWrittenPaces(plan, target, { race: 1, training: ratio });
  pace.thresholdPace = scaledPace(pace.thresholdPace, ratio) ?? pace.thresholdPace;
  pace.thresholdPaceSeconds = to;
  for (const z of pace.zones ?? []) {
    if (!isRaceZone(z.zone, target)) scaleZone(z, ratio);
  }
}

/** Paces follow form by at most this much at a time, and once a week: form
 * moves slowly, and paces that jump are how runners get hurt. */
const MAX_FOLLOW = 0.03;
const FOLLOW_EVERY_DAYS = 7;
/** Closer than this, the plan's threshold pace already fits. */
const FOLLOW_MIN = 0.01;

/**
 * Moves the training paces to the form the race prediction sees
 * (moveThreshold). A threshold the prediction already supports is left alone.
 * Returns whether the plan changed.
 */
export function followForm(plan: TrainingPlan, prediction: Prediction, today: string): boolean {
  const pace = plan.zones?.run?.pace;
  const from = pace?.thresholdPaceSeconds;
  if (!pace || !from || (plan.meta.eventDate ?? "") < today) return false;

  // A new plan's paces were just set by the coach: they get a week too.
  const last = pace.followed?.date ?? plan.meta.createdAt?.slice(0, 10);
  if (last && Date.parse(today) - Date.parse(last) < FOLLOW_EVERY_DAYS * 86_400_000) return false;

  const { proven, possible } = thresholdRange(prediction);
  const wanted =
    proven !== null && proven < from
      ? proven
      : possible !== null && possible > from
        ? possible
        : from;
  if (Math.abs(wanted / from - 1) < FOLLOW_MIN) return false;
  const to = Math.round(
    Math.min(Math.max(wanted, from * (1 - MAX_FOLLOW)), from * (1 + MAX_FOLLOW))
  );
  moveThreshold(plan, pace, to);
  pace.followed = { date: today, from, to };
  plan.meta.updatedAt = new Date().toISOString();
  return true;
}
