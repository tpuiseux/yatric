<script lang="ts">
  import { tick, untrack } from "svelte";
  import { goto, pushState, refreshAll } from "$app/navigation";
  import { page } from "$app/state";
  import { base } from "$app/paths";
  import GarminConnect from "$lib/components/GarminConnect.svelte";
  import Logo from "$lib/components/Logo.svelte";
  import { getI18n } from "$lib/i18n/index.js";
  import {
    RACE_DISTANCES,
    TRI_DISTANCES,
    WEEKDAYS,
    weeksNeeded,
    type PlanForm,
    type Weekday,
  } from "$lib/planDraft.js";
  import type { PageData } from "./$types";

  interface Props {
    data: PageData;
  }

  let { data }: Props = $props();

  const i18n = getI18n();
  const m = $derived(i18n.m);
  const fmt = $derived(i18n.fmt);

  // The race, the week, the current form, then a look back over it all. In
  // the browser's history: the back button goes back a step.
  const STEPS = 4;
  const step = $derived(page.state.step ?? 0);
  let formEl: HTMLFormElement;

  let form = $state<PlanForm>({
    sport: "run",
    raceName: "",
    raceDate: "",
    distance: "marathon",
    distanceKm: null,
    terrain: "road",
    elevationGainM: null,
    goalTime: "",
    startDate: untrack(() => data.startDate),
    availableDays: ["tuesday", "thursday", "saturday", "sunday"],
    longRunDay: "sunday",
    runsPerWeek: 4,
    currentWeeklyKm: 30,
    longestRecentRunKm: 12,
    yearsRunning: 2,
    recentRaces: "",
    maxHr: null,
    restingHr: null,
    injuries: "",
    otherSports: "",
    strength: true,
    units: "kilometers",
    language: untrack(() => i18n.locale),
    notes: "",
    swimKmPerWeek: 3,
    bikeHoursPerWeek: 3,
    ftp: null,
    css: "",
    longRideDay: "saturday",
    legsKm: null,
    skiHoursPerWeek: 2,
  });

  // Garmin's numbers replace the defaults, and again after each sync.
  $effect(() => {
    const snapshot = data.garmin.snapshot;
    if (!snapshot) return;
    const { activities: _, runsPerWeek, ...fields } = snapshot;
    untrack(() => {
      Object.assign(form, fields);
      // Past the first step, the runs per week are the athlete's own answer.
      if (step === 0) form.runsPerWeek = Math.min(runsPerWeek, form.availableDays.length);
    });
  });

  const run = $derived(form.sport === "run");
  const tri = $derived(form.sport === "triathlon");
  const snow = $derived(form.sport === "snow-triathlon");

  function setSport(sport: PlanForm["sport"]) {
    form.sport = sport;
    form.distance = { run: "marathon", triathlon: "olympic", "snow-triathlon": "other" }[
      sport
    ] as PlanForm["distance"];
    form.legsKm = sport === "snow-triathlon" ? { run: 6, bike: 12, ski: 6 } : null;
    form.elevationGainM = null;
  }

  let submitting = $state(false);
  let errorText = $state<string | null>(null);

  const weeks = $derived.by(() => {
    if (!form.raceDate || !form.startDate || form.raceDate <= form.startDate) return null;
    const days = (Date.parse(form.raceDate) - Date.parse(form.startDate)) / 86_400_000;
    return Math.floor(days / 7) + 1;
  });

  function toggleDay(day: Weekday) {
    form.availableDays = form.availableDays.includes(day)
      ? form.availableDays.filter((d) => d !== day)
      : WEEKDAYS.filter((d) => d === day || form.availableDays.includes(d));
    // The rest of the week follows, or the server would refuse it.
    const last = form.availableDays[form.availableDays.length - 1];
    if (!last) return;
    if (!form.availableDays.includes(form.longRunDay)) form.longRunDay = last;
    if (!form.availableDays.includes(form.longRideDay)) form.longRideDay = last;
    form.runsPerWeek = Math.max(2, Math.min(form.runsPerWeek, form.availableDays.length));
  }

  // Said as soon as the longest run is known: from Garmin, or once filled in.
  const needed = $derived(weeksNeeded(form));
  const tooSoon = $derived(
    weeks !== null && weeks < needed && (step >= 2 || (step === 0 && !!data.garmin.snapshot))
  );

  /** The step's fields, checked by the browser, which points at the first wrong one. */
  function stepIsValid(): boolean {
    const fields = formEl.querySelectorAll<HTMLInputElement>(
      `[data-step="${step}"] :is(input, select, textarea)`
    );
    return [...fields].every((f) => f.reportValidity());
  }

  async function next(e: SubmitEvent) {
    e.preventDefault();
    if (!stepIsValid()) return;
    if (step === STEPS - 1) return submit();
    pushState("", { step: step + 1 });
    await tick();
    scrollTo(0, 0);
  }

  const recap = $derived<[string, string][]>([
    [m.builder.race, `${form.raceName}, ${fmt.date(form.raceDate, "full")}`],
    [m.builder.distance, snow ? m.builder.sports[form.sport] : m.builder.distances[form.distance]],
    [m.builder.goalTime, form.goalTime || m.builder.goalByCoach],
    [
      m.builder.startDate,
      `${fmt.date(form.startDate, "dayMonth")}, ${m.builder.weeksToRace(weeks ?? 0)}`,
    ],
    [m.builder.days, form.availableDays.map((d) => m.builder.dayShort[d]).join(" ")],
    [m.builder.runsPerWeek, String(form.runsPerWeek)],
    [m.builder.longRunDay, m.builder.dayLong[form.longRunDay]],
    [m.builder.weeklyKm, String(form.currentWeeklyKm)],
    [m.builder.longestRun, String(form.longestRecentRunKm)],
  ]);

  async function submit() {
    submitting = true;
    errorText = null;
    try {
      const res = await fetch(`${base}/plans/new`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message ?? m.builder.couldNotStart);
      await goto(`${base}/plans/new/${body.draftId}`);
    } catch (err) {
      errorText = err instanceof Error ? err.message : m.builder.couldNotStart;
      submitting = false;
    }
  }
</script>

<svelte:head>
  <title>{m.builder.pageTitle} · Yatric</title>
</svelte:head>

<header class="bar">
  <a href="{base}/" class="home" aria-label={m.nav.allPlans}><Logo /></a>
  <a class="btn btn-ghost btn-sm" href="{base}/">{m.nav.allPlans}</a>
</header>

<main>
  <div class="progress" role="img" aria-label={m.builder.stepOf(step + 1, STEPS)}>
    {#each { length: STEPS }, i (i)}<i class:on={i <= step}></i>{/each}
  </div>
  {#if step === 0}
    <div class="heading">
      <h1 class="title-l">{m.builder.title}</h1>
      <p class="muted">{m.builder.intro}</p>
    </div>
  {/if}

  {#if !data.configured}
    <p class="notice error">{m.builder.notConfigured}</p>
  {/if}

  <form bind:this={formEl} onsubmit={next} novalidate>
    <fieldset data-step="0" hidden={step !== 0}>
      <legend class="title-m">{m.builder.race}</legend>
      <label class="field wide">
        {m.builder.raceName}
        <input
          class="input"
          bind:value={form.raceName}
          required
          placeholder={m.builder.raceNamePlaceholder}
        />
      </label>
      <label class="field">
        {m.builder.raceDate}
        <input class="input" type="date" bind:value={form.raceDate} required min={data.today} />
      </label>
      <label class="field">
        {m.builder.sport}
        <select
          class="input"
          value={form.sport}
          onchange={(e) => setSport(e.currentTarget.value as PlanForm["sport"])}
        >
          <option value="run">{m.builder.sports.run}</option>
          <option value="triathlon">{m.builder.sports.triathlon}</option>
          <option value="snow-triathlon">{m.builder.sports["snow-triathlon"]}</option>
        </select>
      </label>
      {#if snow && form.legsKm}
        <label class="field">
          {m.builder.legRun}
          <input
            class="input"
            type="number"
            min="1"
            step="0.1"
            bind:value={form.legsKm.run}
            required
          />
        </label>
        <label class="field">
          {m.builder.legBike}
          <input
            class="input"
            type="number"
            min="1"
            step="0.1"
            bind:value={form.legsKm.bike}
            required
          />
        </label>
        <label class="field">
          {m.builder.legSki}
          <input
            class="input"
            type="number"
            min="1"
            step="0.1"
            bind:value={form.legsKm.ski}
            required
          />
        </label>
        <label class="field">
          {m.builder.skiElevation}
          <input class="input" type="number" min="0" bind:value={form.elevationGainM} />
          <span class="field-hint">{m.builder.optional}</span>
        </label>
      {:else}
        <label class="field">
          {m.builder.distance}
          <select class="input" bind:value={form.distance}>
            {#each Object.keys(tri ? TRI_DISTANCES : RACE_DISTANCES) as key (key)}
              <option value={key}>{m.builder.distances[key]}</option>
            {/each}
            {#if !tri}
              <option value="other">{m.builder.distances.other}</option>
            {/if}
          </select>
        </label>
      {/if}
      {#if run && form.distance === "other"}
        <label class="field">
          {m.builder.distanceKm}
          <input
            class="input"
            type="number"
            min="1"
            step="0.1"
            bind:value={form.distanceKm}
            required
          />
        </label>
      {/if}
      {#if run}
        <label class="field">
          {m.builder.terrain}
          <select class="input" bind:value={form.terrain}>
            <option value="road">{m.builder.road}</option>
            <option value="trail">{m.builder.trail}</option>
          </select>
        </label>
      {/if}
      {#if run && form.terrain === "trail"}
        <label class="field">
          {m.builder.elevation}
          <input class="input" type="number" min="0" bind:value={form.elevationGainM} />
        </label>
      {/if}
      <label class="field">
        {m.builder.goalTime}
        <input class="input num" bind:value={form.goalTime} placeholder="3:15:00" />
        <span class="field-hint">{m.builder.goalHint}</span>
      </label>
    </fieldset>

    <fieldset data-step="1" hidden={step !== 1}>
      <legend class="title-m">{m.builder.week}</legend>
      <label class="field">
        {m.builder.startDate}
        <input class="input" type="date" bind:value={form.startDate} required />
        {#if weeks}<span class="field-hint">{m.builder.weeksToRace(weeks)}</span>{/if}
      </label>
      <div class="field wide">
        <span>{m.builder.days}</span>
        <div class="chips days">
          {#each WEEKDAYS as day (day)}
            <button
              type="button"
              class="chip"
              aria-pressed={form.availableDays.includes(day)}
              onclick={() => toggleDay(day)}>{m.builder.dayShort[day]}</button
            >
          {/each}
        </div>
      </div>
      <label class="field">
        {m.builder.longRunDay}
        <select class="input" bind:value={form.longRunDay}>
          {#each form.availableDays as day (day)}
            <option value={day}>{m.builder.dayLong[day]}</option>
          {/each}
        </select>
      </label>
      {#if !run}
        <label class="field">
          {m.builder.longRideDay}
          <select class="input" bind:value={form.longRideDay}>
            {#each form.availableDays as day (day)}
              <option value={day}>{m.builder.dayLong[day]}</option>
            {/each}
          </select>
        </label>
      {/if}
      <label class="field">
        {m.builder.runsPerWeek}
        <input
          class="input"
          type="number"
          min="2"
          max={form.availableDays.length}
          bind:value={form.runsPerWeek}
          required
        />
      </label>
      <label class="check wide">
        <input type="checkbox" bind:checked={form.strength} />
        {m.builder.strength}
      </label>
    </fieldset>

    <fieldset data-step="2" hidden={step !== 2}>
      <legend class="title-m">{m.builder.running}</legend>
      {#if data.garmin.available || data.garmin.snapshot}
        <section class="garmin wide">
          <h3 class="title-s">{m.builder.garmin}</h3>
          <p>
            {#if data.garmin.snapshot}
              {m.builder.garminFilled(data.garmin.snapshot.activities)}
            {:else if data.garmin.connected}
              {m.builder.garminEmpty}
            {:else}
              {m.builder.garminConnect}
            {/if}
          </p>
          {#if data.garmin.available}
            <GarminConnect onSynced={() => refreshAll()} />
          {/if}
        </section>
      {/if}
      <label class="field">
        {m.builder.weeklyKm}
        <input
          class="input"
          type="number"
          min="0"
          step="0.1"
          bind:value={form.currentWeeklyKm}
          required
        />
      </label>
      <label class="field">
        {m.builder.longestRun}
        <input
          class="input"
          type="number"
          min="0"
          step="0.1"
          bind:value={form.longestRecentRunKm}
          required
        />
      </label>
      <label class="field">
        {m.builder.years}
        <input class="input" type="number" min="0" bind:value={form.yearsRunning} required />
      </label>
      {#if tri}
        <label class="field">
          {m.builder.swimKm}
          <input
            class="input"
            type="number"
            min="0"
            step="0.1"
            bind:value={form.swimKmPerWeek}
            required
          />
        </label>
      {/if}
      {#if snow}
        <label class="field">
          {m.builder.skiHours}
          <input
            class="input"
            type="number"
            min="0"
            step="0.1"
            bind:value={form.skiHoursPerWeek}
            required
          />
        </label>
      {/if}
      {#if !run}
        <label class="field">
          {m.builder.bikeHours}
          <input
            class="input"
            type="number"
            min="0"
            step="0.1"
            bind:value={form.bikeHoursPerWeek}
            required
          />
        </label>
        <label class="field">
          {m.builder.ftp}
          <input class="input" type="number" min="50" bind:value={form.ftp} />
          <span class="field-hint">{m.builder.optional}</span>
        </label>
      {/if}
      {#if tri}
        <label class="field">
          {m.builder.css}
          <input
            class="input num"
            bind:value={form.css}
            placeholder="1:50"
            pattern={"\\d:\\d{2}"}
          />
          <span class="field-hint">{m.builder.cssHint}</span>
        </label>
      {/if}
      <label class="field wide">
        {m.builder.injuries}
        <textarea
          class="input"
          bind:value={form.injuries}
          rows="2"
          placeholder={m.builder.injuriesPlaceholder}
        ></textarea>
      </label>
      <details class="wide">
        <summary>{m.builder.moreDetails}</summary>
        <div class="more">
          <label class="field">
            {m.builder.maxHr}
            <input class="input" type="number" bind:value={form.maxHr} />
            <span class="field-hint">{m.builder.optional}</span>
          </label>
          <label class="field">
            {m.builder.restingHr}
            <input class="input" type="number" bind:value={form.restingHr} />
            <span class="field-hint">{m.builder.optional}</span>
          </label>
          <label class="field wide">
            {m.builder.recentRaces}
            <textarea
              class="input"
              bind:value={form.recentRaces}
              rows="2"
              placeholder={m.builder.recentRacesPlaceholder}
            ></textarea>
          </label>
          <label class="field wide">
            {m.builder.otherSports}
            <textarea
              class="input"
              bind:value={form.otherSports}
              rows="2"
              placeholder={m.builder.otherSportsPlaceholder}
            ></textarea>
          </label>
          <label class="field wide">
            {m.builder.notes}
            <textarea
              class="input"
              bind:value={form.notes}
              rows="2"
              placeholder={m.builder.notesPlaceholder}
            ></textarea>
          </label>
        </div>
      </details>
    </fieldset>

    <fieldset data-step="3" hidden={step !== 3}>
      <legend class="title-m">{m.builder.recap}</legend>
      <dl class="wide">
        {#each recap as [label, value] (label)}
          <div>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        {/each}
      </dl>
      <label class="field">
        {m.builder.units}
        <select class="input" bind:value={form.units}>
          <option value="kilometers">{m.builder.kilometres}</option>
          <option value="miles">{m.builder.miles}</option>
        </select>
      </label>
      <label class="field">
        {m.builder.planLanguage}
        <select class="input" bind:value={form.language}>
          <option value="fr">Français</option>
          <option value="en">English</option>
        </select>
      </label>
    </fieldset>

    {#if tooSoon}
      <p class="notice warn" role="status">
        {m.builder.tooSoon(fmt.number(form.longestRecentRunKm), needed)}
      </p>
    {/if}
    {#if errorText}<p class="notice error" role="alert">{errorText}</p>{/if}
    <div class="nav">
      {#if step > 0}
        <button class="btn btn-lg" type="button" onclick={() => history.back()}
          >{m.builder.back}</button
        >
      {/if}
      {#if step < STEPS - 1}
        <button
          class="btn btn-primary btn-lg"
          type="submit"
          disabled={step === 1 && form.availableDays.length < 2}>{m.builder.next}</button
        >
      {:else}
        <button
          class="btn btn-primary btn-lg"
          type="submit"
          disabled={submitting || !data.configured || tooSoon}
          >{submitting ? m.builder.starting : m.builder.submit}</button
        >
      {/if}
    </div>
  </form>
</main>

<style>
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
    min-height: 56px;
    padding: 0 max(var(--space-8), calc((100% - 760px) / 2 + var(--space-8)));
    border-bottom: 1px solid var(--line);
  }
  .home {
    display: flex;
    align-items: center;
    min-height: 44px;
    text-decoration: none;
  }
  main {
    display: flex;
    flex-direction: column;
    gap: var(--space-8);
    max-width: 760px;
    margin-inline: auto;
    padding: var(--space-12) var(--space-8);
  }
  .heading {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    max-width: 65ch;
  }
  .progress {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--space-1);
  }
  .progress i {
    height: 4px;
    border-radius: 2px;
    background: var(--line);
  }
  .progress .on {
    background: var(--signal);
  }
  .garmin {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding-bottom: var(--space-4);
    border-bottom: 1px solid var(--line);
  }
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  [hidden] {
    display: none;
  }
  .more {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-4);
    padding-top: var(--space-2);
  }
  summary {
    line-height: 44px;
    font-weight: 600;
    cursor: pointer;
  }
  dl div {
    display: flex;
    justify-content: space-between;
    gap: var(--space-4);
    padding: var(--space-3) 0;
    border-bottom: 1px solid var(--line);
  }
  dt {
    color: var(--ink-muted);
  }
  dd {
    font-weight: 600;
    text-align: right;
    overflow-wrap: anywhere;
  }
  .nav {
    display: flex;
    gap: var(--space-2);
  }
  fieldset:not([hidden]) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-4);
    min-width: 0;
    border: 0;
  }
  legend {
    float: left;
    grid-column: 1 / -1;
    margin-bottom: var(--space-2);
  }
  .wide {
    grid-column: 1 / -1;
  }
  .check {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-weight: 560;
  }

  @media (max-width: 640px) {
    .bar {
      padding: 0 var(--space-4);
    }
    main {
      gap: var(--space-6);
      padding: var(--space-4) var(--space-4) var(--space-8);
    }
    fieldset:not([hidden]),
    .more {
      grid-template-columns: minmax(0, 1fr);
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
    .nav .btn {
      flex: 1;
    }
  }
</style>
