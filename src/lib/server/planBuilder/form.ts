import {
  MIN_WEEKS,
  RACE_DISTANCES,
  TRI_DISTANCES,
  WEEKDAYS,
  weeksNeeded,
  type PlanForm,
  type RaceDistanceKey,
  type Weekday,
} from "../../planDraft.js";
import { isIsoDate, ValidationError } from "../validation.js";

/** The "Create a plan" form, validated, and the weeks it makes room for. */

export const MAX_WEEKS = 30;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 2000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function num(value: unknown, min: number, max: number, name: string): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) {
    throw new ValidationError(`${name} must be between ${min} and ${max}`);
  }
  return n;
}

function optionalNum(value: unknown, min: number, max: number, name: string): number | null {
  if (value === null || value === undefined || value === "") return null;
  return num(value, min, max, name);
}

export function dayOfWeek(date: string): Weekday {
  // getUTCDay: 0 = Sunday.
  return WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7];
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The Monday on or after a date. */
export function nextMonday(date: string): string {
  const offset = (7 - WEEKDAYS.indexOf(dayOfWeek(date))) % 7;
  return addDays(date, offset);
}

export function parsePlanForm(input: unknown, today: string): PlanForm {
  if (!isPlainObject(input)) throw new ValidationError("The form is empty");

  const raceName = text(input.raceName, 120);
  if (!raceName) throw new ValidationError("Give the race a name");
  if (!isIsoDate(input.raceDate)) throw new ValidationError("Race date is missing");
  const raceDate = input.raceDate;

  const sport =
    input.sport === "triathlon" || input.sport === "snow-triathlon" ? input.sport : "run";
  const tri = sport === "triathlon";
  const snow = sport === "snow-triathlon";
  const distance = (snow ? "other" : input.distance) as RaceDistanceKey;
  const known = tri
    ? distance in TRI_DISTANCES
    : distance in RACE_DISTANCES || distance === "other";
  if (!known) throw new ValidationError("Pick the race distance");
  const legs = isPlainObject(input.legsKm) ? input.legsKm : {};
  const legsKm = snow
    ? {
        run: num(legs.run, 1, 60, "Run leg"),
        bike: num(legs.bike, 1, 150, "Bike leg"),
        ski: num(legs.ski, 1, 60, "Ski leg"),
      }
    : null;
  const distanceKm =
    distance === "other" && !snow ? num(input.distanceKm, 1, 400, "Distance") : null;

  const goalTime = text(input.goalTime, 20);
  if (goalTime && !/^\d{1,2}:\d{2}(:\d{2})?$/.test(goalTime)) {
    throw new ValidationError("Goal time looks like 3:15:00 or 45:30");
  }

  if (!isIsoDate(input.startDate)) throw new ValidationError("Start date is missing");
  const startDate = input.startDate;
  if (dayOfWeek(startDate) !== "monday") throw new ValidationError("The plan starts on a Monday");
  if (startDate < addDays(today, -6)) throw new ValidationError("The start date is in the past");
  if (raceDate <= startDate) throw new ValidationError("The race is before the plan starts");
  const weeks = totalWeeks(startDate, raceDate);
  if (weeks < MIN_WEEKS || weeks > MAX_WEEKS) {
    throw new ValidationError(
      `A plan runs ${MIN_WEEKS} to ${MAX_WEEKS} weeks (this one: ${weeks})`
    );
  }

  const availableDays = Array.isArray(input.availableDays)
    ? WEEKDAYS.filter((d) => (input.availableDays as unknown[]).includes(d))
    : [];
  if (availableDays.length < 2) throw new ValidationError("Pick at least two days you can train");
  const longRunDay = WEEKDAYS.includes(input.longRunDay as Weekday)
    ? (input.longRunDay as Weekday)
    : availableDays[availableDays.length - 1];
  const longRideDay = WEEKDAYS.includes(input.longRideDay as Weekday)
    ? (input.longRideDay as Weekday)
    : "saturday";
  if (!availableDays.includes(longRunDay)) {
    throw new ValidationError("The long run is on a day you can't train");
  }
  if (sport !== "run" && !availableDays.includes(longRideDay)) {
    throw new ValidationError("The long ride is on a day you can't train");
  }
  const runsPerWeek = num(input.runsPerWeek, 2, 7, "Runs per week");
  if (runsPerWeek > availableDays.length) {
    throw new ValidationError(
      `${runsPerWeek} runs per week don't fit in ${availableDays.length} training days`
    );
  }
  const css = tri ? text(input.css, 10) : "";
  if (css && !/^\d:\d{2}$/.test(css)) {
    throw new ValidationError("CSS looks like 1:50 (per 100 m)");
  }

  const form: PlanForm = {
    sport,
    raceName,
    raceDate,
    distance,
    distanceKm,
    terrain: sport === "run" && input.terrain === "trail" ? "trail" : "road",
    elevationGainM: optionalNum(input.elevationGainM, 0, 20000, "Elevation gain"),
    goalTime,
    startDate,
    availableDays,
    longRunDay,
    runsPerWeek,
    currentWeeklyKm: num(input.currentWeeklyKm, 0, 300, "Weekly distance"),
    longestRecentRunKm: num(input.longestRecentRunKm, 0, 150, "Longest recent run"),
    yearsRunning: num(input.yearsRunning, 0, 60, "Years running"),
    recentRaces: text(input.recentRaces),
    maxHr: optionalNum(input.maxHr, 120, 230, "Max heart rate"),
    restingHr: optionalNum(input.restingHr, 30, 100, "Resting heart rate"),
    injuries: text(input.injuries),
    otherSports: text(input.otherSports),
    strength: input.strength === true,
    units: input.units === "miles" ? "miles" : "kilometers",
    language: input.language === "fr" ? "fr" : "en",
    notes: text(input.notes),
    swimKmPerWeek: tri ? num(input.swimKmPerWeek, 0, 60, "Weekly swimming") : null,
    bikeHoursPerWeek: tri || snow ? num(input.bikeHoursPerWeek, 0, 40, "Weekly cycling") : null,
    ftp: tri || snow ? optionalNum(input.ftp, 50, 600, "FTP") : null,
    legsKm,
    skiHoursPerWeek: snow ? num(input.skiHoursPerWeek, 0, 40, "Weekly ski touring") : null,
    css,
    longRideDay,
  };
  checkFeasible(form, weeks);
  return form;
}

/** Refuses what no plan can make safe: a race whose long run can't be reached in time. */
function checkFeasible(form: PlanForm, weeks: number): void {
  const needed = weeksNeeded(form);
  if (weeks < needed) {
    throw new ValidationError(
      `From a longest run of ${form.longestRecentRunKm} km, getting ready for this race takes about ${needed} weeks (this plan: ${weeks}) - pick a later race or a shorter distance`
    );
  }
}

/** Weeks from the start Monday to the week of the race, inclusive. */
export function totalWeeks(startDate: string, raceDate: string): number {
  const days = Math.round(
    (Date.parse(`${raceDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000
  );
  return Math.floor(days / 7) + 1;
}

export interface WeekFrame {
  weekNumber: number;
  startDate: string;
  endDate: string;
  dates: string[];
}

export function weekFrames(startDate: string, raceDate: string): WeekFrame[] {
  return Array.from({ length: totalWeeks(startDate, raceDate) }, (_, i) => {
    const start = addDays(startDate, i * 7);
    return {
      weekNumber: i + 1,
      startDate: start,
      endDate: addDays(start, 6),
      dates: Array.from({ length: 7 }, (_, d) => addDays(start, d)),
    };
  });
}
