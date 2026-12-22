/**
 * What Tavo can do in its own chat, and a bot in its, beyond the tools an assistant connected from
 * outside shares (index.ts): the beta's work across the business. The database's guards on outside
 * assistants don't know these, so they stay here.
 */
import { reviewTools } from "./businessReview";
import { copyQuoteTools } from "./copyQuotes";
import { expenseTools } from "./expenses";
import { manyJobTools } from "./manyJobs";
import { messageTools } from "./messages";
import { visitTools } from "./moveVisits";
import { requestTools } from "./requests";
import { overviewTools } from "./scheduleOverview";

export const workTools = {
  ...overviewTools,
  ...visitTools,
  ...manyJobTools,
  ...reviewTools,
  ...expenseTools,
  ...requestTools,
  ...copyQuoteTools,
  ...messageTools,
};
