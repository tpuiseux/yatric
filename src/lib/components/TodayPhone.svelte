<script lang="ts">
  import type { TrainingDay, TrainingPlan, Workout } from "../../schema/training-plan.js";
  import {
    matchDay,
    type FeedbackDraft,
    type RecordedActivity,
    type WorkoutFeedback,
  } from "../trainingLog.js";
  import { paceToSeconds, type Settings } from "../settings.js";
  import type { LoadDay } from "../load.js";
  import { getI18n } from "../i18n/index.js";
  import { activityParts } from "../format.js";
  import { isGarminConnectSupported } from "../garminSports.js";
  import { intensityOf, workoutProfile } from "../intensity.js";
  import { formatDateISO, getTodayISO, isRestPlaceholder, parseDate } from "../utils.js";
  import FeedbackForm from "./FeedbackForm.svelte";
  import RecoveryStatus from "./RecoveryStatus.svelte";
  import WatchButton from "./WatchButton.svelte";

  /**
   * The phone's first screen: today's session (or the next one, on a rest
   * day), the one thing to do about it, this morning's recovery in a line
   * and what comes next. Wide screens have TodaySection.
   */
  interface Props {
    plan: TrainingPlan;
    planId: string;
    activitiesByDate: Record<string, RecordedActivity[]>;
    feedback: Record<string, WorkoutFeedback>;
    settings: Settings;
    recoveryDays: LoadDay[];
    garminConnected: boolean;
    onWorkoutClick: (workout: Workout, day: TrainingDay) => void;
    onOpenRecovery: () => void;
    onToggleComplete: (workoutId: string) => Promise<void>;
    onSaveFeedback: (workoutId: string, feedback: FeedbackDraft) => Promise<void>;
  }

  let {
    plan,
    planId,
    activitiesByDate,
    feedback,
    settings,
    recoveryDays,
    garminConnected,
    onWorkoutClick,
    onOpenRecovery,
    onToggleComplete,
    onSaveFeedback,
  }: Props = $props();

  const i18n = getI18n();
  const m = $derived(i18n.m);
  const fmt = $derived(i18n.fmt);

  type Session = { workout: Workout; day: TrainingDay };

  const today = getTodayISO();
  const nextDay = parseDate(today);
  nextDay.setDate(nextDay.getDate() + 1);
  const tomorrow = formatDateISO(nextDay);
  const days = $derived(plan.weeks?.flatMap((w) => w.days ?? []) ?? []);
  const firstDate = $derived(plan.weeks?.[0]?.startDate ?? "");
  const sessionsOf = (list: TrainingDay[]): Session[] =>
    list.flatMap((day) =>
      (day.workouts ?? []).filter((w) => w.sport !== "rest").map((workout) => ({ workout, day }))
    );

  const todayDay = $derived(days.find((d) => d.date === today));
  const sessions = $derived(todayDay ? sessionsOf([todayDay]) : []);
  const upcoming = $derived(sessionsOf(days.filter((d) => d.date > today)));
  const recorded = $derived(
    matchDay(todayDay?.workouts ?? [], activitiesByDate[today] ?? []).byWorkout
  );
  const isDone = (s: Session) => !!s.workout.completed || !!recorded[s.workout.id]?.length;

  // What's left to do first, and a sport before the strength work beside it.
  const rank = (s: Session) => (isDone(s) ? 2 : 0) + (s.workout.sport === "strength" ? 1 : 0);
  const main = $derived([...sessions].sort((a, b) => rank(a) - rank(b))[0]);
  const hero = $derived(main ?? upcoming[0]);
  const done = $derived(!!main && isDone(main));
  const activity = $derived(main ? recorded[main.workout.id]?.[0] : undefined);
  const parts = $derived(activity ? activityParts(activity, settings, fmt) : null);
  const profile = $derived(
    hero && !done
      ? workoutProfile(hero.workout.structure, paceToSeconds(settings.run.thresholdPace))
      : []
  );
  const rows = $derived([
    ...sessions.filter((s) => s !== main),
    ...upcoming.filter((s) => s !== hero && s.workout.sport !== "strength").slice(0, 1),
  ]);
  const restNotes = $derived(
    (todayDay?.workouts ?? []).filter((w) => w.sport === "rest" && !isRestPlaceholder(w))
  );

  function when(date: string): string {
    if (date === today) return m.today.title;
    if (date === tomorrow) return m.today.tomorrow;
    return `${fmt.date(date, "weekdayLong")} ${fmt.date(date, "dayMonth")}`;
  }

  const label = $derived.by(() => {
    if (!hero) return "";
    if (done) return m.today.done;
    if (main) {
      const { workout } = main;
      return workout.sport === "run" ? m.intensity[intensityOf(workout)] : m.sport[workout.sport];
    }
    if (today < firstDate) return m.today.beforePlan(fmt.date(firstDate, "dayMonth"));
    return m.today.restThen(when(hero.day.date));
  });
</script>

<section class="today" aria-label={m.today.title}>
  <span class="muted first-cap">{fmt.date(today, "long")}</span>

  {#if hero}
    {@const { workout, day } = hero}
    <button class="hero {intensityOf(workout)}" onclick={() => onWorkoutClick(workout, day)}>
      <b class="first-cap">{label}</b>
      <span class="figure-l"
        >{parts?.distance || parts?.time || fmt.duration(workout.durationMinutes)}</span
      >
      <span class="name">{workout.name}</span>
      {#if parts?.distance}<span>{m.session.summary("", parts.time, parts.heartrate)}</span>{/if}
      {#if profile.length > 1}
        <span class="profile" aria-hidden="true">
          {#each profile as p, i (i)}<i class={p.zone} style:flex-grow={p.seconds}></i>{/each}
        </span>
      {/if}
    </button>
  {:else}
    <p class="title-m">{m.today.afterPlan}</p>
  {/if}
  {#if restNotes.length}<p class="muted">{restNotes.map((w) => w.name).join(", ")}</p>{/if}

  {#if main && done && !feedback[main.workout.id]}
    {#key main.workout.id}
      <FeedbackForm short onSave={(f) => onSaveFeedback(main.workout.id, f)} />
    {/key}
  {:else if main && done}
    <p class="small muted">{m.session.feedbackLogged}</p>
  {:else if main}
    {#if garminConnected && isGarminConnectSupported(main.workout.sport)}
      {#key main.workout.id}
        <WatchButton {planId} workoutId={main.workout.id} date={today} />
      {/key}
    {:else}
      <button class="btn btn-primary btn-lg" onclick={() => onToggleComplete(main.workout.id)}
        >{m.drawer.markDone}</button
      >
    {/if}
  {/if}

  <div>
    <RecoveryStatus days={recoveryDays} row onDetails={onOpenRecovery} />
    {#each rows as { workout, day } (workout.id)}
      <button class="next" onclick={() => onWorkoutClick(workout, day)}>
        <span class="swatch {intensityOf(workout)}"></span>
        <span class="what">
          <span class="small muted first-cap">{when(day.date)}</span>
          <b>{workout.name}</b>
        </span>
        <span class="num">{fmt.duration(workout.durationMinutes)}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg>
      </button>
    {/each}
  </div>
</section>

<style>
  .today {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .first-cap {
    display: block;
  }
  .first-cap::first-letter {
    text-transform: uppercase;
  }
  .hero {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-1);
    width: 100%;
    padding: var(--space-4);
    border: 0;
    border-radius: var(--radius-m);
    font: inherit;
    text-align: left;
  }
  .hero .figure-l {
    font-size: 64px;
  }
  .name {
    font-size: 21px;
    line-height: 26px;
    font-weight: 680;
    letter-spacing: -0.01em;
    overflow-wrap: anywhere;
  }
  .profile {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    width: 100%;
    height: 64px;
    margin-top: var(--space-3);
  }
  .profile i {
    flex-basis: 0;
    min-width: 2px;
    height: 45%;
    border-radius: 2px 2px 0 0;
    background: currentColor;
    opacity: 0.45;
  }
  .profile .z1 {
    height: 22%;
    opacity: 0.25;
  }
  .profile .z3 {
    height: 70%;
    opacity: 1;
  }
  .profile .z4 {
    height: 85%;
    opacity: 1;
  }
  .profile .z5 {
    height: 100%;
    opacity: 1;
  }
  .hero.z1,
  .swatch.z1 {
    background: var(--z1);
    color: var(--on-z1);
  }
  .hero.z2,
  .swatch.z2 {
    background: var(--z2);
    color: var(--on-z2);
  }
  .hero.z3,
  .swatch.z3 {
    background: var(--z3);
    color: var(--on-z3);
  }
  .hero.z4,
  .swatch.z4 {
    background: var(--z4);
    color: var(--on-z4);
  }
  .hero.z5,
  .swatch.z5 {
    background: var(--z5);
    color: var(--on-z5);
  }
  .hero.race,
  .swatch.race {
    background: var(--race);
    color: var(--on-race);
  }
  .next {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    width: 100%;
    min-height: 64px;
    padding: var(--space-2) 0;
    border: 0;
    border-bottom: 1px solid var(--line);
    background: none;
    font: inherit;
    text-align: left;
  }
  .swatch {
    flex-shrink: 0;
    width: 12px;
    height: 36px;
    border-radius: 3px;
  }
  .what {
    flex: 1;
    min-width: 0;
  }
  .next > .num {
    white-space: nowrap;
  }
  svg {
    flex-shrink: 0;
    width: 20px;
    height: 20px;
    fill: none;
    stroke: var(--ink-muted);
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
</style>
