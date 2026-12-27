<script lang="ts">
  import { followsGoal, formKnown } from "$lib/racePrediction.js";
  import { onMount } from "svelte";
  import { pushState, refreshAll, replaceState } from "$app/navigation";
  import { page } from "$app/state";
  import { base } from "$app/paths";
  import type { PageData } from "./$types";
  import type { TrainingDay, Workout } from "../../../schema/training-plan.js";
  import {
    deriveSettingsFromPlan,
    buildZonesFromSettings,
    buildPreferencesFromSettings,
    type Settings,
  } from "$lib/settings.js";
  import AppBar from "$lib/components/AppBar.svelte";
  import TodayPhone from "$lib/components/TodayPhone.svelte";
  import TodaySection from "$lib/components/TodaySection.svelte";
  import WeekView from "$lib/components/WeekView.svelte";
  import PhaseStrip from "$lib/components/PhaseStrip.svelte";
  import RacePrediction from "$lib/components/RacePrediction.svelte";
  import WorkoutModal from "$lib/components/WorkoutModal.svelte";
  import ActivityModal from "$lib/components/ActivityModal.svelte";
  import SettingsModal from "$lib/components/SettingsModal.svelte";
  import Sheet from "$lib/components/Sheet.svelte";
  import CoachPanel from "$lib/components/CoachPanel.svelte";
  import LoadPanel from "$lib/components/LoadPanel.svelte";
  import RecoverySignals from "$lib/components/RecoverySignals.svelte";
  import { getI18n } from "$lib/i18n/index.js";
  import { getTodayISO } from "$lib/utils.js";
  import { checkWeeks, newFindings } from "$lib/guardrails.js";
  import { guardrailText } from "$lib/guardrailText.js";
  import { runSync } from "$lib/garminSyncClient.js";
  import { matchDay, type FeedbackDraft, type RecordedActivity } from "$lib/trainingLog.js";

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();

  const i18n = getI18n();
  const m = $derived(i18n.m);
  const fmt = $derived(i18n.fmt);

  const settings = $derived(deriveSettingsFromPlan(data.plan));

  // What's on screen lives in the browser's history, so the back button
  // closes a session or returns to the last tab instead of leaving the plan.
  // Refresh with refreshAll: invalidateAll would reset it.
  const view = $derived(page.state.view ?? "today");
  const coachOpen = $derived(page.state.coach ?? false);
  const overlay = $derived(page.state.overlay);

  function go(state: App.PageState) {
    const next = { ...page.state, overlay: undefined, ...state };
    // From an open sheet: it's replaced, going back doesn't reopen it.
    if (overlay) replaceState("", next);
    else pushState("", next);
    if (state.view && state.view !== view) scrollTo(0, 0);
  }
  function closeOverlay() {
    if (page.state.overlay) history.back();
  }

  // The week on show: this one, else week 1 before the plan, else the last.
  const today = getTodayISO();
  function defaultWeek(): number {
    const weeks = data.plan.weeks ?? [];
    const current = weeks.find((w) => w.startDate <= today && today <= w.endDate);
    if (current) return current.weekNumber;
    if (weeks.length && today > weeks[weeks.length - 1].endDate) {
      return weeks[weeks.length - 1].weekNumber;
    }
    return weeks[0]?.weekNumber ?? 1;
  }
  let selectedWeek = $state(defaultWeek());

  let errorMessage = $state<string | null>(null);

  type ModalState =
    | { mode: "view" | "edit"; workout: Workout; day: TrainingDay }
    | { mode: "create"; day: TrainingDay }
    | null;

  let modalState = $state<ModalState>(null);
  // A message to start the coach chat with (a week's review, a recovery signal).
  let coachRequest = $state<{ id: number; text: string } | null>(null);
  // An activity that matched nothing in the plan, opened for its details.
  let openActivity = $state<RecordedActivity | null>(null);

  // Pull new Garmin activities/recovery data when the plan is opened. The
  // server skips this if the last sync is under 6h old or Garmin isn't
  // connected; otherwise it runs in the background and the page refreshes
  // once it's done.
  let garminSyncing = $state(false);
  onMount(() => {
    runSync(false, () => (garminSyncing = true))
      .then((state) => (state ? refreshAll() : undefined))
      .catch(() => {
        // Best-effort: Settings -> Garmin shows the sync state and any error.
      })
      .finally(() => (garminSyncing = false));
  });

  async function feedbackRequest(workoutId: string, init: RequestInit) {
    const res = await fetch(`${workoutsUrl(workoutId)}/feedback`, init);
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(body?.message ?? `Request failed (${res.status})`);
    }
    await refreshAll();
  }

  async function handleSaveFeedback(workoutId: string, feedback: FeedbackDraft) {
    await feedbackRequest(workoutId, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(feedback),
    });
    // The server marked it completed; reflect that in the open modal too.
    if (modalState && modalState.mode !== "create" && modalState.workout.id === workoutId) {
      modalState = { ...modalState, workout: { ...modalState.workout, completed: true } };
    }
  }

  async function handleDeleteFeedback(workoutId: string) {
    await feedbackRequest(workoutId, { method: "DELETE" });
  }

  function weekDates(date: string): string[] {
    const week = data.plan.weeks?.find((w) => w.startDate <= date && date <= w.endDate);
    return (week?.days ?? []).map((d) => d.date);
  }

  const planDateRange = $derived.by(() => {
    const dates = (data.plan.weeks ?? []).flatMap((w) => (w.days ?? []).map((d) => d.date)).sort();
    return { min: dates[0] ?? "", max: dates[dates.length - 1] ?? "" };
  });

  async function request(path: string, init: RequestInit) {
    errorMessage = null;
    try {
      const res = await fetch(path, init);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message ?? m.common.requestFailed(res.status));
      }
      await refreshAll();
      return await res.json();
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : m.common.somethingWrong;
      throw err;
    }
  }

  function workoutsUrl(workoutId?: string) {
    const path = `${base}/plans/${page.params.id}/workouts`;
    return workoutId ? `${path}/${workoutId}` : path;
  }

  function handleWorkoutClick(workout: Workout, day: TrainingDay) {
    modalState = { mode: "view", workout, day };
    go({ overlay: "workout" });
  }

  function handleAddWorkout(day: TrainingDay) {
    modalState = { mode: "create", day };
    go({ overlay: "workout" });
  }

  /** What moving a session would do to the plan, as the guardrails see it. */
  function moveWarnings(workoutId: string, newDate: string): string[] {
    const weeks = data.plan.weeks ?? [];
    const all = weeks.flatMap((w) => (w.days ?? []).flatMap((d) => d.workouts ?? []));
    const workout = all.find((w) => w.id === workoutId);
    if (!workout) return [];
    const moved = weeks.map((w) => ({
      ...w,
      days: (w.days ?? []).map((d) => {
        const kept = (d.workouts ?? []).filter((x) => x.id !== workoutId);
        return { ...d, workouts: d.date === newDate ? [...kept, workout] : kept };
      }),
    }));
    return newFindings(checkWeeks(weeks, data.guardrails), checkWeeks(moved, data.guardrails)).map(
      (f) => guardrailText(f, m, fmt)
    );
  }

  function handleWorkoutMove(workoutId: string, newDate: string) {
    request(workoutsUrl(workoutId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "move", newDate }),
    });
  }

  async function handleMoveFromModal(workoutId: string, newDate: string) {
    try {
      await request(workoutsUrl(workoutId), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "move", newDate }),
      });
    } catch {
      // request() already put the message in the error banner
    } finally {
      // Close even on failure: the sheet would hide the error banner.
      closeOverlay();
    }
  }

  async function handleToggleComplete(workoutId: string) {
    await request(workoutsUrl(workoutId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "toggle-complete" }),
    });
    // Reflect the toggle immediately in the open modal instead of closing it.
    if (modalState && modalState.mode === "view" && modalState.workout.id === workoutId) {
      modalState = {
        ...modalState,
        workout: { ...modalState.workout, completed: !modalState.workout.completed },
      };
    }
  }

  async function handleSave(updates: Partial<Workout>, date: string) {
    if (!modalState) return;

    if (modalState.mode === "create") {
      await request(workoutsUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, workout: updates }),
      });
    } else {
      await request(workoutsUrl(modalState.workout.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "edit", updates }),
      });
    }
    closeOverlay();
  }

  async function handleDelete(workoutId: string) {
    await request(workoutsUrl(workoutId), { method: "DELETE" });
    modalState = null;
    closeOverlay();
  }

  function handleGoalChange(goalSeconds: number) {
    return request(`${base}/plans/${page.params.id}/goal`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goalSeconds }),
    });
  }

  async function handleSettingsChange(newSettings: Settings) {
    await request(`${base}/plans/${page.params.id}/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        preferences: buildPreferencesFromSettings(newSettings),
        zones: buildZonesFromSettings(newSettings),
      }),
    });
  }

  const planTotals = $derived.by(() => {
    let minutes = 0;
    let sessions = 0;
    let done = 0;
    for (const w of data.plan.weeks ?? []) {
      for (const d of w.days ?? []) {
        for (const x of d.workouts ?? []) {
          if (x.sport === "rest") continue;
          sessions++;
          if (x.sport !== "race") minutes += x.durationMinutes ?? 0;
        }
      }
    }
    // Done as the week reviews count it: ticked, or recorded on the watch.
    for (const r of Object.values(data.weekReviews)) done += r.sessions.done;
    return { minutes, sessions, done };
  });

  function askCoach(text: string) {
    coachRequest = { id: Date.now(), text };
    go({ coach: true });
  }

  function handleExportPlan() {
    const blob = new Blob([JSON.stringify(data.plan, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${data.plan.meta.id}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
</script>

<svelte:head>
  <title>{data.plan.meta.event} · Yatric</title>
</svelte:head>

<AppBar
  plan={data.plan}
  {view}
  onView={(v, coach = coachOpen) => (v !== view || coach !== coachOpen) && go({ view: v, coach })}
  {coachOpen}
  onToggleCoach={() => go({ coach: !coachOpen })}
  onSettings={() => go({ overlay: "settings" })}
/>

<div class="layout" class:coach-open={coachOpen}>
  <main>
    {#if errorMessage}
      <div class="notice error" role="alert">{errorMessage}</div>
    {/if}

    {#if view === "today" || view === "week"}
      <!-- One page on a wide screen, two tabs on a phone. -->
      <div class="phone" class:off={view !== "today"}>
        <TodayPhone
          plan={data.plan}
          planId={page.params.id ?? ""}
          activitiesByDate={data.activitiesByDate}
          feedback={data.feedback}
          {settings}
          recoveryDays={data.load?.days ?? []}
          garminConnected={data.garminConnected}
          onWorkoutClick={handleWorkoutClick}
          onOpenRecovery={() => go({ overlay: "recovery" })}
          onToggleComplete={handleToggleComplete}
          onSaveFeedback={handleSaveFeedback}
        />
      </div>
      <div class="wide">
        <TodaySection
          plan={data.plan}
          activitiesByDate={data.activitiesByDate}
          feedback={data.feedback}
          prediction={data.prediction}
          {settings}
          recoveryDays={data.load?.days ?? []}
          onWorkoutClick={handleWorkoutClick}
          onAskCoach={askCoach}
          onOpenRecovery={() => go({ view: "recovery" })}
          onGoalChange={handleGoalChange}
        />
      </div>
      <div class="week" class:off={view === "today"}>
        <WeekView
          plan={data.plan}
          bind:selected={selectedWeek}
          activitiesByDate={data.activitiesByDate}
          feedback={data.feedback}
          {settings}
          weekReviews={data.weekReviews}
          onWorkoutClick={handleWorkoutClick}
          onWorkoutMove={handleWorkoutMove}
          onAddWorkout={handleAddWorkout}
          onActivityClick={(activity) => {
            openActivity = activity;
            go({ overlay: "activity" });
          }}
          onReviewWeek={(week) =>
            askCoach(
              m.week.reviewMessage(
                week.weekNumber,
                fmt.date(week.startDate, "dayMonth"),
                fmt.date(week.endDate, "dayMonth")
              )
            )}
        />
      </div>
      <section class="strip wide">
        <h2 class="title-m">{m.plan.title}</h2>
        <PhaseStrip
          plan={data.plan}
          weekReviews={data.weekReviews}
          onSelect={(n) => (selectedWeek = n)}
        />
      </section>
    {:else if view === "plan"}
      <section class="plan-view">
        <h2 class="title-m">{m.plan.title}</h2>
        <dl class="stats">
          <div>
            <dt>{m.plan.weeks}</dt>
            <dd class="figure-m">{data.plan.meta.totalWeeks ?? data.plan.weeks.length}</dd>
          </div>
          <div>
            <dt>{m.plan.hours}</dt>
            <dd class="figure-m">{fmt.duration(planTotals.minutes)}</dd>
          </div>
          <div>
            <dt>{m.plan.done}</dt>
            <dd class="figure-m">
              {planTotals.done}<span class="of">/{planTotals.sessions}</span>
            </dd>
          </div>
        </dl>
        <PhaseStrip
          plan={data.plan}
          weekReviews={data.weekReviews}
          onSelect={(n) => {
            selectedWeek = n;
            go({ view: "week" });
          }}
        />
        <p class="small muted">{m.plan.barHeight}</p>
        {#if data.prediction}
          <div class="prediction">
            <RacePrediction
              prediction={data.prediction}
              followed={data.plan.zones?.run?.pace?.followed}
              {settings}
              onGoalChange={handleGoalChange}
            />
          </div>
        {/if}
      </section>
    {:else if data.load}
      <LoadPanel load={data.load} planStartDate={data.plan.meta.planStartDate}>
        <RecoverySignals days={data.load.days} onAskCoach={askCoach} />
      </LoadPanel>
    {:else}
      <section class="plan-view">
        <h2 class="title-m">{m.recovery.title}</h2>
        <p class="muted">{m.recovery.empty}</p>
      </section>
    {/if}
  </main>

  <CoachPanel
    planId={page.params.id ?? ""}
    request={coachRequest}
    bind:open={() => coachOpen, (open) => open !== coachOpen && go({ coach: open })}
    onPlanChanged={() => refreshAll()}
  />
</div>

{#if garminSyncing}
  <div class="sync-pill" role="status">{m.sync.syncing}</div>
{/if}

{#if overlay === "workout" && modalState}
  <WorkoutModal
    workout={modalState.mode === "create" ? null : modalState.workout}
    day={modalState.day}
    mode={modalState.mode}
    planId={page.params.id ?? ""}
    {settings}
    followsGoal={(target) => followsGoal(data.plan, target)}
    onClose={closeOverlay}
    onToggleComplete={handleToggleComplete}
    onSave={handleSave}
    onDelete={handleDelete}
    onMove={handleMoveFromModal}
    {planDateRange}
    weekDates={weekDates(modalState.day.date)}
    {moveWarnings}
    feedback={modalState.mode === "create" ? undefined : data.feedback[modalState.workout.id]}
    recordedActivities={modalState.mode === "create"
      ? []
      : (matchDay(modalState.day.workouts ?? [], data.activitiesByDate[modalState.day.date] ?? [])
          .byWorkout[modalState.workout.id] ?? [])}
    onSaveFeedback={handleSaveFeedback}
    onDeleteFeedback={handleDeleteFeedback}
  />
{/if}

{#if overlay === "activity" && openActivity}
  <ActivityModal activity={openActivity} {settings} onClose={closeOverlay} />
{/if}

{#if overlay === "recovery" && data.load}
  <Sheet title={m.recovery.title} onClose={closeOverlay}>
    <LoadPanel load={data.load} planStartDate={data.plan.meta.planStartDate} heading={false}>
      <RecoverySignals days={data.load.days} onAskCoach={askCoach} />
    </LoadPanel>
  </Sheet>
{/if}

{#if overlay === "settings"}
  <SettingsModal
    {settings}
    plan={data.plan}
    formDriven={formKnown(data.prediction)}
    onClose={closeOverlay}
    onChange={handleSettingsChange}
    onExportPlan={handleExportPlan}
    onGarminSynced={() => refreshAll()}
  />
{/if}

<style>
  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-height: calc(100dvh - 57px - var(--safe-top) - var(--safe-bottom));
  }
  .layout.coach-open {
    grid-template-columns: minmax(0, 1fr) var(--coach-width);
  }
  main {
    display: flex;
    flex-direction: column;
    gap: var(--space-12);
    width: 100%;
    max-width: 1280px;
    margin-inline: auto;
    min-width: 0;
    padding: var(--space-8) var(--space-8) var(--space-12);
  }

  .phone {
    display: none;
  }

  .strip {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .plan-view {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
  }
  .stats {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-6) var(--space-12);
  }
  .stats div {
    display: flex;
    flex-direction: column-reverse;
    gap: var(--space-1);
  }
  .stats dt {
    font-size: 13px;
    color: var(--ink-muted);
  }
  .of {
    font-size: 0.55em;
    color: var(--ink-muted);
  }
  .prediction {
    padding-top: var(--space-8);
    border-top: 1px solid var(--line);
  }

  .sync-pill {
    position: fixed;
    left: var(--space-4);
    bottom: var(--space-4);
    z-index: 40;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-pill);
    background: var(--sheet);
    box-shadow: var(--shadow-float);
    color: var(--ink-muted);
    font-size: 13px;
    pointer-events: none;
  }

  @media (max-width: 1200px) {
    .layout.coach-open {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 800px) {
    main {
      gap: var(--space-6);
      padding: var(--space-4) var(--space-4) calc(56px + var(--space-6));
    }
    .phone {
      display: block;
    }
    .wide,
    .off {
      display: none;
    }
    .plan-view {
      gap: var(--space-6);
    }
    .sync-pill {
      bottom: calc(56px + var(--space-2) + var(--safe-bottom));
    }
  }
</style>
