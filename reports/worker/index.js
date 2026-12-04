// 日报 / 周报 Workflow 的 Worker（#332, #1742）。步骤机在 lib/，这里只接到 Cron、手动触发和 Workflow。
// 生产默认启用，控制台设 ALLOW_PRODUCTION=off 时拒绝（#849）。投递步骤不自动重试，见 lib/machine.js。
import { WorkflowEntrypoint } from "cloudflare:workers";
import { productionAllowed, runReportInstance } from "../lib/machine.js";
import { handleFetch, handleScheduled, handleScheduledKnowledgeGap } from "../lib/schedule.js";
import { stepCaller } from "../lib/contract.js";
import { sendAlert } from "../lib/alert.js";

export default {
  fetch(request, env) {
    return handleFetch(request, env);
  },
  scheduled(event, env, ctx) {
    ctx.waitUntil(handleScheduled(event, env));
    // #1201: the Monday weekly cron also builds the knowledge-gap leaderboard, independent of the report instance.
    ctx.waitUntil(handleScheduledKnowledgeGap(event, env));
  },
};

export class ReportWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    // Cron 和手动触发已经挡过一次。这里再挡一次：变量删掉之后已有的实例，或这个类被装进别的环境，都不再调步骤。
    return runReportInstance(event.payload, step, {
      environment: this.env.ENVIRONMENT,
      production: productionAllowed(this.env),
      call: stepCaller(this.env),
      alert: (params, outcome) => sendAlert(this.env, params, outcome),
    });
  }
}
