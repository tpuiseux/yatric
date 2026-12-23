import { describe, expect, it } from "vitest";
import { longRunFastZone, workoutProfile } from "../../src/lib/intensity.js";
import type { StructuredWorkout } from "../../src/schema/training-plan.js";

const run = (minutes: number, description: string, pace: number) => ({
  type: "work" as const,
  duration: { unit: "minutes" as const, value: minutes },
  intensity: {
    unit: "pace_zone" as const,
    value: 0,
    description,
    valueLow: pace - 2,
    valueHigh: pace + 2,
  },
});
const long = (fastMinutes: number, structure?: StructuredWorkout) => ({
  sport: "run" as const,
  type: "long" as const,
  structure: structure ?? { main: [run(80, "E", 340), run(fastMinutes, "RP", 273)] },
});

describe("race pace", () => {
  const zone = (code: string, pace: number, threshold?: number) =>
    workoutProfile({ main: [run(10, code, pace)] }, threshold)[0].zone;

  it("is tempo when slower than threshold, threshold work otherwise", () => {
    expect(zone("RP", 273, 257)).toBe("z3"); // a marathon's
    expect(zone("RP", 250, 257)).toBe("z4"); // a 10K's
    expect(zone("AM", 273)).toBe("z3");
  });

  it("colours a long run from 15 minutes of it", () => {
    expect(longRunFastZone(long(20), 257)).toBe("z3");
    expect(longRunFastZone(long(10), 257)).toBeNull();
    expect(longRunFastZone(long(0, { main: [run(100, "E", 340)] }), 257)).toBeNull();
  });
});
