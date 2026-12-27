<script lang="ts">
  import { suggestedGoal, type Estimate, type RacePrediction } from "../racePrediction.js";
  import type { PaceZones } from "../../schema/training-plan.js";
  import type { Settings } from "../settings.js";
  import { formatClock, formatSpeed, speedDisplay, typeClock } from "../activityAnalysis.js";
  import { getI18n } from "../i18n/index.js";

  /**
   * The predicted race time. Compact: the time, its trend and the goal, for
   * the top of the week. Full: the weekly curve and how it's worked out.
   */
  interface Props {
    prediction: RacePrediction;
    settings: Settings;
    compact?: boolean;
    /** The last time the training paces followed the athlete's form. */
    followed?: PaceZones["followed"];
    /** Saves a new goal finish time; the goal is clickable when given. */
    onGoalChange?: (goalSeconds: number) => Promise<unknown>;
  }

  let { prediction, settings, compact = false, followed, onGoalChange }: Props = $props();

  const i18n = getI18n();
  const m = $derived(i18n.m);
  const fmt = $derived(i18n.fmt);

  const display = $derived(speedDisplay("run", settings));
  const seconds = $derived(prediction.current.seconds);
  const goal = $derived(prediction.target.goalSeconds);
  const distance = $derived(prediction.target.distanceMeters);

  // The change over the last four weeks (or since the first point, if newer).
  const trend = $derived.by(() => {
    const h = prediction.history;
    if (seconds === null || h.length < 2) return null;
    const cutoff = new Date(Date.parse(`${prediction.current.date}T00:00:00Z`) - 28 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const from = [...h].reverse().find((p) => p.date <= cutoff) ?? h[0];
    if (from.date === prediction.current.date) return null;
    return { change: seconds - from.seconds, since: from.date };
  });

  const trendText = $derived.by(() => {
    if (!trend) return null;
    const since = fmt.date(trend.since, "dayMonth");
    if (Math.abs(trend.change) < 15) return { text: m.prediction.steady(since), good: null };
    const gap = formatClock(Math.abs(trend.change));
    return trend.change < 0
      ? { text: m.prediction.faster(gap, since), good: true }
      : { text: m.prediction.slower(gap, since), good: false };
  });

  /** "Goal 3:12:00 (4:33/km): 9:41 still to find". */
  const goalLine = $derived.by(() => {
    if (goal === null || seconds === null) return "";
    return m.prediction.goal(
      formatClock(goal),
      formatSpeed(distance / goal, display),
      Math.abs(seconds - goal) < 30
        ? m.prediction.onTarget
        : seconds > goal
          ? m.prediction.behind(formatClock(seconds - goal))
          : m.prediction.ahead(formatClock(goal - seconds))
    );
  });

  /** Always in full; at the top of the week, only the week it happened. */
  const followedText = $derived.by(() => {
    if (!followed) return null;
    const age = Date.parse(prediction.current.date) - Date.parse(followed.date);
    if (compact && age >= 7 * 86_400_000) return null;
    return m.prediction.followed(
      fmt.date(followed.date, "dayMonth"),
      formatSpeed(1000 / followed.from, display),
      formatSpeed(1000 / followed.to, display)
    );
  });

  function estimateDetail(e: Estimate): string {
    switch (e.kind) {
      case "effort":
        return m.prediction.effortDetail(
          fmt.number(e.effort.distanceMeters / 1000, 1),
          formatClock(e.effort.seconds),
          fmt.date(e.effort.date, "short")
        );
      case "heartRate":
        return m.prediction.heartRateDetail(
          formatSpeed(e.speed, display),
          Math.round(e.hr),
          e.splits
        );
      case "volume":
        return m.prediction.volumeDetail(
          Math.round(e.kmPerWeek),
          formatSpeed(1000 / e.paceSecondsPerKm, display)
        );
      case "vo2max":
        return e.calibration
          ? m.prediction.vo2maxCalibrated(
              fmt.number(e.vo2max, 1),
              fmt.number(e.calibration.used, 1),
              fmt.date(e.calibration.raceDate, "short")
            )
          : m.prediction.vo2maxDetail(fmt.number(e.vo2max, 1), fmt.date(e.date, "short"));
    }
  }

  // The weekly curve. Faster times plot higher, like a rising form curve.
  const W = 480;
  const H = 120;
  const PAD = 10;
  const chart = $derived.by(() => {
    const h = prediction.history;
    if (h.length < 2) return null;
    const values = h.map((p) => p.seconds);
    if (goal !== null) values.push(goal);
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    // At least two minutes of range, so noise doesn't look like a cliff.
    const span = Math.max(hi - lo, 120);
    const mid = (hi + lo) / 2;
    lo = mid - span / 2;
    hi = mid + span / 2;
    const x = (i: number) => PAD + (i / (h.length - 1)) * (W - 2 * PAD);
    const y = (s: number) => PAD + ((s - lo) / (hi - lo)) * (H - 2 * PAD);
    const points = h.map((p, i) => ({ ...p, x: x(i), y: y(p.seconds) }));
    return {
      points,
      path: points.map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(""),
      goalY: goal !== null ? y(goal) : null,
    };
  });

  let hovered = $state<number | null>(null);

  // Editing the goal in place.
  let editing = $state(false);
  let draft = $state("");
  let saving = $state(false);
  let invalid = $state(false);

  /** "3:30:00" -> 12600. Two fields are h:mm from a half marathon up, mm:ss below. */
  function parseGoal(text: string): number | null {
    const parts = text.split(":").map(Number);
    if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
      return null;
    }
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return distance >= 21000 ? parts[0] * 3600 + parts[1] * 60 : parts[0] * 60 + parts[1];
  }

  function startEdit() {
    draft = goal !== null ? formatClock(goal) : "";
    invalid = false;
    editing = true;
  }

  /** A faster goal to take in one click - not once the race is run, when the
   * prediction stops at race day. */
  const suggested = $derived(
    Date.now() - Date.parse(prediction.current.date) < 2 * 86_400_000
      ? suggestedGoal(prediction.target, seconds)
      : null
  );

  function saveGoal(event: SubmitEvent) {
    event.preventDefault();
    const value = parseGoal(draft);
    if (!value || !onGoalChange) {
      invalid = true;
      return;
    }
    return changeGoal(value);
  }

  async function changeGoal(value: number) {
    if (!onGoalChange) return;
    saving = true;
    try {
      await onGoalChange(value);
      editing = false;
    } catch {
      // The page shows the request's error.
    } finally {
      saving = false;
    }
  }
</script>

{#snippet goalEditor()}
  {#if editing}
    <form class="goal-form" onsubmit={saveGoal}>
      <!-- svelte-ignore a11y_autofocus -->
      <input
        class="input num"
        bind:value={() => draft, (text) => (draft = typeClock(text))}
        aria-label={m.prediction.goalInput}
        placeholder={distance >= 21000 ? "3:30:00" : "45:00"}
        aria-invalid={invalid}
        inputmode="numeric"
        autofocus
        onfocus={(e) => e.currentTarget.select()}
        onkeydown={(e) => e.key === "Escape" && (editing = false)}
      />
      <button type="submit" class="btn btn-sm btn-primary" disabled={saving}
        >{saving ? m.common.saving : m.common.save}</button
      >
      <button type="button" class="btn btn-sm btn-ghost" onclick={() => (editing = false)}
        >{m.common.cancel}</button
      >
      <span class="hint" class:error={invalid}>
        {invalid ? m.prediction.goalInvalid : m.prediction.goalAdapts}
      </span>
    </form>
  {:else if onGoalChange}
    <button class="goal-btn" title={m.prediction.editGoal} onclick={startEdit}>
      {goal === null
        ? m.prediction.setGoal
        : compact
          ? m.prediction.goalShort(formatClock(goal))
          : m.prediction.editGoal}
      <span aria-hidden="true">✎</span>
    </button>
  {:else if goal !== null}
    <span class="label">{m.prediction.goalShort(formatClock(goal))}</span>
  {/if}
{/snippet}

<section class="prediction" class:compact aria-label={m.plan.prediction}>
  {#if compact || seconds === null}<span class="label">{m.prediction.label}</span>{/if}
  {#if seconds === null}
    <p class="empty">{m.prediction.empty}</p>
    {@render goalEditor()}
  {:else}
    {#if compact}
      <span class="figure-l">{formatClock(seconds)}</span>
      {@render goalEditor()}
      <span class="meta">
        <span class="small muted num">{formatSpeed(distance / seconds, display)}</span>
        {#if goal !== null}
          <span
            class="chip-gap"
            class:behind={seconds - goal >= 30}
            class:ahead={goal - seconds >= 30}
            title={goalLine}
          >
            {Math.abs(seconds - goal) < 30
              ? m.prediction.gapOnTarget
              : seconds > goal
                ? m.prediction.gapBehind(formatClock(seconds - goal))
                : m.prediction.gapAhead(formatClock(goal - seconds))}
          </span>
        {/if}
      </span>
    {:else}
      <div class="figures">
        <div>
          <span class="label">{m.prediction.label}</span>
          <span class="figure-l">{formatClock(seconds)}</span>
          <span class="label num">{formatSpeed(distance / seconds, display)}</span>
          {#if trendText}
            <span
              class="trend"
              class:good={trendText.good === true}
              class:bad={trendText.good === false}>{trendText.text}</span
            >
          {/if}
        </div>
        <div>
          <span class="label">{m.prediction.goalLabel}</span>
          {#if goal !== null}
            <span class="figure-l">{formatClock(goal)}</span>
            <span class="label num">{formatSpeed(distance / goal, display)}</span>
            <span class="trend">
              {Math.abs(seconds - goal) < 30
                ? m.prediction.gapOnTarget
                : seconds > goal
                  ? m.prediction.gapBehind(formatClock(seconds - goal))
                  : m.prediction.gapAhead(formatClock(goal - seconds))}
            </span>
          {/if}
          {#if !editing}{@render goalEditor()}{/if}
        </div>
      </div>
      {#if editing}
        {@render goalEditor()}
      {:else if goal !== null}
        <p class="small muted">{m.prediction.goalAdapts}</p>
      {/if}
    {/if}

    {#if suggested !== null && onGoalChange && !editing}
      <div class="suggest">
        <button class="btn btn-sm" disabled={saving} onclick={() => changeGoal(suggested)}
          >{saving ? m.common.saving : m.prediction.aimFor(formatClock(suggested))}</button
        >
      </div>
    {/if}
    {#if followedText}<p class="small muted">{followedText}</p>{/if}

    {#if !compact}
      {#if chart}
        <div class="chart">
          <svg
            viewBox="0 0 {W} {H}"
            width="100%"
            role="img"
            aria-label={m.prediction.chart}
            onmouseleave={() => (hovered = null)}
          >
            {#if chart.goalY !== null}
              <line class="goal" x1="0" x2={W} y1={chart.goalY} y2={chart.goalY} />
            {/if}
            <path class="line" d={chart.path} />
            {#each chart.points as p, i (p.date)}
              {#if i === chart.points.length - 1 || hovered === i}
                <circle class="dot" cx={p.x} cy={p.y} r="4" />
              {/if}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <rect
                class="hit"
                x={p.x - W / chart.points.length / 2}
                y="0"
                width={W / chart.points.length}
                height={H}
                onmouseenter={() => (hovered = i)}
              />
            {/each}
          </svg>
          <div class="caption">
            {#if hovered !== null}
              {fmt.date(chart.points[hovered].date, "short")}, {formatClock(
                chart.points[hovered].seconds
              )}
            {/if}
          </div>
        </div>
      {/if}

      <details>
        <summary>{m.prediction.howEstimated}</summary>
        <ul>
          {#each prediction.current.estimates as e (e.kind)}
            <li class:unused={!prediction.current.used.includes(e.kind)}>
              <div class="row">
                <span>{m.prediction.estimates[e.kind]}</span>
                <span class="num">{formatClock(e.seconds)}</span>
              </div>
              <div class="detail">{estimateDetail(e)}</div>
            </li>
          {/each}
        </ul>
        <p class="note">{m.prediction.note}</p>
      </details>
    {/if}
  {/if}
</section>

<style>
  .prediction {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }
  .label {
    font-size: 13px;
    line-height: 18px;
    color: var(--ink-muted);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-2);
    margin-top: var(--space-1);
  }
  .suggest {
    margin-block: var(--space-1);
  }
  .chip-gap {
    padding: 2px var(--space-2);
    border-radius: var(--radius-pill);
    background: var(--sunk);
    font-size: 12px;
    line-height: 16px;
    font-weight: 650;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .chip-gap.behind {
    background: var(--warning-soft);
    color: var(--warning);
  }
  .chip-gap.ahead {
    background: var(--success-soft);
    color: var(--success);
  }
  .goal-btn {
    align-self: flex-start;
    padding: 0;
    border: 0;
    background: none;
    font: inherit;
    font-size: 13px;
    line-height: 18px;
    font-weight: 600;
    color: var(--ink);
    font-variant-numeric: tabular-nums;
    text-decoration: underline dotted var(--line-strong);
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .goal-btn:hover {
    text-decoration-color: currentColor;
  }
  .goal-form {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-2);
  }
  .goal-form input {
    width: 12ch;
  }
  .hint {
    flex-basis: 100%;
    font-size: 12px;
    color: var(--ink-muted);
  }
  .hint.error {
    color: var(--warning);
  }
  .unused {
    opacity: 0.55;
  }
  .trend {
    font-size: 13px;
    line-height: 18px;
    font-weight: 600;
  }
  .trend.good {
    color: var(--success);
  }
  .trend.bad {
    color: var(--warning);
  }
  .empty {
    max-width: 40ch;
    font-size: 13px;
    line-height: 18px;
    color: var(--ink-muted);
  }
  .figures {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-4);
    max-width: 560px;
    margin-bottom: var(--space-3);
  }
  .figures > div {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  .chart {
    margin-top: var(--space-4);
    max-width: 560px;
  }
  .chart svg {
    display: block;
    overflow: visible;
  }
  .line {
    fill: none;
    stroke: var(--ink);
    stroke-width: 2;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }
  .goal {
    stroke: var(--line-strong);
    stroke-dasharray: 4 4;
    vector-effect: non-scaling-stroke;
  }
  .dot {
    fill: var(--signal);
  }
  .hit {
    fill: transparent;
  }
  .caption {
    min-height: 18px;
    font-size: 12px;
    color: var(--ink-muted);
  }

  details {
    margin-top: var(--space-4);
    max-width: 560px;
    font-size: 14px;
  }
  summary {
    cursor: pointer;
    font-weight: 600;
    color: var(--ink);
  }
  ul {
    list-style: none;
    margin-top: var(--space-3);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .row {
    display: flex;
    justify-content: space-between;
    gap: var(--space-4);
    font-weight: 600;
  }
  .detail,
  .note {
    font-size: 13px;
    line-height: 18px;
    color: var(--ink-muted);
  }
  .note {
    margin-top: var(--space-3);
  }

  @media (max-width: 800px) {
    .figures .figure-l {
      font-size: 36px;
    }
    .figures .goal-btn,
    summary {
      min-height: 44px;
    }
    summary {
      line-height: 44px;
    }
  }
</style>
