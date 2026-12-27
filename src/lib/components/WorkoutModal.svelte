<script lang="ts">
  import { untrack } from "svelte";
  import type {
    IntensityTarget,
    Workout,
    TrainingDay,
    Sport,
    WorkoutType,
  } from "../../schema/training-plan.js";
  import { paceToSeconds, type Settings } from "../settings.js";
  import type { FeedbackDraft, RecordedActivity, WorkoutFeedback } from "../trainingLog.js";
  import { getI18n } from "../i18n/index.js";
  import { distance as formatDistance, activityParts, stepParts } from "../format.js";
  import { intensityOf, workoutProfile } from "../intensity.js";
  import { isGarminConnectSupported } from "../garminSports.js";
  import { getTodayISO } from "../utils.js";
  import ActivityAnalysis from "./ActivityAnalysis.svelte";
  import FeedbackForm from "./FeedbackForm.svelte";
  import Sheet from "./Sheet.svelte";
  import WatchButton from "./WatchButton.svelte";
  import {
    exportWorkout,
    getAvailableFormats,
    isZwoSupported,
    isFitSupported,
    isErgSupported,
    type ExportFormat,
  } from "../export/index.js";

  type Mode = "view" | "edit" | "create";

  interface Props {
    workout: Workout | null; // null for create mode
    day: TrainingDay;
    settings: Settings;
    /** Whether a pace follows the goal; the others follow form. */
    followsGoal: (target: IntensityTarget) => boolean;
    planId: string;
    mode?: Mode;
    onClose: () => void;
    onToggleComplete: (workoutId: string) => void;
    /** `date` is the day picked for a new session. */
    onSave: (updates: Partial<Workout>, date: string) => void;
    onDelete: (workoutId: string) => void;
    // Tap-friendly alternative to dragging a card onto another day, which
    // doesn't work on touch screens. Bounds limit the date picker to the plan.
    onMove: (workoutId: string, newDate: string) => void;
    planDateRange: { min: string; max: string };
    /** The dates of the workout's week, for moving it in one tap. */
    weekDates: string[];
    /** What the guardrails say of that move, in the athlete's words. */
    moveWarnings: (workoutId: string, newDate: string) => string[];
    feedback?: WorkoutFeedback;
    /** Garmin activities matched to this workout (see matchDay). */
    recordedActivities: RecordedActivity[];
    /** Rejects with a user-facing message on failure. */
    onSaveFeedback: (workoutId: string, feedback: FeedbackDraft) => Promise<void>;
    onDeleteFeedback: (workoutId: string) => Promise<void>;
  }

  const i18n = getI18n();
  const m = $derived(i18n.m);
  const fmt = $derived(i18n.fmt);

  let {
    workout,
    day,
    settings,
    followsGoal,
    planId,
    mode = "view",
    onClose,
    onToggleComplete,
    onSave,
    onDelete,
    onMove,
    planDateRange,
    weekDates,
    moveWarnings,
    feedback,
    recordedActivities,
    onSaveFeedback,
    onDeleteFeedback,
  }: Props = $props();

  let editingFeedback = $state(false);

  // Use untrack to explicitly capture initial values (these are intentional local copies)
  let currentMode = $state<Mode>(untrack(() => mode));
  let showDeleteConfirm = $state(false);
  let showMovePanel = $state(false);
  let moveDate = $state(untrack(() => day.date));
  let createDate = $state(untrack(() => day.date));
  let showMenu = $state(false);
  let exportStatus = $state<{ message: string; isError: boolean } | null>(null);

  // Editable fields - intentionally capture initial values only
  let editSport = $state<Sport>(untrack(() => workout?.sport || "run"));
  let editType = $state<WorkoutType>(untrack(() => workout?.type || "endurance"));
  let editName = $state(untrack(() => workout?.name || ""));
  let editDescription = $state(untrack(() => workout?.description || ""));
  let editDuration = $state(untrack(() => workout?.durationMinutes?.toString() || ""));
  let editDistance = $state(untrack(() => workout?.distanceMeters?.toString() || ""));
  let editZone = $state(untrack(() => workout?.primaryZone || ""));
  let editStructure = $state(untrack(() => workout?.humanReadable || ""));

  const sports: Sport[] = ["swim", "bike", "run", "ski", "strength", "brick", "race", "rest"];
  const workoutTypes: WorkoutType[] = [
    "rest",
    "recovery",
    "endurance",
    "tempo",
    "threshold",
    "intervals",
    "vo2max",
    "sprint",
    "race",
    "brick",
    "technique",
    "openwater",
    "hills",
    "long",
  ];

  /** Escape steps back before it closes. */
  function handleEscape() {
    if (showDeleteConfirm) showDeleteConfirm = false;
    else if (showMenu) showMenu = false;
    else if (showMovePanel) showMovePanel = false;
    else if (currentMode === "edit") currentMode = "view";
    else onClose();
  }

  function startEdit() {
    showMenu = false;
    editSport = workout?.sport || "run";
    editType = workout?.type || "endurance";
    editName = workout?.name || "";
    editDescription = workout?.description || "";
    editDuration = workout?.durationMinutes?.toString() || "";
    editDistance = workout?.distanceMeters?.toString() || "";
    editZone = workout?.primaryZone || "";
    editStructure = workout?.humanReadable || "";
    currentMode = "edit";
  }

  function cancelEdit() {
    if (mode === "create") {
      onClose();
    } else {
      currentMode = "view";
    }
  }

  function handleSave() {
    const updates: Partial<Workout> = {
      sport: editSport,
      type: editType,
      name: editName,
      description: editDescription,
      durationMinutes: editDuration ? parseInt(editDuration) : undefined,
      distanceMeters: editDistance ? parseInt(editDistance) : undefined,
      primaryZone: editZone || undefined,
      humanReadable: editStructure || undefined,
    };
    onSave(updates, createDate);
    if (mode !== "create") {
      currentMode = "view";
    }
  }

  function handleDelete() {
    if (workout) {
      onDelete(workout.id);
    }
  }

  async function handleExport(format: ExportFormat) {
    if (!workout) return;
    showMenu = false;
    exportStatus = { message: m.drawer.exporting, isError: false };

    const result = await exportWorkout(workout, format, settings);

    if (result.success) {
      exportStatus = { message: m.drawer.downloaded(result.filename ?? ""), isError: false };
    } else {
      exportStatus = { message: result.error || m.drawer.exportFailed, isError: true };
    }

    setTimeout(() => {
      exportStatus = null;
    }, 3000);
  }

  const availableFormats = $derived(workout ? getAvailableFormats(workout.sport) : []);
  const EXPORTS = $derived<Partial<Record<ExportFormat, string>>>({
    zwo: m.drawer.exportZwo,
    fit: m.drawer.exportFit,
    mrc: m.drawer.exportMrc,
  });

  // Derive displayed workout (for view mode)
  const displayWorkout = $derived(
    workout ||
      ({
        id: "",
        sport: editSport,
        type: editType,
        name: editName,
        description: editDescription,
        durationMinutes: editDuration ? parseInt(editDuration) : undefined,
        distanceMeters: editDistance ? parseInt(editDistance) : undefined,
        primaryZone: editZone,
        humanReadable: editStructure,
        completed: false,
      } as Workout)
  );

  const intensity = $derived(intensityOf(displayWorkout));
  const kindLabel = $derived(
    displayWorkout.sport === "run"
      ? m.intensity[intensity]
      : (m.sport[displayWorkout.sport] ?? displayWorkout.sport)
  );
  const profile = $derived(
    workoutProfile(
      displayWorkout.structure,
      displayWorkout.sport === "run" ? paceToSeconds(settings.run.thresholdPace) : undefined
    )
  );
  const profileMinutes = $derived(Math.round(profile.reduce((s, p) => s + p.seconds, 0) / 60));
  const warnings = $derived(
    showMovePanel && workout && moveDate && moveDate !== day.date
      ? moveWarnings(workout.id, moveDate)
      : []
  );
  const canSend = $derived(
    workout &&
      !displayWorkout.completed &&
      day.date >= getTodayISO() &&
      isGarminConnectSupported(displayWorkout.sport)
  );
  // The block picked in the profile, whose length and pace show beneath it.
  let picked = $state<number | null>(null);
  const pickedStep = $derived(picked === null ? null : profile[picked]);
  const pickedParts = $derived(
    pickedStep
      ? stepParts(pickedStep.step, pickedStep.seconds, displayWorkout.sport, settings, fmt, m)
      : null
  );
</script>

{#snippet menuButton()}
  {#if workout && currentMode === "view"}
    <button
      class="btn btn-ghost btn-icon more"
      aria-label={m.drawer.more}
      aria-expanded={showMenu}
      onclick={() => (showMenu = !showMenu)}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" /></svg>
    </button>
  {/if}
{/snippet}

<Sheet
  title={currentMode === "view"
    ? displayWorkout.name
    : currentMode === "create"
      ? m.drawer.newWorkout
      : m.drawer.editWorkout}
  eyebrow={currentMode === "view"
    ? m.drawer.meta(fmt.date(day.date, "long"), kindLabel)
    : currentMode === "edit"
      ? fmt.date(day.date, "long")
      : undefined}
  {onClose}
  onEscape={handleEscape}
  actions={menuButton}
>
  {#if showMenu}
    <div class="menu">
      <button
        onclick={() => {
          showMenu = false;
          showMovePanel = true;
        }}>{m.drawer.move}</button
      >
      <button onclick={startEdit}>{m.common.edit}</button>
      {#each availableFormats as format (format)}
        <button onclick={() => handleExport(format)}
          >{m.drawer.export} <span class="muted">{EXPORTS[format]}</span></button
        >
      {/each}
      <button
        class="danger"
        onclick={() => {
          showMenu = false;
          showDeleteConfirm = true;
        }}>{m.common.delete}</button
      >
    </div>
  {/if}

  {#if showDeleteConfirm}
    <div class="confirm notice warn" role="alertdialog" aria-label={m.drawer.deleteConfirm}>
      <span>{m.drawer.deleteConfirm}</span>
      <div class="row">
        <button class="btn btn-sm btn-danger" onclick={handleDelete}>{m.common.delete}</button>
        <button class="btn btn-ghost btn-sm" onclick={() => (showDeleteConfirm = false)}
          >{m.common.cancel}</button
        >
      </div>
    </div>
  {/if}

  {#if exportStatus}
    <p class="notice" class:error={exportStatus.isError} role="status">{exportStatus.message}</p>
  {/if}

  {#if showMovePanel && currentMode === "view"}
    <section>
      <h3 class="title-s">{m.drawer.moveTo}</h3>
      <div class="days">
        {#each weekDates as date (date)}
          <button class="chip" aria-pressed={moveDate === date} onclick={() => (moveDate = date)}
            >{fmt.date(date, "weekday")}</button
          >
        {/each}
      </div>
      <label class="field">
        {m.drawer.otherDate}
        <input
          type="date"
          class="input"
          min={planDateRange.min}
          max={planDateRange.max}
          bind:value={moveDate}
        />
      </label>
      {#each warnings as w (w)}<p class="notice warn">{w}</p>{/each}
    </section>
  {:else if currentMode === "view"}
    {#if displayWorkout.durationMinutes || displayWorkout.distanceMeters}
      <div class="figures">
        {#if displayWorkout.durationMinutes}
          <div class="figure">
            <span class="figure-m">{fmt.duration(displayWorkout.durationMinutes)}</span>
            <span class="small muted">{m.drawer.duration}</span>
          </div>
        {/if}
        {#if displayWorkout.distanceMeters}
          <div class="figure">
            <span class="figure-m"
              >{formatDistance(
                displayWorkout.distanceMeters,
                displayWorkout.sport,
                settings,
                fmt
              )}</span
            >
            <span class="small muted">{m.drawer.distance}</span>
          </div>
        {/if}
      </div>
    {/if}

    {#if profile.length > 1}
      <div>
        <div
          class="profile"
          class:picking={picked !== null}
          role="group"
          aria-label={m.drawer.profile(profileMinutes)}
        >
          {#each profile as p, i (i)}
            {@const parts = stepParts(p.step, p.seconds, displayWorkout.sport, settings, fmt, m)}
            <button
              type="button"
              class="step {p.zone}"
              class:on={picked === i}
              style:flex-grow={p.seconds}
              aria-pressed={picked === i}
              aria-label={[parts.name, parts.length, parts.target].filter(Boolean).join(", ")}
              onclick={() => (picked = picked === i ? null : i)}
            ></button>
          {/each}
        </div>
        <div class="profile-legend num">
          <span>0</span><span>{Math.round(profileMinutes / 2)} min</span><span
            >{profileMinutes} min</span
          >
        </div>
        {#if pickedStep && pickedParts}
          <div class="picked">
            <span class="picked-name first-cap"
              >{pickedParts.name}{#if pickedStep.round}<span class="muted"
                  >, {m.drawer.round(pickedStep.round[0], pickedStep.round[1])}</span
                >{/if}</span
            >
            <span class="num">
              <strong>{pickedParts.length}</strong>{#if pickedParts.time}<span class="muted"
                  >, {m.drawer.about(pickedParts.time)}</span
                >{/if}
            </span>
            {#if pickedParts.target}
              <span class="num">{pickedParts.target}</span>
              {#if pickedStep.step.intensity.unit === "pace_zone"}
                <span class="small muted"
                  >{followsGoal(pickedStep.step.intensity)
                    ? m.drawer.paceFromGoal
                    : m.drawer.paceFromForm}</span
                >
              {/if}
            {/if}
          </div>
        {/if}
      </div>
    {/if}

    {#if displayWorkout.humanReadable}
      <section>
        <h3 class="title-s">{m.drawer.steps}</h3>
        <p class="steps">{displayWorkout.humanReadable.replace(/\\n/g, "\n")}</p>
      </section>
    {/if}

    {#if recordedActivities.length > 0}
      <section>
        <h3 class="title-s">{m.drawer.recorded}</h3>
        {#each recordedActivities as activity (activity.id)}
          {@const p = activityParts(activity, settings, fmt)}
          <div class="recorded">
            <span>{activity.name ?? activity.sportType}</span>
            <span class="muted num">{m.session.summary(p.distance, p.time, p.heartrate)}</span>
          </div>
          <ActivityAnalysis {activity} {settings} />
        {/each}
      </section>
    {/if}

    {#if workout}
      <section class="feedback">
        <h3 class="title-s">{m.drawer.howDidItGo}</h3>

        {#if editingFeedback}
          <FeedbackForm
            {feedback}
            onSave={(f) => onSaveFeedback(workout.id, f)}
            onDelete={() => onDeleteFeedback(workout.id)}
            onDone={() => (editingFeedback = false)}
          />
          {#if !displayWorkout.completed}
            <p class="small muted">{m.drawer.saveAlsoMarks}</p>
          {/if}
        {:else if feedback}
          <div class="chips">
            {#if feedback.rpe}
              <span class="pill">{m.week.rpe(String(feedback.rpe))}</span>
            {/if}
            {#if feedback.feeling}
              <span class="pill">{m.drawer.feelings[feedback.feeling]}</span>
            {/if}
            {#if feedback.pain}
              <span class="pill pain">{m.drawer.painPill(feedback.painNotes ?? null)}</span>
            {/if}
          </div>
          {#if feedback.notes}
            <p class="description">{feedback.notes}</p>
          {/if}
          <div>
            <button class="btn btn-sm" onclick={() => (editingFeedback = true)}
              >{m.common.edit}</button
            >
          </div>
        {:else}
          <div>
            <button class="btn btn-sm" onclick={() => (editingFeedback = true)}
              >{m.drawer.logHowItWent}</button
            >
          </div>
        {/if}
      </section>
    {/if}
  {:else}
    <div class="form">
      {#if currentMode === "create"}
        <label class="field">
          {m.drawer.date}
          <input
            type="date"
            class="input"
            min={planDateRange.min}
            max={planDateRange.max}
            required
            bind:value={createDate}
          />
        </label>
      {/if}
      <div class="pair">
        <label class="field" for="edit-sport">
          {m.drawer.sport}
          <select id="edit-sport" class="input" bind:value={editSport}>
            {#each sports as s (s)}
              <option value={s}>{m.sport[s] ?? s}</option>
            {/each}
          </select>
        </label>
        <label class="field" for="edit-type">
          {m.drawer.type}
          <select id="edit-type" class="input" bind:value={editType}>
            {#each workoutTypes as t (t)}
              <option value={t}>{m.workoutType[t] ?? t}</option>
            {/each}
          </select>
        </label>
      </div>
      <label class="field" for="edit-name">
        {m.drawer.name}
        <input
          id="edit-name"
          type="text"
          class="input"
          bind:value={editName}
          placeholder={m.drawer.namePlaceholder}
        />
      </label>
      <label class="field" for="edit-description">
        {m.drawer.description}
        <textarea
          id="edit-description"
          class="input"
          bind:value={editDescription}
          placeholder={m.drawer.descriptionPlaceholder}
          rows="2"
        ></textarea>
      </label>
      <div class="pair">
        <label class="field" for="edit-duration">
          {m.drawer.durationMinutes}
          <input
            id="edit-duration"
            type="number"
            class="input"
            bind:value={editDuration}
            placeholder="60"
          />
        </label>
        <label class="field" for="edit-distance">
          {m.drawer.distanceMeters}
          <input
            id="edit-distance"
            type="number"
            class="input"
            bind:value={editDistance}
            placeholder="10000"
          />
        </label>
      </div>
      <label class="field" for="edit-zone">
        {m.drawer.zone}
        <input
          id="edit-zone"
          type="text"
          class="input"
          bind:value={editZone}
          placeholder={m.drawer.zonePlaceholder}
        />
      </label>
      <label class="field" for="edit-structure">
        {m.drawer.structure}
        <textarea
          id="edit-structure"
          class="input"
          bind:value={editStructure}
          placeholder={m.drawer.structurePlaceholder}
          rows="5"
        ></textarea>
      </label>
    </div>
  {/if}

  {#snippet footer()}
    {#if currentMode !== "view"}
      <button
        class="btn btn-primary btn-lg"
        onclick={handleSave}
        disabled={!editName || !createDate}
        >{currentMode === "create" ? m.drawer.add : m.drawer.saveChanges}</button
      >
      <button class="btn btn-ghost" onclick={cancelEdit}>{m.common.cancel}</button>
    {:else if showMovePanel}
      <button
        class="btn btn-primary btn-lg"
        disabled={!moveDate || moveDate === day.date}
        onclick={() => onMove(displayWorkout.id, moveDate)}
        >{warnings.length ? m.drawer.moveAnyway : m.drawer.move}</button
      >
      <button class="btn btn-ghost" onclick={() => (showMovePanel = false)}
        >{m.common.cancel}</button
      >
    {:else}
      {#if canSend}
        <WatchButton {planId} workoutId={displayWorkout.id} date={day.date} />
      {/if}
      <button
        class="btn btn-lg"
        class:btn-primary={!canSend && !displayWorkout.completed}
        onclick={() => onToggleComplete(displayWorkout.id)}
        >{displayWorkout.completed ? m.drawer.markUndone : m.drawer.markDone}</button
      >
    {/if}
  {/snippet}
</Sheet>

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .figures {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-4) var(--space-8);
  }
  .figure {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .profile {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 72px;
    padding: var(--space-2);
    border-radius: var(--radius-s);
    background: var(--sunk);
  }
  .step {
    flex-basis: 0;
    min-width: 3px;
    padding: 0;
    border: 0;
    border-radius: 2px 2px 0 0;
    background: var(--z2);
    cursor: pointer;
    transition: opacity var(--transition-fast);
  }
  .step:hover {
    filter: brightness(1.1);
  }
  .picking .step:not(.on) {
    opacity: 0.45;
  }
  .step.on {
    box-shadow: 0 0 0 2px var(--ink);
  }
  .step.z1 {
    height: 20%;
    background: var(--z1);
  }
  .step.z2 {
    height: 38%;
  }
  .step.z3 {
    height: 58%;
    background: var(--z3);
  }
  .step.z4 {
    height: 78%;
    background: var(--z4);
  }
  .step.z5 {
    height: 100%;
    background: var(--z5);
  }
  .profile-legend {
    display: flex;
    justify-content: space-between;
    margin-top: var(--space-1);
    font-size: 12px;
    color: var(--ink-muted);
  }
  .description {
    max-width: 65ch;
  }
  .picked {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-1) var(--space-4);
    margin-top: var(--space-3);
    padding: var(--space-3) var(--space-4);
    border-radius: var(--radius-s);
    background: var(--sunk);
  }
  .picked-name {
    flex-basis: 100%;
    font-weight: 650;
  }
  .steps {
    max-width: 65ch;
    white-space: pre-wrap;
  }
  .recorded {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--space-1) var(--space-4);
    font-weight: 600;
  }
  .pill {
    padding: 4px var(--space-3);
    border-radius: var(--radius-pill);
    background: var(--sunk);
    font-size: 13px;
    font-weight: 560;
  }
  .pill.pain {
    background: var(--danger-soft);
    color: var(--danger);
  }
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-4);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .confirm {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
  }

  .first-cap::first-letter {
    text-transform: uppercase;
  }
  .more svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 3.5;
    stroke-linecap: round;
  }
  .menu {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-m);
    overflow: hidden;
  }
  .menu button {
    min-height: 48px;
    padding: 0 var(--space-4);
    border: 0;
    background: none;
    font: inherit;
    text-align: left;
  }
  .menu button + button {
    border-top: 1px solid var(--line);
  }
  .menu button:hover {
    background: var(--sunk);
  }
  .menu .danger {
    color: var(--danger);
  }
  .days {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: var(--space-1);
  }
  .days .chip {
    height: 48px;
    padding: 0;
    border-radius: var(--radius-s);
  }
</style>
