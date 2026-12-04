// Member identity refresh scheduler (#334, #1742). Runs hourly cron and manual /trigger.
// Secrets stay in the Worker console.

import { handleFetch, handleScheduled } from "../lib/schedule.js";

export default {
  fetch(request, env) {
    return handleFetch(request, env);
  },
  scheduled(event, env, ctx) {
    ctx.waitUntil(handleScheduled(event, env));
  },
};
