<script lang="ts">
  import type { Snippet } from "svelte";
  import { getI18n } from "../i18n/index.js";

  /**
   * What opens over the plan: a drawer on the right of a wide screen, a panel
   * rising from the bottom of a phone. A native modal dialog, for its focus
   * trap, Escape and inert page behind.
   */
  interface Props {
    title: string;
    /** Above the title: the date, the kind of session. */
    eyebrow?: string;
    /** Under the title. */
    subtitle?: string;
    onClose: () => void;
    /** Escape, when it should do less than close. */
    onEscape?: () => void;
    /** Buttons beside the close button. */
    actions?: Snippet;
    children: Snippet;
    footer?: Snippet;
  }

  let {
    title,
    eyebrow,
    subtitle,
    onClose,
    onEscape = onClose,
    actions,
    children,
    footer,
  }: Props = $props();

  const i18n = getI18n();
  const m = $derived(i18n.m);

  let dialog: HTMLDialogElement;
  $effect(() => dialog.showModal());
</script>

<!-- A click on the dialog itself is one on its backdrop: its content covers it. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
  bind:this={dialog}
  aria-labelledby="sheet-title"
  onclick={(e) => e.target === dialog && onClose()}
  oncancel={(e) => {
    e.preventDefault();
    onEscape();
  }}
  onclose={onClose}
>
  <header>
    <div class="titles">
      {#if eyebrow}<span class="small muted first-cap">{eyebrow}</span>{/if}
      <h2 class="title-m" id="sheet-title">{title}</h2>
      {#if subtitle}<span class="small muted">{subtitle}</span>{/if}
    </div>
    {@render actions?.()}
    <button class="btn btn-ghost btn-icon" onclick={onClose} aria-label={m.common.close}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
    </button>
  </header>
  <div class="body">{@render children()}</div>
  {#if footer}<footer>{@render footer()}</footer>{/if}
</dialog>

<style>
  :global(:root:has(dialog[open])) {
    overflow: hidden;
  }
  dialog {
    display: flex;
    flex-direction: column;
    width: min(600px, 100vw);
    max-width: none;
    height: 100dvh;
    max-height: none;
    margin: 0 0 0 auto;
    padding: var(--safe-top) var(--safe-right) var(--safe-bottom) 0;
    border: 0;
    background: var(--sheet);
    color: var(--ink);
    box-shadow: var(--shadow-float);
    animation: slide-in var(--transition-normal) ease-out;
  }
  dialog::backdrop {
    background: rgba(15, 17, 21, 0.5);
  }
  @keyframes slide-in {
    from {
      transform: translateX(24px);
      opacity: 0;
    }
  }
  /* Header and footer keep their height; only the middle scrolls. */
  header,
  footer {
    flex-shrink: 0;
  }
  header {
    display: flex;
    align-items: flex-start;
    gap: var(--space-1);
    padding: var(--space-6) var(--space-6) var(--space-4) var(--space-8);
  }
  header :global(svg) {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.75;
    stroke-linecap: round;
  }
  .titles {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
  }
  .first-cap::first-letter {
    text-transform: uppercase;
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    padding: var(--space-2) var(--space-8) var(--space-8);
  }
  footer {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-4) var(--space-8) var(--space-4);
    border-top: 1px solid var(--line);
  }

  @media (max-width: 800px) {
    dialog {
      width: 100vw;
      height: fit-content;
      max-height: 92dvh;
      margin: auto 0 0;
      padding-top: 0;
      border-radius: 16px 16px 0 0;
      animation-name: rise;
    }
    @keyframes rise {
      from {
        transform: translateY(40px);
        opacity: 0;
      }
    }
    header {
      padding: var(--space-4) var(--space-2) var(--space-2) var(--space-4);
    }
    .body,
    footer {
      padding-left: var(--space-4);
      padding-right: var(--space-4);
    }
    .body {
      flex: 0 1 auto;
      padding-bottom: var(--space-4);
    }
  }
</style>
