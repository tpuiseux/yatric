<script lang="ts">
  import type { Settings } from "../settings.js";
  import type { RecordedActivity } from "../trainingLog.js";
  import { getI18n } from "../i18n/index.js";
  import { activityParts } from "../format.js";
  import Sheet from "./Sheet.svelte";
  import ActivityAnalysis from "./ActivityAnalysis.svelte";

  /** A recorded activity that matched nothing in the plan, in detail. */
  interface Props {
    activity: RecordedActivity;
    settings: Settings;
    onClose: () => void;
  }

  let { activity, settings, onClose }: Props = $props();

  const i18n = getI18n();
  const m = $derived(i18n.m);
  const fmt = $derived(i18n.fmt);
  const parts = $derived(activityParts(activity, settings, fmt));
</script>

<Sheet
  title={activity.name ?? activity.sportType ?? ""}
  eyebrow={m.drawer.meta(fmt.date(activity.startLocal.slice(0, 10), "long"), m.activity.notInPlan)}
  subtitle={m.session.summary(parts.distance, parts.time, parts.heartrate)}
  {onClose}
>
  <ActivityAnalysis {activity} {settings} />
</Sheet>
