/**
 * Asks once to turn notifications on, on Home and My day, for everyone: push is on by default
 * (lib/push.ts), but a browser only allows it after a tap, and an iPhone asks only in the app on the
 * Home Screen. Not while the page still shows how to install the app (InstallAppCard): that comes
 * first. The × puts it away for good on this device; Settings → Profile keeps the switch.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { useInstallHint, useInstallTipDismissed } from "@/lib/install";
import { dismissPushCard, enablePush, pushOffered } from "@/lib/push";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { t } from "@/lib/i18n";

/** `installCard`: the page shows InstallAppCard to this person. */
export function TurnOnPushCard({ installCard }: { installCard: boolean }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const hint = useInstallHint();
  const installDismissed = useInstallTipDismissed();
  const [offered, setOffered] = useState(() => pushOffered(session.userId));
  const turnOn = useMutation({
    mutationFn: () => enablePush(session.userId),
    onSuccess: () => toast.success(t("Notifications are on for this device")),
    onSettled: () => {
      setOffered(pushOffered(session.userId));
      void queryClient.invalidateQueries({ queryKey: ["push-state"] });
    },
  });
  if (!offered || (installCard && hint && !installDismissed)) return null;
  return (
    <div className="callout callout-info">
      <Icon name="bell" size={16} />
      <div className="grow">
        <div>{t("Get notifications from Crewtavo")}</div>
        {t("Know right away when something needs you, even when Crewtavo is closed.")}
        {/* Outlined: the green button on My day is the visit to do now. */}
        <div className="field-ask-acts">
          <Button size="sm" variant="secondary" icon="bell" loading={turnOn.isPending} onClick={() => turnOn.mutate()}>{t("Turn on notifications")}</Button>
        </div>
      </div>
      <button
        type="button"
        className="icon-btn"
        aria-label={t("Don't show this again")}
        title={t("Don't show this again")}
        onClick={() => {
          dismissPushCard();
          setOffered(false);
        }}
      >
        <Icon name="x" size={16} />
      </button>
    </div>
  );
}
