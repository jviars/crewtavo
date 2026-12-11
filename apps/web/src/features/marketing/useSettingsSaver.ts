/**
 * Company settings for Marketing, merged into companies.settings as they're saved then (owners and
 * admins only, mergeSettings). The patch can be worked out from the settings as they are when it
 * saves, for a part of them another screen also saves (settings.reviews). Its Save button says when
 * it's saved (useJustDone).
 */
import { useMutation } from "@tanstack/react-query";
import { useSession } from "@/lib/session";
import { loadSettings, mergeSettings } from "@/lib/companySettings";

type Settings = Record<string, unknown>;

export function useSettingsSaver() {
  const session = useSession();
  return useMutation({
    meta: { inline: true },
    mutationFn: async (patch: Settings | ((current: Settings) => Settings)) => {
      const change = typeof patch === "function" ? patch(await loadSettings(session.company.id)) : patch;
      await mergeSettings(session.company.id, change);
    },
    onSuccess: () => session.refresh(),
  });
}
