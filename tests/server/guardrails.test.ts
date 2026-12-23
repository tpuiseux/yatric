import { describe, it, expect } from "vitest";
import { checkWeeks, newFindings, type GuardrailContext } from "../../src/lib/guardrails.js";
import type { TrainingWeek, Workout } from "../../src/schema/training-plan.js";

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

type Session = Partial<Workout> & { minutes: number };

/** A week from Monday `start`, sessions given per day (0 = Monday). */
function week(n: number, start: string, sessions: Record<number, Session[]>): TrainingWeek {
  return {
    weekNumber: n,
    startDate: start,
    endDate: addDays(start, 6),
    phase: "",
    focus: "",
    targetHours: 0,
    isRecoveryWeek: false,
    summary: { totalHours: 0, bySport: {} },
    days: Array.from({ length: 7 }, (_, d) => ({
      date: addDays(start, d),
      dayOfWeek: "",
      workouts: (sessions[d] ?? []).map(({ minutes, ...w }, k) => ({
        id: `w${n}-${d}-${k}`,
        sport: "run",
        type: "endurance",
        name: `Run ${n}.${d}`,
        description: "",
        completed: false,
        durationMinutes: minutes,
        ...w,
      })),
    })),
  };
}

const easy = (minutes: number): Session[] => [{ minutes }];
const hard = (minutes: number): Session[] => [{ minutes, type: "intervals", name: "Intervals" }];

const ctx: GuardrailContext = { today: "2026-01-01", actualDailyMinutes: null, redDays: [] };

/** Four runs: 60 + 45 + 45 + `long` minutes. */
function steady(n: number, start: string, long = 90): TrainingWeek {
  return week(n, start, { 1: easy(60), 3: easy(45), 4: easy(45), 6: easy(long) });
}

describe("checkWeeks", () => {
  it("is quiet on a sound build with a recovery week", () => {
    const weeks = [
      steady(1, "2026-01-05", 90),
      steady(2, "2026-01-12", 100),
      week(3, "2026-01-19", { 1: easy(40), 3: easy(40), 6: easy(60) }),
      steady(4, "2026-01-26", 110),
    ];
    expect(checkWeeks(weeks, ctx)).toEqual([]);
  });

  it("flags a new weekly high more than 10% over the biggest of the 4 weeks before", () => {
    const weeks = [steady(1, "2026-01-05", 90), steady(2, "2026-01-12", 140)];
    const [f] = checkWeeks(weeks, ctx);
    expect(f).toMatchObject({ rule: "volume_jump", severity: "warn", weekNumber: 2 });
    expect(f.text).toBe(
      "Week 2: 4.8 h, 21% above the biggest of the 4 weeks before (4 h) - keep a new high within ~10%"
    );
  });

  it("takes recorded training for weeks that are over, before and during the plan", () => {
    // Plan week 1 starts on 2026-01-05; the athlete ran 30 min a day before it.
    const daily: Record<string, number> = {};
    for (let d = 0; d < 28; d++) daily[addDays("2025-12-08", d)] = 30;
    const recorded = { ...ctx, actualDailyMinutes: daily };
    const [f] = checkWeeks([steady(1, "2026-01-05", 90)], recorded);
    expect(f).toMatchObject({ rule: "volume_jump", weekNumber: 1 });
    expect(f.text).toMatch(/14% above .* \(3\.5 h\)/);
    // The plan's week 1 is over and was skipped: week 2 is measured against nothing done.
    const later = { ...recorded, today: "2026-01-13" };
    const found = checkWeeks([steady(1, "2026-01-05"), steady(2, "2026-01-12")], later);
    expect(found.find((x) => x.weekNumber === 2)?.text).toMatch(/above .* \(3\.5 h\)/);
  });

  it("flags hard sessions on consecutive days, across weeks too", () => {
    const weeks = [
      week(1, "2026-01-05", { 1: hard(60), 3: easy(45), 6: hard(60) }),
      week(2, "2026-01-12", { 0: hard(50), 2: easy(45) }),
    ];
    const found = checkWeeks(weeks, ctx).filter((f) => f.rule === "consecutive_quality");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ weekNumber: 2 });
    expect(found[0].text).toContain("on 2026-01-11 and 2026-01-12");
  });

  it("flags a long run over half the week's running, with four runs or more", () => {
    const [f] = checkWeeks([steady(1, "2026-01-05", 160)], ctx);
    expect(f).toMatchObject({ rule: "long_run_share" });
    expect(f.text).toContain("Run 1.6");
    // Three runs: a big share by construction, not flagged.
    const three = week(1, "2026-01-05", { 1: easy(40), 3: easy(40), 6: easy(120) });
    expect(checkWeeks([three], ctx)).toEqual([]);
  });

  it("flags a week with the same load every day", () => {
    const same = week(
      1,
      "2026-01-05",
      Object.fromEntries(Array.from({ length: 7 }, (_, d) => [d, d === 6 ? easy(70) : easy(60)]))
    );
    expect(checkWeeks([same], ctx).map((f) => f.rule)).toContain("monotony");
  });

  const rules = (weeks: TrainingWeek[], c: GuardrailContext = ctx) =>
    checkWeeks(weeks, c).map((f) => `${f.rule}@${f.weekNumber}`);
  const long = (minutes: number, fastMinutes = 0): Session[] => {
    const block = (value: number, description: string) => ({
      type: "work" as const,
      duration: { unit: "minutes" as const, value },
      intensity: { unit: "pace_zone" as const, value: 0, description },
    });
    const main = [block(minutes - fastMinutes, "E")];
    if (fastMinutes) main.push(block(fastMinutes, "RP"));
    return [{ minutes, type: "long", name: "Long", structure: { main } }];
  };

  it("measures the first week against what the athlete says they run", () => {
    const baseline = { weeklyMinutes: 90, longestRunMinutes: 40 };
    expect(rules([steady(1, "2026-01-05", 90)])).toEqual([]);
    expect(rules([steady(1, "2026-01-05", 90)], { ...ctx, baseline })).toEqual([
      "volume_jump@1",
      "long_run_spike@1",
    ]);
  });

  it("flags a run over 10% longer than the longest of 30 days, recorded or planned", () => {
    // Same weekly volume, longer long run.
    const second = week(2, "2026-01-12", { 1: easy(50), 3: easy(40), 4: easy(40), 6: easy(110) });
    expect(rules([steady(1, "2026-01-05", 90), second])).toEqual(["long_run_spike@2"]);
    const ran = { ...ctx, today: "2026-01-12", actualLongestRun: { "2026-01-08": 105 } };
    expect(rules([steady(1, "2026-01-05", 90), second], ran)).toEqual([]);
    // Skipped: what was planned doesn't count.
    const skipped = { ...ran, actualLongestRun: { "2026-01-08": 60 } };
    expect(rules([steady(1, "2026-01-05", 90), second], skipped)).toEqual(["long_run_spike@2"]);
  });

  it("flags a fifth week in a row without a lighter one", () => {
    const start = (n: number) => addDays("2026-01-05", 7 * (n - 1));
    const build = [1, 2, 3, 4, 5, 6].map((n) => steady(n, start(n)));
    expect(rules(build)).toEqual(["no_recovery_week@5"]);
    build[3] = week(4, start(4), { 1: easy(40), 3: easy(40), 6: easy(70) });
    expect(rules(build)).toEqual([]);
  });

  it("wants a taper before the plan's race, and only that one", () => {
    const race: Session[] = [{ minutes: 200, sport: "race", type: "race", name: "Race" }];
    const full = week(2, "2026-01-12", { 1: easy(60), 2: easy(60), 4: easy(60), 6: race });
    const weeks = [steady(1, "2026-01-05"), full];
    expect(rules(weeks, { ...ctx, raceDate: "2026-01-18" })).toEqual(["no_taper@2"]);
    expect(rules(weeks, { ...ctx, raceDate: "2026-03-01" })).toEqual([]);
    weeks[1] = week(2, "2026-01-12", { 1: easy(60), 4: easy(40), 6: race });
    expect(rules(weeks, { ...ctx, raceDate: "2026-01-18" })).toEqual([]);
  });

  it("counts a long run with race-pace blocks as hard, and keeps long runs apart from hard ones", () => {
    const w = (d5: Session[], d6: Session[]) =>
      week(1, "2026-01-05", { 1: hard(60), 3: hard(50), 5: d5, 6: d6 });
    expect(rules([w(easy(40), long(100))])).toEqual([]);
    expect(rules([w([], long(100, 40))])).toEqual([]);
    expect(rules([w(hard(40), long(100))])).toEqual(["consecutive_quality@1"]);
    expect(rules([w(hard(40), long(100, 40))])).toEqual([
      "too_much_quality@1",
      "consecutive_quality@1",
    ]);
    // An easy long ride then an easy long run: a triathlete's weekend.
    const ride: Session[] = [{ minutes: 150, sport: "bike", type: "long", name: "Ride" }];
    expect(
      rules([week(1, "2026-01-05", { 1: easy(50), 3: easy(50), 5: ride, 6: long(90) })])
    ).toEqual([]);
  });

  it("blocks a hard session on a red day or the day after, from today on", () => {
    const weeks = [week(1, "2026-01-05", { 0: hard(60), 2: hard(60), 3: hard(60) })];
    const red = { ...ctx, today: "2026-01-06", redDays: ["2026-01-06"] };
    const blocks = checkWeeks(weeks, red).filter((f) => f.severity === "block");
    // Monday's is in the past; Wednesday's falls the day after the red Tuesday.
    expect(blocks.map((f) => f.key)).toEqual(["quality_after_red:w1-2-0:2026-01-07"]);
  });
});

describe("newFindings", () => {
  it("keeps what's new or worse", () => {
    const before = checkWeeks([steady(1, "2026-01-05", 90), steady(2, "2026-01-12", 140)], ctx);
    const same = checkWeeks([steady(1, "2026-01-05", 90), steady(2, "2026-01-12", 140)], ctx);
    const worse = checkWeeks([steady(1, "2026-01-05", 90), steady(2, "2026-01-12", 150)], ctx);
    expect(newFindings(before, same)).toEqual([]);
    expect(newFindings(before, worse).map((f) => f.rule)).toEqual([
      "volume_jump",
      "long_run_spike",
    ]);
  });
});
