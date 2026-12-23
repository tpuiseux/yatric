<script lang="ts">
  import { base } from "$app/paths";
  import { getI18n } from "../i18n/index.js";

  /** Sends a session to the watch, through Garmin Connect, and says how it went. */
  interface Props {
    planId: string;
    workoutId: string;
    date: string;
  }

  let { planId, workoutId, date }: Props = $props();

  const i18n = getI18n();
  const m = $derived(i18n.m);

  let status = $state<"idle" | "sending" | "sent">("idle");
  let errorText = $state<string | null>(null);

  async function send() {
    status = "sending";
    errorText = null;
    try {
      const res = await fetch(`${base}/plans/${planId}/workouts/${workoutId}/garmin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message ?? m.drawer.sendFailed);
      status = "sent";
    } catch (err) {
      errorText = err instanceof Error ? err.message : m.drawer.sendFailed;
      status = "idle";
    }
  }
</script>

<button class="btn btn-primary btn-lg" onclick={send} disabled={status === "sending"}>
  <svg viewBox="0 0 24 24" aria-hidden="true"
    ><circle cx="12" cy="12" r="6" /><path
      d="M12 10v2l1 1M16 7.5 15.4 3.7A2 2 0 0 0 13.4 2h-2.8a2 2 0 0 0-2 1.7L8 7.5M8 16.5l.6 3.8a2 2 0 0 0 2 1.7h2.8a2 2 0 0 0 2-1.7l.6-3.8"
    /></svg
  >
  <span aria-live="polite"
    >{status === "sending"
      ? m.drawer.sending
      : status === "sent"
        ? m.drawer.sent
        : m.drawer.sendToWatch}</span
  >
</button>
{#if errorText}<p class="notice error" role="alert">{errorText}</p>{/if}

<style>
  .btn {
    width: 100%;
  }
  svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
</style>
