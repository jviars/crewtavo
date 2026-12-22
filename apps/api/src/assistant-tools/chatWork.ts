/**
 * What Tavo can do in its own chat, and a bot in its, beyond the tools an assistant connected from
 * outside shares (index.ts): the beta's work across the business. The database's guards on outside
 * assistants don't know these, so they stay here.
 */
import { reviewTools } from "./businessReview";
import { copyQuoteTools } from "./copyQuotes";
import { deleteTools } from "./deletes";
import { equipmentTools } from "./equipmentLogs";
import { expenseTools } from "./expenses";
import { manyJobTools } from "./manyJobs";
import { membershipTools } from "./membershipChanges";
import { messageTools } from "./messages";
import { visitTools } from "./moveVisits";
import { requestTools } from "./requests";
import { overviewTools } from "./scheduleOverview";
import { snowTools } from "./snow";
import { subTools } from "./subs";
import { teamChatTools } from "./teamChat";
import { tripTools } from "./trips";
import { undoRouteTools } from "./undoRoute";

export const workTools = {
  ...overviewTools,
  ...visitTools,
  ...manyJobTools,
  ...reviewTools,
  ...expenseTools,
  ...requestTools,
  ...copyQuoteTools,
  ...messageTools,
  ...teamChatTools,
  ...equipmentTools,
  ...tripTools,
  ...snowTools,
  ...membershipTools,
  ...subTools,
  ...undoRouteTools,
  ...deleteTools,
};
