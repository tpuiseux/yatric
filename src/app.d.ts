// See https://svelte.dev/docs/kit/types#app.d.ts

declare global {
  namespace App {
    interface Locals {
      // Never the full auth/users.ts `User` row - password_hash has no
      // business being reachable from route code or accidentally logged.
      user: { id: number; email: string; name: string | null } | null;
      locale: import("$lib/i18n/index.js").Locale;
      theme: import("$lib/preferences.js").Theme;
    }
    /** What the browser's back button undoes without leaving the page. */
    interface PageState {
      view?: import("$lib/components/AppBar.svelte").PlanView;
      coach?: boolean;
      overlay?: "workout" | "activity" | "settings" | "recovery";
      /** Step of the "Create a plan" form. */
      step?: number;
    }
  }
}

export {};
