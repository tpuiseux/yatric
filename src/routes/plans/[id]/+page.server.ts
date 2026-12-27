import { error } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { loadPlanForUser, savePlanForUser } from "$lib/server/plans.js";
import { alignRacePace, followForm } from "$lib/server/planMutations.js";
import { getActivitiesByDate } from "$lib/server/activities.js";
import { getFeedbackForPlan } from "$lib/server/feedback.js";
import { getRacePrediction } from "$lib/server/racePrediction.js";
import { getWeekReviews, todayLocal } from "$lib/server/weekReview.js";
import { getLoadSeries } from "$lib/server/load.js";
import { isGarminConnected } from "$lib/server/garminCredentials.js";
import { guardrailContext } from "$lib/server/guardrails.js";

export const load: PageServerLoad = async ({ params, locals }) => {
  const userId = locals.user!.id;
  const plan = loadPlanForUser(params.id, userId);
  if (!plan) {
    throw error(404, "Plan not found");
  }

  // Here rather than after a sync: the page then never holds older paces than
  // the plan, and marking a run as a race counts at once.
  const prediction = getRacePrediction(userId, plan);
  const aligned = (plan.meta.eventDate ?? "") >= todayLocal() && alignRacePace(plan);
  const followed = prediction && followForm(plan, prediction.current, todayLocal());
  if (aligned || followed) savePlanForUser(params.id, userId, plan);

  const dates = (plan.weeks ?? []).flatMap((w) => (w.days ?? []).map((d) => d.date)).sort();
  const activitiesByDate =
    dates.length > 0 ? getActivitiesByDate(userId, dates[0], dates[dates.length - 1]) : {};

  const feedback = getFeedbackForPlan(userId, params.id);
  return {
    plan,
    activitiesByDate,
    feedback,
    prediction,
    weekReviews: getWeekReviews(userId, params.id, plan, activitiesByDate, feedback),
    load: getLoadSeries(userId, plan),
    garminConnected: isGarminConnected(userId),
    guardrails: guardrailContext(userId, plan.weeks?.[0]?.startDate ?? todayLocal(), plan),
  };
};
