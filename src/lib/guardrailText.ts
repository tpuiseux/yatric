import type { GuardrailNote } from "./guardrails.js";
import type { Formatter } from "./i18n/index.js";
import type { Messages } from "./i18n/en.js";

/** A guardrail's warning in the athlete's language (GuardrailNote.text is the coach's). */
export function guardrailText(w: GuardrailNote, m: Messages, fmt: Formatter): string {
  const p = w.params as Record<string, string & number>;
  switch (w.rule) {
    case "volume_jump":
      return m.guardrails.volume_jump({
        week: p.week,
        hours: fmt.duration(p.minutes),
        pct: p.pct,
        biggest: fmt.duration(p.biggest),
        limit: p.limit,
      });
    case "monotony":
      return m.guardrails.monotony({
        week: p.week,
        value: fmt.number(p.value, 1),
        limit: p.limit,
      });
    case "long_run_share":
      return m.guardrails.long_run_share({
        week: p.week,
        name: p.name,
        pct: p.pct,
        limit: p.limit,
      });
    case "long_run_spike":
      return m.guardrails.long_run_spike({
        week: p.week,
        name: p.name,
        duration: fmt.duration(p.minutes),
        pct: p.pct,
        before: fmt.duration(p.before),
        limit: p.limit,
      });
    case "no_recovery_week":
      return m.guardrails.no_recovery_week({ week: p.week, count: p.count });
    case "no_taper":
      return m.guardrails.no_taper({
        week: p.week,
        hours: fmt.duration(p.minutes),
        pct: p.pct,
        biggest: fmt.duration(p.biggest),
      });
    case "too_much_quality":
      return m.guardrails.too_much_quality({ week: p.week, count: p.count, limit: p.limit });
    case "consecutive_quality":
      return m.guardrails.consecutive_quality({
        a: p.a,
        b: p.b,
        dates:
          p.dateA === p.dateB
            ? m.guardrails.sameDay(fmt.date(p.dateA, "dayMonth"))
            : m.guardrails.twoDays(fmt.date(p.dateA, "dayMonth"), fmt.date(p.dateB, "dayMonth")),
      });
    case "quality_after_red":
      return m.guardrails.quality_after_red({ name: p.name, date: fmt.date(p.date, "dayMonth") });
  }
  return w.text;
}
