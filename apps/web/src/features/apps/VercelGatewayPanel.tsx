/**
 * Vercel AI Gateway's setup on its app page: which models the business wants on it, every one or
 * only those its flat monthly Token Pass covers, and the key. The API checks a key with Vercel before
 * saving it (routes/apps.ts PUT /apps/vercel_gateway/setup), and the choice alone can change later.
 */
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Section } from "@/components/ui/Section";
import { api } from "@/lib/api";
import type { AppRow } from "./catalog";
import { kit } from "./PanelKit";
import { T, t } from "@/lib/i18n";
import { useSession } from "@/lib/session";

const KEYS = "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys";
const PASS = "https://vercel.com/docs/ai-gateway/token-pass";

export function VercelGatewayPanel({ app, onSaved }: { app: AppRow; onSaved: () => void }) {
  const saved = app.status === "connected" ? app.vercel_gateway : null;
  const [passOnly, setPassOnly] = useState(saved?.pass_only ?? false);
  /** Vercel said, as the choice was saved, that the team has no Token Pass. */
  const [noPass, setNoPass] = useState(false);
  // Changed on another device, this page follows.
  useEffect(() => {
    if (!saved) return;
    setPassOnly(saved.pass_only);
    if (!saved.pass_only) setNoPass(false);
  }, [saved?.pass_only]); // eslint-disable-line react-hooks/exhaustive-deps -- only when the saved choice itself changes
  const [key, setKey] = useState("");
  // The chat searches the web, and the search apps are listed, only with this on.
  const beta = useSession().config?.features?.tavoBeta === true;
  /** The choice is sent only when it was made here: a key alone keeps the saved one, which a colleague may have changed since this page loaded. */
  const changed = !saved || passOnly !== saved.pass_only;
  const save = useMutation({
    meta: { inline: true, success: t("Vercel AI Gateway saved") },
    mutationFn: () => api.put<{ vercel_gateway: { pass_only: boolean }; no_pass?: boolean }>("/apps/vercel_gateway/setup", { ...(changed ? { pass_only: passOnly } : {}), ...(key.trim() ? { api_key: key.trim() } : {}) }),
    onSuccess: (result) => {
      setKey("");
      // A key made for Token Pass only decides, whatever was picked.
      setPassOnly(result.vercel_gateway.pass_only);
      setNoPass(result.no_pass === true);
      onSaved();
    },
  });
  const ready = key.trim() ? key.trim().length >= 10 : Boolean(saved) && changed;
  const pick = (only: boolean) => {
    setPassOnly(only);
    save.reset();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) save.mutate();
  };

  return (
    <Section className={kit.panel} id="app-setup" title={t("Models and key")}>
      <form className={kit.form} onSubmit={submit}>
        <fieldset className={kit.choices}>
          <legend className="sr-only">{t("Which models")}</legend>
          <label className={kit.choice}>
            <input type="radio" name="vercel-models" checked={!passOnly} onChange={() => pick(false)} />
            <span className={kit.rowText}>
              <span className={kit.rowTitle}><span>{t("Every model")}</span></span>
              <span className={kit.rowSub}>{t("If your Vercel team has Token Pass, it's used first for the models it covers. Your AI Gateway credits pay for everything else, for anything past its limits, and whenever Token Pass isn't working.")}</span>
            </span>
          </label>
          <label className={kit.choice}>
            <input type="radio" name="vercel-models" checked={passOnly} onChange={() => pick(true)} />
            <span className={kit.rowText}>
              <span className={kit.rowTitle}><span>{t("Token Pass models only")}</span></span>
              <span className={kit.rowSub}>{t("Only the models your flat monthly plan covers. At its limit the Assistant says so and stops, and your credits are never used.")}</span>
            </span>
          </label>
        </fieldset>
        <Field
          label={t("Vercel AI Gateway key")}
          hint={<T text="<link>Get a key from Vercel</link>. It's stored encrypted and never shown again." link={(s) => <a href={KEYS} target="_blank" rel="noreferrer">{s}</a>} />}
        >
          <input className="input" type="password" autoComplete="off" spellCheck={false} placeholder={saved ? t("Paste a new key to replace it") : t("Paste your key")} value={key} maxLength={500} onChange={(e) => { setKey(e.target.value); save.reset(); }} />
        </Field>
        {save.error && <span className="field-error" role="alert">{(save.error as Error).message}</span>}
        <div className={kit.actions}>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!ready}>{saved ? t("Save") : t("Connect")}</Button>
          {saved && app.account_label && <span className="muted small">{t("Saved: {label}.", { label: t("key ending {ending}", { ending: app.account_label.slice(-4) }) })}</span>}
        </div>
      </form>
      {noPass && passOnly && saved?.pass_only && <p className={kit.note} role="status">{t("Your Vercel team has no active Token Pass, so the Assistant can't answer on these models until you subscribe in your Vercel dashboard.")}</p>}
      {saved?.scoped && <p className={kit.note}>{t("Your key was made for Token Pass only. To use every model, paste a key without that limit.")}</p>}
      <p className={kit.note}>
        <T text="Token Pass is a monthly plan you buy from Vercel, for your Vercel team. <link>See its price, limits and models</link>. Vercel's free Hobby plan is only for personal or non-commercial use, so a business needs its Pro plan as well." link={(s) => <a href={PASS} target="_blank" rel="noreferrer">{s}</a>} />
      </p>
      {beta && <p className={kit.note}>{t("Searching the web from a chat needs a search app too: Tavily, Brave Search or SearXNG.")}</p>}
    </Section>
  );
}
