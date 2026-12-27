import { describe, it, expect } from "vitest";
import {
  addWorkout,
  followForm,
  moveWorkout,
  setGoalTime,
  updatePlanSettings,
  alignRacePace,
} from "../../src/lib/server/planMutations.js";
import {
  followsGoal,
  raceTarget,
  suggestedGoal,
  thresholdPace,
  thresholdRange,
  type Estimate,
  type Prediction,
} from "../../src/lib/racePrediction.js";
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

    updatePlanSettings(
      plan,
      { preferences: plan.preferences, zones: buildZonesFromSettings(settings) },
      false
    );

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

describe("followForm", () => {
  const TODAY = "2026-03-10";

  /** A 3:12:00 marathon (4:33/km) trained for at a 4:17 threshold. */
  function plan() {
    const p = structuredClone(sample) as unknown as TrainingPlan;
    p.meta.createdAt = "2026-01-01T00:00:00Z";
    p.meta.eventDate = "2026-04-12";
    p.raceStrategy.event.distances = { run: 42.195 };
    p.zones.run!.pace = {
      thresholdPace: "4:17/km",
      thresholdPaceSeconds: 257,
      zones: [
        { zone: "E", name: "Easy", pace: "5:41/km", low: "5:55/km", high: "5:28/km" },
        { zone: "M", name: "Marathon", pace: "4:33/km" },
        { zone: "T", name: "Threshold", pace: "4:17/km" },
      ],
      goalTime: "3:12:00",
    } as unknown as NonNullable<TrainingPlan["zones"]["run"]>["pace"];
    const step = (description: string, pace: number) => ({
      type: "work" as const,
      duration: { unit: "kilometers" as const, value: 1 },
      intensity: {
        unit: "pace_zone" as const,
        value: 0,
        description,
        valueLow: pace,
        valueHigh: pace,
        thresholdPaceSeconds: 257,
      },
    });
    const main = [step("goal pace", 273), step("5K pace", 238)];
    const [done, next] = p.weeks[0].days.filter((d) => d.workouts.length);
    done.date = "2026-03-09";
    next.date = "2026-03-11";
    const text = "15min easy (5:28-5:55/km), 2km at 4:33/km, 1km at 4:17/km, 30:00 easy.";
    Object.assign(done.workouts[0], { completed: true, humanReadable: text });
    Object.assign(next.workouts[0], {
      type: "tempo",
      sport: "run",
      completed: false,
      humanReadable: text,
      structure: { main },
    });
    return { p, pace: p.zones.run!.pace!, main, done: done.workouts[0], next: next.workouts[0] };
  }

  const vo2max = (value: number, calibrated = true): Estimate => ({
    kind: "vo2max",
    seconds: 1,
    vo2max: value,
    date: TODAY,
    ...(calibrated && { calibration: { raceDate: "2026-02-01", raceVdot: value, used: value } }),
  });
  const effort = (seconds10k: number): Estimate => ({
    kind: "effort",
    seconds: 2,
    effort: { distanceMeters: 10000, seconds: seconds10k, date: TODAY },
  });
  const predicted = (...estimates: Estimate[]): Prediction => ({
    date: TODAY,
    seconds: 11000,
    estimates,
    used: [estimates[0].kind],
  });

  it("reads threshold paces like Daniels' tables", () => {
    expect(Math.round(thresholdPace(50))).toBe(255); // 4:15/km
    expect(Math.round(thresholdPace(60))).toBe(220); // 3:40/km
  });

  it("speeds training paces up with form, and leaves the goal and race pace", () => {
    const { p, pace, main, done, next } = plan();
    expect(followForm(p, predicted(vo2max(51)), TODAY)).toBe(true); // 4:11/km
    expect(pace.thresholdPace).toBe("4:11/km");
    expect(pace.thresholdPaceSeconds).toBe(251);
    expect(pace.zones.map((z) => z.pace)).toEqual(["5:33/km", "4:33/km", "4:11/km"]);
    expect(raceTarget(p)!.goalSeconds).toBe(11520);
    // Bounds times how far the threshold moved since: what the watch gets.
    const shown = main.map(({ intensity: i }) =>
      Math.round((i.valueLow * 251) / i.thresholdPaceSeconds)
    );
    expect(shown).toEqual([273, 232]);
    expect(next.humanReadable).toBe(
      "15min easy (5:20-5:47/km), 2km at 4:33/km, 1km at 4:11/km, 30:00 easy."
    );
    expect(done.humanReadable).toContain("4:17/km");
    expect(pace.followed).toEqual({ date: TODAY, from: 257, to: 251 });
  });

  it("moves written race paces with the goal, and them only", () => {
    const { p, pace, next, done } = plan();
    setGoalTime(p, 3 * 3600 + 120); // 3:02:00, 4:19/km
    expect(next.humanReadable).toBe(
      "15min easy (5:28-5:55/km), 2km at 4:19/km, 1km at 4:17/km, 30:00 easy."
    );
    expect(done.humanReadable).toContain("4:33/km");
    // Race pace now sits by threshold: form still moves only the latter.
    expect(followForm(p, predicted(vo2max(51)), TODAY)).toBe(true);
    expect(pace.zones[1].pace).toBe("4:19/km");
    expect(next.humanReadable).toContain("2km at 4:19/km, 1km at 4:11/km");
  });

  it("offers a faster goal only when clearly ahead", () => {
    const marathon = { distanceMeters: 42195, goalSeconds: 11520, raceHr: null };
    expect(suggestedGoal(marathon, 10901)).toBe(10920); // 3:01:41 -> 3:02:00
    expect(suggestedGoal(marathon, 11460)).toBeNull();
    expect(suggestedGoal(marathon, 12000)).toBeNull();
    expect(suggestedGoal({ ...marathon, goalSeconds: null }, 10901)).toBeNull();
    const tenK = { distanceMeters: 10000, goalSeconds: 2700, raceHr: null };
    expect(suggestedGoal(tenK, 2581)).toBe(2590);
  });

  /** Settings saved with another threshold pace and a hand-edited easy zone. */
  const saveSettings = (p: TrainingPlan, threshold: string, formDriven: boolean) => {
    const settings = deriveSettingsFromPlan(p);
    settings.run.thresholdPace = threshold;
    settings.run.paceZones[0].pace = "9:00/km";
    const zones = buildZonesFromSettings(settings);
    updatePlanSettings(p, { preferences: p.preferences, zones }, formDriven);
    return p.zones.run!.pace!;
  };

  it("leaves run paces out of Settings when form drives them", () => {
    const { p, pace } = plan();
    const before = structuredClone(pace);
    expect(saveSettings(p, "4:00", true)).toEqual(before);
  });

  it("moves every training pace with a threshold typed in Settings, not race pace", () => {
    const { p, main, next } = plan();
    const pace = saveSettings(p, "4:07", false);
    expect(pace.thresholdPaceSeconds).toBe(247);
    expect(pace.zones.map((z) => z.pace)).toEqual(["5:28/km", "4:33/km", "4:07/km"]);
    expect(main[0].intensity).toMatchObject({ valueLow: 273, thresholdPaceSeconds: 247 });
    expect(next.humanReadable).toContain("2km at 4:33/km, 1km at 4:07/km");
    expect(() => saveSettings(p, "0:00", false)).toThrow("out of range");
  });

  it("moves every pace, race zone included, on a plan with no running goal", () => {
    const { p } = plan();
    p.raceStrategy.event.distances = { swim: 3.8, bike: 180, run: 42.195 };
    expect(saveSettings(p, "4:07", false).zones[1].pace).toBe("4:22/km");
  });

  it("builds zones around the first threshold of a plan without run paces", () => {
    const { p } = plan();
    delete p.zones.run!.pace;
    const zones = saveSettings(p, "4:00", false).zones;
    expect(zones.find((z) => z.zone === "E")!.pace).toBe("5:07");
    expect(zones.find((z) => z.zone === "T")!.pace).toBe("4:00");
  });

  it("puts a race zone edited by hand back on the goal", () => {
    const { p, pace } = plan();
    expect(alignRacePace(p)).toBe(false);
    pace.zones[1].pace = "4:22/km";
    expect(alignRacePace(p)).toBe(true);
    expect(pace.zones.map((z) => z.pace)).toEqual(["5:41/km", "4:33/km", "4:17/km"]);
  });

  it("slows down on a race alone, without a VO2max", () => {
    const { p, pace } = plan();
    const slow = predicted(effort(2700)); // 45:00
    expect(followForm(p, slow, TODAY)).toBe(false);
    expect(followForm(p, { ...slow, raced: true }, TODAY)).toBe(true);
    expect(pace.thresholdPaceSeconds).toBe(265); // 3% at most
  });

  it("tells paces that follow the goal from those that follow form", () => {
    const { p, main } = plan();
    expect(main.map((s) => followsGoal(p, s.intensity))).toEqual([true, false]);
    const named = (description: string) =>
      followsGoal(p, { unit: "pace_zone", value: 0, description });
    expect([named("M"), named("E")]).toEqual([true, false]);
  });

  it("moves by 3% at most, and once a week", () => {
    const { p, pace } = plan();
    const fit = predicted(vo2max(60));
    expect(followForm(p, fit, TODAY)).toBe(true);
    expect(pace.thresholdPaceSeconds).toBe(249);
    expect(followForm(p, fit, "2026-03-16")).toBe(false);
    expect(followForm(p, fit, "2026-03-17")).toBe(true);
    expect(pace.thresholdPaceSeconds).toBe(242);
  });

  it("slows down when form drops", () => {
    const { p, pace } = plan();
    expect(followForm(p, predicted(vo2max(48)), TODAY)).toBe(true);
    expect(pace.thresholdPaceSeconds).toBeGreaterThan(257);
  });

  it("doesn't trust a raw Garmin VO2max to speed up, nor easy runs to slow down", () => {
    const raw = plan();
    expect(followForm(raw.p, predicted(vo2max(60, false)), TODAY)).toBe(false);
    const easy = plan();
    expect(followForm(easy.p, predicted(effort(3300)), TODAY)).toBe(false);
    expect(thresholdRange(predicted(effort(3300))).possible).toBeNull();
    // An effort does prove a faster pace, whatever Garmin says.
    expect(followForm(easy.p, predicted(effort(2400)), TODAY)).toBe(true);
  });

  it("leaves a fitting, brand-new or finished plan alone", () => {
    expect(followForm(plan().p, predicted(vo2max(49.7)), TODAY)).toBe(false);
    const fresh = plan().p;
    fresh.meta.createdAt = "2026-03-08T00:00:00Z";
    expect(followForm(fresh, predicted(vo2max(60)), TODAY)).toBe(false);
    expect(followForm(plan().p, predicted(vo2max(60)), "2026-04-13")).toBe(false);
  });
});
