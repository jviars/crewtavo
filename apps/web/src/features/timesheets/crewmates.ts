/** Who a crew lead may add time or log a trip for: themselves and the people on the crews they lead or are on. */
import { useSession } from "@/lib/session";
import { useMyCrews } from "../schedule/myCrews";
import { useDispatchOptions } from "../schedule/VisitDialog";

/** Me and the people on the crews I lead or am on (for a crew lead's "Add time" and "Log a trip"). */
export function useCrewmates(enabled: boolean): Set<string> {
  const session = useSession();
  const crews = useMyCrews(enabled);
  const options = useDispatchOptions();
  const mine = crews.data ?? [];
  return new Set([
    session.userId,
    ...(options.data?.crewMembers ?? []).filter((m) => mine.includes(m.crew_id)).map((m) => m.user_id),
    ...(options.data?.crews ?? []).filter((c) => mine.includes(c.id) && c.lead_user_id).map((c) => c.lead_user_id!),
  ]);
}
