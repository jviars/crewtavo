/**
 * Setup's last screen (Onboard-8-Done on the design canvas): the business is ready. Under the title,
 * the first three things to do, which Home lists with a button each, and the logo, which can be
 * added right here; beside it, the business's first quote as clients will see it, with that logo.
 * On Railway it comes after the web address (RailwaySetupPage); elsewhere, right after the
 * business is made (OnboardingPage).
 */
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { Icon, type IconName } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { base64Of, logoPicture } from "@/lib/files";
import o from "./Onboard.module.css";
import { QuoteWindow, usePresetDetails } from "./QuotePreview";
import { SetupFrame, SetupTitle } from "./SetupFrame";
import type { SetupStep } from "./SetupProgress";
import { msg, t } from "@/lib/i18n";

/** The top of Home's checklist (features/home/SetupCard.tsx), with the same times. */
const FIRST: { icon: IconName; title: string; text: string; minutes: number }[] = [
  { icon: "tag", title: msg("Set your prices"), text: msg("So quotes and invoices fill themselves in."), minutes: 5 },
  { icon: "card", title: msg("Take payments online"), text: msg("Clients pay by card or bank from the link you send."), minutes: 3 },
  { icon: "users", title: msg("Invite your team"), text: msg("The office and your crews, each seeing what their role allows."), minutes: 3 },
];

export function SetupDone({ at, business, owner, currency, presetId, tradeName, companyId, busy, error, onHome, onSignOut }: {
  /** The last step of this deployment's setup. */
  at: SetupStep;
  business: string;
  owner: string;
  currency: string;
  presetId?: string;
  tradeName?: string | null;
  /** The business just made, before the session knows it's the one on screen. */
  companyId?: string;
  busy?: boolean;
  error?: unknown;
  onHome: () => void;
  onSignOut?: () => void;
}) {
  const details = usePresetDetails();
  const preset = presetId ? details?.[presetId] : undefined;
  const input = useRef<HTMLInputElement>(null);
  const [logo, setLogo] = useState<string | null>(null);
  useEffect(() => () => {
    if (logo) URL.revokeObjectURL(logo);
  }, [logo]);
  // The same trimmed PNG Settings → Company makes (CompanyLogo), shown on the quote once it's saved.
  const upload = useMutation({
    meta: { inline: true },
    mutationFn: async (file: File) => {
      const png = await logoPicture(file);
      if (!png) throw new Error(t("Crewtavo can't open that picture. Try a PNG, JPEG or SVG."));
      await api.put("/company/logo", { logo: await base64Of(png) }, companyId ? { companyId } : undefined);
      return URL.createObjectURL(png);
    },
    onSuccess: setLogo,
  });

  return (
    <SetupFrame
      at={at}
      finished
      step="done"
      onSignOut={onSignOut}
      live={t("a quote, as your clients see it")}
      stage={
        <div className={o.stack}>
          <span className={o.ready}><Icon name="check" size={13} />{t("{business} is ready", { business })}</span>
          <QuoteWindow business={business} owner={owner} currency={currency} preset={preset} tradeName={tradeName ?? undefined} logo={logo} />
        </div>
      }
      caption={t("Your first quote can go out as soon as your prices are in.")}
    >
      <span className={o.doneMark} aria-hidden="true"><Icon name="check" size={22} bold /></span>
      <SetupTitle>{t("{business} is ready", { business })}</SetupTitle>
      <p className={o.lead}>{t("Three things to do first. They're on Home, each with a button, whenever you're ready.")}</p>
      <ol className={o.firsts}>
        {FIRST.map((f, i) => (
          <li key={f.title} style={{ ["--d" as string]: `${0.15 + i * 0.1}s` }}>
            <span className={o.getIc}><Icon name={f.icon} size={16} /></span>
            <span><b>{t(f.title)}</b><small>{t(f.text)}</small></span>
            <span className={o.t}><Icon name="clock" size={12} />{t("{n} min", { n: f.minutes })}</span>
          </li>
        ))}
      </ol>
      <div className={o.logoRow}>
        {logo ? <img src={logo} alt={t("Your logo")} /> : <span className={o.fileIc} aria-hidden="true"><Icon name="image" size={20} /></span>}
        <div>
          <b>{logo ? t("Logo added") : t("Add your logo")}</b>
          <small>{logo ? t("It's on your quotes, invoices and client page.") : t("Optional. It goes on your quotes, invoices and client page.")}</small>
        </div>
        <Button size="sm" loading={upload.isPending} onClick={() => input.current?.click()}>{logo ? t("Change") : t("Choose a picture")}</Button>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/svg+xml,image/webp"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) upload.mutate(file);
            e.target.value = "";
          }}
        />
      </div>
      <div style={{ marginTop: 12 }}><FormError error={upload.error ?? error} /></div>
      <div className={o.acts}>
        <Button variant="primary" loading={busy} onClick={onHome}>{t("Open Home")}<Icon name="arrowRight" size={18} /></Button>
      </div>
    </SetupFrame>
  );
}
