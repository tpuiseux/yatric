<script lang="ts">
  import { base } from "$app/paths";
  import Logo from "$lib/components/Logo.svelte";
  import { getI18n } from "$lib/i18n/index.js";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();

  const i18n = getI18n();
  const m = $derived(i18n.m);

  // A link, not an iframe: gpx.studio's editor refuses to run inside another site.
  const editor = $derived(`https://gpx.studio/${data.locale === "fr" ? "fr/" : ""}app`);
</script>

<svelte:head>
  <title>{m.nav.routes} · Yatric</title>
</svelte:head>

<header class="bar">
  <a href="{base}/" class="home" aria-label={m.nav.allPlans}><Logo /></a>
  <a class="btn btn-ghost btn-sm" href="{base}/">{m.nav.allPlans}</a>
</header>

<main>
  <div class="part">
    <h1 class="title-l">{m.routes.title}</h1>
    <p class="muted">{m.routes.intro}</p>
    <div>
      <a class="btn btn-primary btn-lg" href={editor} target="_blank" rel="noopener"
        >{m.routes.open}</a
      >
    </div>
    <p class="small muted">{m.routes.compatibility}</p>
  </div>

  <section class="part">
    <h2 class="title-s">{m.routes.drawTitle}</h2>
    <p>{m.routes.drawText}</p>
  </section>
  <section class="part">
    <h2 class="title-s">{m.routes.exportTitle}</h2>
    <p>{m.routes.exportText}</p>
    <div>
      <a
        class="btn btn-sm"
        href="https://connect.garmin.com/app/courses"
        target="_blank"
        rel="noopener">{m.routes.garminCourses}</a
      >
    </div>
  </section>
  <section class="part">
    <h2 class="title-s">{m.routes.firstTimeTitle}</h2>
    <p>{m.routes.firstTimeText}</p>
    <ol>
      {#each m.routes.firstTimeSteps as step (step)}
        <li>{step}</li>
      {/each}
    </ol>
    <div class="links">
      <a
        class="btn btn-sm"
        href="https://chromewebstore.google.com/detail/strava-heatmap/eglbcifjafncknmpmnelckombmgddlco"
        target="_blank"
        rel="noopener">Chrome</a
      >
      <a
        class="btn btn-sm"
        href="https://addons.mozilla.org/firefox/addon/strava-heatmap/"
        target="_blank"
        rel="noopener">Firefox</a
      >
    </div>
    <p class="small muted">{m.routes.firstTimeExpired}</p>
  </section>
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
  .part {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    max-width: 65ch;
  }
  section {
    padding-top: var(--space-6);
    border-top: 1px solid var(--line);
  }
  ol {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding-left: var(--space-6);
    list-style: decimal;
  }
  .links {
    display: flex;
    gap: var(--space-2);
  }

  @media (max-width: 640px) {
    .bar {
      padding: 0 var(--space-4);
    }
    main {
      padding: var(--space-8) var(--space-4);
    }
  }
</style>
