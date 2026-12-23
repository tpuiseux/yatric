<script lang="ts">
  import { untrack } from "svelte";
  import {
    FEELINGS,
    type Feeling,
    type FeedbackDraft,
    type WorkoutFeedback,
  } from "../trainingLog.js";
  import { getI18n } from "../i18n/index.js";

  /** How a session went: effort, feeling, pain, notes. */
  interface Props {
    feedback?: WorkoutFeedback;
    /** Without the notes, to fit under today's session on a phone. */
    short?: boolean;
    /** Rejects with a user-facing message on failure. */
    onSave: (feedback: FeedbackDraft) => Promise<void>;
    onDelete?: () => Promise<void>;
    /** Saved, removed or cancelled; no Cancel button without it. */
    onDone?: () => void;
  }

  let { feedback, short = false, onSave, onDelete, onDone }: Props = $props();

  const i18n = getI18n();
  const m = $derived(i18n.m);

  // Local copies: the form starts from what was logged.
  let rpe = $state(untrack(() => feedback?.rpe ?? null));
  let feeling = $state<Feeling | null>(untrack(() => feedback?.feeling ?? null));
  let pain = $state(untrack(() => feedback?.pain ?? false));
  let painNotes = $state(untrack(() => feedback?.painNotes ?? ""));
  let notes = $state(untrack(() => feedback?.notes ?? ""));
  let saving = $state(false);
  let errorText = $state<string | null>(null);

  const isEmpty = $derived(rpe === null && feeling === null && !pain && !notes.trim());

  async function submit(action: () => Promise<void>, failed: string) {
    if (saving) return;
    saving = true;
    errorText = null;
    try {
      await action();
      onDone?.();
    } catch (err) {
      errorText = err instanceof Error ? err.message : failed;
    } finally {
      saving = false;
    }
  }

  const save = () =>
    submit(
      () =>
        onSave({
          rpe,
          feeling,
          pain,
          painNotes: pain ? painNotes.trim() || null : null,
          notes: notes.trim() || null,
        }),
      m.drawer.couldNotSave
    );
</script>

<div class="form">
  <div class="field">
    <span>{m.drawer.effort}</span>
    <div class="rpe" role="group" aria-label={m.drawer.effortScale}>
      {#each [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as value (value)}
        <button
          type="button"
          class="chip"
          aria-pressed={rpe === value}
          onclick={() => (rpe = rpe === value ? null : value)}>{value}</button
        >
      {/each}
    </div>
    <div class="rpe-hint field-hint">
      <span>{m.drawer.veryEasy}</span><span>{m.drawer.allOut}</span>
    </div>
  </div>

  <div class="field">
    <span>{m.drawer.feeling}</span>
    <div class="chips">
      {#each FEELINGS as value (value)}
        <button
          type="button"
          class="chip"
          aria-pressed={feeling === value}
          onclick={() => (feeling = feeling === value ? null : value)}
          >{m.drawer.feelings[value]}</button
        >
      {/each}
      <button type="button" class="chip" aria-pressed={pain} onclick={() => (pain = !pain)}
        >{m.drawer.pain}</button
      >
    </div>
  </div>

  {#if pain}
    <input
      type="text"
      class="input"
      maxlength="500"
      aria-label={m.drawer.pain}
      placeholder={m.drawer.painPlaceholder}
      bind:value={painNotes}
    />
  {/if}
  {#if !short}
    <textarea
      class="input"
      rows="3"
      maxlength="2000"
      aria-label={m.drawer.howDidItGo}
      placeholder={m.drawer.notesPlaceholder}
      bind:value={notes}
    ></textarea>
  {/if}

  {#if errorText}<p class="notice error" role="alert">{errorText}</p>{/if}

  <div class="row">
    <button class="btn btn-primary" onclick={save} disabled={saving || isEmpty}
      >{saving ? m.common.saving : m.common.save}</button
    >
    {#if onDone}
      <button class="btn btn-ghost" onclick={onDone}>{m.common.cancel}</button>
    {/if}
    {#if feedback && onDelete}
      <button
        class="btn btn-ghost btn-danger"
        onclick={() => submit(onDelete, m.drawer.couldNotRemove)}
        disabled={saving}>{m.common.remove}</button
      >
    {/if}
  </div>
</div>

<style>
  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .rpe {
    display: grid;
    grid-template-columns: repeat(10, minmax(0, 1fr));
    gap: var(--space-1);
  }
  .rpe .chip {
    padding: 0;
    border-radius: var(--radius-s);
  }
  .rpe-hint {
    display: flex;
    justify-content: space-between;
  }
  .row {
    display: flex;
    gap: var(--space-2);
  }
  @media (max-width: 800px) {
    .rpe {
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 6px;
    }
    .row .btn-primary {
      flex: 1;
    }
  }
</style>
