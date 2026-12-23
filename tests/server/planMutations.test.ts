import { describe, it, expect } from "vitest";
import {
  addWorkout,
  moveWorkout,
  setGoalTime,
  updatePlanSettings,
} from "../../src/lib/server/planMutations.js";
import { raceTarget } from "../../src/lib/racePrediction.js";
import { visibleWorkouts } from "../../src/lib/utils.js";
import { buildZonesFromSettings, deriveSettingsFromPlan } from "../../src/lib/settings.js";
import type { TrainingPlan, Workout } from "../../src/schema/training-plan.js";
import sample from "../fixtures/sample-plan.json";

describe("updatePlanSettings", () => {
  it("keeps the goal time the coach wrote beside the run paces", () => {
    const plan = structuredClone(sample) as unknown as TrainingPlan;
    plan.zones.run!.pace = {
      thresholdPace: "4:17/km",
      thresholdPaceSeconds: 257,
      zones: [],
      goalTime: "3:12:00",
    } as unknown as NonNullable<TrainingPlan["zones"]["run"]>["pace"];
    const settings = deriveSettingsFromPlan(plan);

    updatePlanSettings(plan, {
      preferences: plan.preferences,
      zones: buildZonesFromSettings(settings),
    });

    expect((plan.zones.run!.pace as unknown as Record<string, unknown>).goalTime).toBe("3:12:00");
  });
});

function dayPlan(): TrainingPlan {
  const w = (id: string, sport: string, name: string) =>
    ({
      id,
      sport,
      type: sport === "rest" ? "rest" : "endurance",
      name,
      description: "",
      completed: false,
    }) as Workout;
  return {
    meta: { updatedAt: "" },
    weeks: [
      {
        weekNumber: 1,
        days: [
          { date: "2026-10-19", dayOfWeek: "Monday", workouts: [w("r1", "rest", "Rest Day")] },
          { date: "2026-10-20", dayOfWeek: "Tuesday", workouts: [w("b1", "rest", "Badminton")] },
          { date: "2026-10-21", dayOfWeek: "Wednesday", workouts: [w("run", "run", "Easy Run")] },
        ],
      },
    ],
  } as unknown as TrainingPlan;
}

describe("placing a session on a rest day", () => {
  const run = {
    id: "new",
    sport: "run",
    type: "endurance",
    name: "Footing",
    description: "",
    completed: false,
  } as Workout;

  it("replaces the day's rest placeholder, not a named activity", () => {
    const plan = dayPlan();
    addWorkout(plan, "2026-10-19", run);
    expect(plan.weeks[0].days[0].workouts.map((w) => w.id)).toEqual(["new"]);

    moveWorkout(plan, "run", "2026-10-20");
    expect(plan.weeks[0].days[1].workouts.map((w) => w.id)).toEqual(["b1", "run"]);
  });

  it("keeps a rest placeholder added on purpose", () => {
    const plan = dayPlan();
    const rest = { ...run, id: "rest2", sport: "rest", type: "rest", name: "Repos" } as Workout;
    addWorkout(plan, "2026-10-21", rest);
    expect(plan.weeks[0].days[2].workouts.map((w) => w.id)).toEqual(["run", "rest2"]);
  });
});

describe("visibleWorkouts", () => {
  it("hides a rest placeholder next to a session, and only then", () => {
    const [mon, tue] = dayPlan().weeks[0].days;
    expect(visibleWorkouts(mon.workouts).map((w) => w.id)).toEqual(["r1"]);
    const mixed = [
      ...mon.workouts,
      ...tue.workouts,
      { ...mon.workouts[0], id: "x", sport: "run" } as Workout,
    ];
    expect(visibleWorkouts(mixed).map((w) => w.id)).toEqual(["b1", "x"]);
  });
});

describe("setGoalTime", () => {
  function marathon(): TrainingPlan {
    const plan = structuredClone(sample) as unknown as TrainingPlan;
    plan.raceStrategy.event.distances = { run: 42.195 };
    plan.zones.run!.pace = {
      thresholdPace: "4:00/km",
      thresholdPaceSeconds: 240,
      zones: [
        {
          zone: "E",
          name: "Easy",
          pace: "5:00/km",
          paceSeconds: 300,
          low: "5:10/km",
          high: "4:50/km",
        },
        { zone: "RP", name: "Race", pace: "4:16/km", low: "4:18/km", high: "4:14/km" },
      ],
      goalTime: "3:00:00",
    } as unknown as NonNullable<TrainingPlan["zones"]["run"]>["pace"];
    return plan;
  }

  it("moves the goal and race pace, not the paces that come from fitness", () => {
    const before = marathon();
    const step = (description: string, valueLow: number, valueHigh: number) => ({
      type: "work" as const,
      duration: { unit: "kilometers" as const, value: 1 },
      intensity: { unit: "pace_zone" as const, value: 0, description, valueLow, valueHigh },
    });
    const main = [step("goal pace", 254, 258), step("10K pace", 230, 234), step("E", 254, 258)];
    const workout = before.weeks[0].days.flatMap((d) => d.workouts)[0];
    Object.assign(workout, { completed: false, structure: { main } });

    const plan = setGoalTime(before, 3.3 * 3600); // 3:18:00, 10% slower
    expect(main.map((s) => s.intensity.valueLow)).toEqual([279, 230, 254]);
    const pace = plan.zones.run!.pace!;
    expect(raceTarget(plan)!.goalSeconds).toBe(11880);
    expect((pace as unknown as { goalTime: string }).goalTime).toBe("3:18:00");
    expect(pace.thresholdPace).toBe("4:00/km");
    expect(pace.thresholdPaceSeconds).toBe(240);
    expect(pace.zones[0]).toMatchObject({ pace: "5:00/km", low: "5:10/km", high: "4:50/km" });
    expect(pace.zones[1]).toMatchObject({ pace: "4:42/km", low: "4:44/km", high: "4:39/km" });
    expect(plan.raceStrategy.pacing.run!.targetPace).toBe("4:42/km");
  });

  it("refuses an impossible goal and a plan with no running race", () => {
    expect(() => setGoalTime(marathon(), 600)).toThrow(/out of range/);
    const tri = structuredClone(sample) as unknown as TrainingPlan;
    expect(() => setGoalTime(tri, 12000)).toThrow(/no running race/);
  });
});
