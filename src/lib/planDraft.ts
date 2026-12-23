/**
 * A training plan being made online: the athlete's answers to the "Create a
 * plan" form, the coach's assessment for them to confirm, then the plan as
 * the coach writes it week by week. Shared by the server
 * (lib/server/planBuilder/) and the pages under routes/plans/new.
 */

import type {
  AthleteAssessment,
  AthleteZones,
  RaceStrategy,
  TrainingPhase,
  TrainingWeek,
} from "../schema/training-plan.js";

export const RACE_DISTANCES = {
  "5k": { label: "5 km", km: 5 },
  "10k": { label: "10 km", km: 10 },
  half: { label: "Half marathon", km: 21.0975 },
  marathon: { label: "Marathon", km: 42.195 },
} as const;

/** Swim, bike and run, in km. */
export const TRI_DISTANCES = {
  sprint: { label: "Sprint triathlon", swim: 0.75, bike: 20, run: 5 },
  olympic: { label: "Olympic triathlon", swim: 1.5, bike: 40, run: 10 },
  "70.3": { label: "Half-distance triathlon (70.3)", swim: 1.9, bike: 90, run: 21.1 },
  ironman: { label: "Full-distance triathlon (Ironman)", swim: 3.8, bike: 180, run: 42.2 },
} as const;

export type RaceDistanceKey = keyof typeof RACE_DISTANCES | keyof typeof TRI_DISTANCES | "other";

export const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface PlanForm {
  /** Drafts made before triathlon have none: running. */
  sport: "run" | "triathlon" | "snow-triathlon";
  raceName: string;
  raceDate: string;
  distance: RaceDistanceKey;
  /** Only for distance "other". */
  distanceKm: number | null;
  /** "trail" adds elevation to think about. */
  terrain: "road" | "trail";
  elevationGainM: number | null;
  /** "h:mm:ss", or empty: the coach suggests one. */
  goalTime: string;
  /** Monday of the first week. */
  startDate: string;
  availableDays: Weekday[];
  longRunDay: Weekday;
  runsPerWeek: number;
  currentWeeklyKm: number;
  longestRecentRunKm: number;
  yearsRunning: number;
  recentRaces: string;
  maxHr: number | null;
  restingHr: number | null;
  injuries: string;
  otherSports: string;
  strength: boolean;
  units: "kilometers" | "miles";
  language: "en" | "fr";
  notes: string;
  // Triathlons only (null or empty otherwise).
  swimKmPerWeek: number | null;
  bikeHoursPerWeek: number | null;
  ftp: number | null;
  /** Snow triathlon: run, bike then ski touring, in km - no standard distances. The ski
   * leg's climbing goes in elevationGainM. */
  legsKm: { run: number; bike: number; ski: number } | null;
  skiHoursPerWeek: number | null;
  /** Critical swim speed per 100 m, "1:50", or empty. */
  css: string;
  longRideDay: Weekday;
}

/** What the coach makes of the athlete before writing anything. */
export interface PlanAssessment {
  /** For the athlete: their level, the goal, the plan's outline - in their language. */
  message: string;
  goalTime: string;
  assessment: AthleteAssessment;
  zones: AthleteZones;
  phases: TrainingPhase[];
}

export type DraftStatus =
  | "assessing"
  | "awaiting_confirmation"
  | "generating"
  | "ready"
  | "failed"
  | "adopted";

export interface DraftView {
  id: number;
  status: DraftStatus;
  form: PlanForm;
  assessment: PlanAssessment | null;
  totalWeeks: number;
  /** Weeks written so far (all of them once ready). */
  weeks: TrainingWeek[];
  error: string | null;
  /** The plan's id once adopted. */
  planId: string | null;
  /** The coach is working on it right now. */
  running: boolean;
}

/** The race's distances in km: each leg's for a triathlon, else the run's. */
export function raceDistances(form: PlanForm): NonNullable<RaceStrategy["event"]["distances"]> {
  if (form.sport === "snow-triathlon") return { ...form.legsKm! };
  if (form.sport === "triathlon") {
    const { swim, bike, run } = TRI_DISTANCES[form.distance as keyof typeof TRI_DISTANCES];
    return { swim, bike, run };
  }
  if (form.distance === "other") return { run: form.distanceKm! };
  return { run: RACE_DISTANCES[form.distance as keyof typeof RACE_DISTANCES].km };
}

export const MIN_WEEKS = 3;
/** Km a long run gains per week on average, lighter weeks included. */
const LONG_RUN_GAIN_KM = 2;

/**
 * Weeks it takes to be ready for the race's running. Long runs top out around
 * two thirds of it, 24 km at least for a marathon and beyond; the last two
 * weeks are the taper.
 */
export function weeksNeeded(form: PlanForm): number {
  const longRun = Math.min(24, (raceDistances(form).run ?? 0) * 0.66);
  const missing = longRun - form.longestRecentRunKm;
  return missing > 0 ? Math.max(MIN_WEEKS, Math.ceil(missing / LONG_RUN_GAIN_KM) + 2) : MIN_WEEKS;
}
