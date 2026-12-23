import type {
  TrainingPlan,
  Workout,
  AthleteZones,
  UnitPreferences,
} from "../../schema/training-plan.js";
import { isRestPlaceholder } from "../utils.js";
import { raceTarget } from "../racePrediction.js";
import { paceToSeconds, secondsToPace } from "../settings.js";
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
 * UI) always holds a complete Settings copy derived from the current plan,
 * so it can round-trip a complete AthleteZones/UnitPreferences back rather
 * than requiring partial-merge logic here.
 */
export function updatePlanSettings(
  plan: TrainingPlan,
  update: { preferences: UnitPreferences; zones: AthleteZones }
): TrainingPlan {
  plan.preferences = update.preferences;
  // Settings only edit the zones themselves. What the coach wrote beside
  // the run paces - the goal time the race prediction reads, its reasoning -
  // stays.
  const oldPace = plan.zones?.run?.pace as unknown as Record<string, unknown> | undefined;
  const newPace = update.zones.run?.pace as unknown as Record<string, unknown> | undefined;
  if (oldPace && newPace) {
    for (const [key, value] of Object.entries(oldPace)) {
      if (!(key in newPace)) newPace[key] = value;
    }
  }
  plan.zones = update.zones;
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}

/** "5:41/km" scaled by `ratio`, keeping its unit. */
function scaledPace(pace: string | undefined, ratio: number): string | undefined {
  if (!pace || !(paceToSeconds(pace) > 0)) return pace;
  return secondsToPace(Math.round(paceToSeconds(pace) * ratio)) + (pace.match(/\/.*$/)?.[0] ?? "");
}

/**
 * Steps at race pace that name no zone ("10K pace") carry their own bounds:
 * those within 1% of the old race pace move with the goal.
 */
function scaleRacePaceSteps(plan: TrainingPlan, racePace: number, ratio: number): void {
  const pace = plan.zones?.run?.pace;
  const named = new Set((pace?.zones ?? []).flatMap((z) => [String(z.zone), z.name]));
  for (const workout of (plan.weeks ?? []).flatMap((w) => w.days).flatMap((d) => d.workouts)) {
    if (workout.completed || !workout.structure) continue;
    const { warmup = [], main, cooldown = [] } = workout.structure;
    const steps = main.flatMap((item) => ("repeats" in item ? item.steps : [item]));
    for (const { intensity: i } of [...warmup, ...steps, ...cooldown]) {
      if (i.unit !== "pace_zone" || !i.valueLow || !i.valueHigh) continue;
      if (named.has(i.description?.trim() ?? "")) continue;
      // Bounds set against an older threshold move with it (garminConnect.ts).
      const moved =
        i.thresholdPaceSeconds && pace?.thresholdPaceSeconds
          ? pace.thresholdPaceSeconds / i.thresholdPaceSeconds
          : 1;
      const middle = ((i.valueLow + i.valueHigh) / 2) * moved;
      if (Math.abs(middle / racePace - 1) > 0.01) continue;
      i.valueLow = Math.round(i.valueLow * ratio);
      i.valueHigh = Math.round(i.valueHigh * ratio);
    }
  }
}

/**
 * A new goal finish time. Only race pace follows it - the race-pace zone and
 * the steps still to run at that pace. Easy, threshold and interval paces
 * come from current fitness, which a goal doesn't change (Settings'
 * "Recalculate" moves those, with the threshold pace).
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
    scaleRacePaceSteps(plan, (target.goalSeconds / target.distanceMeters) * 1000, ratio);
    const marathon = Math.abs(target.distanceMeters - 42195) < 500;
    for (const z of pace.zones ?? []) {
      const code = String(z.zone);
      if (code !== "RP" && code !== "AM" && !(code === "M" && marathon)) continue;
      z.pace = scaledPace(z.pace, ratio) ?? z.pace;
      z.paceSeconds = paceToSeconds(z.pace);
      z.low = scaledPace(z.low, ratio);
      z.high = scaledPace(z.high, ratio);
    }
  }

  // h:mm:ss always - raceTarget reads goalTime with three fields.
  const two = (n: number) => String(n).padStart(2, "0");
  const clock = `${Math.floor(goal / 3600)}:${two(Math.floor((goal % 3600) / 60))}:${two(goal % 60)}`;
  if (pace) (pace as unknown as Record<string, unknown>).goalTime = clock;

  const run = plan.raceStrategy?.pacing?.run;
  if (run) {
    const perMile = /\/\s*mi/.test(run.targetPace ?? "");
    const perUnit = (goal / target.distanceMeters) * (perMile ? 1609.34 : 1000);
    run.targetPace = `${secondsToPace(Math.round(perUnit))}/${perMile ? "mi" : "km"}`;
  }
  plan.meta.updatedAt = new Date().toISOString();
  return plan;
}
