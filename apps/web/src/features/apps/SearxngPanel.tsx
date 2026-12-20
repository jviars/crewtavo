/**
 * SearXNG's setup on its app page: the address of the server the business runs. There's no key —
 * the server is the business's own. The API checks it with one small search before saving
 * (routes/apps.ts PUT /apps/searxng/server), so a wrong address says so now.
 */
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Section } from "@/components/ui/Section";
import { api } from "@/lib/api";
import type { AppRow } from "./catalog";
import { kit, Step, Steps } from "./PanelKit";
import { T, t } from "@/lib/i18n";

const DOCS = "https://docs.searxng.org/admin/installation-docker.html";

export function SearxngPanel({ app, onSaved }: { app: AppRow; onSaved: () => void }) {
  const saved = app.status === "connected" ? app.searxng : null;
  const [address, setAddress] = useState(saved?.address?.replace(/^https?:\/\//, "") ?? "");
  const save = useMutation({
    meta: { inline: true, success: t("SearXNG saved") },
    mutationFn: () => api.put("/apps/searxng/server", { address: address.trim() }),
    onSuccess: () => onSaved(),
  });
  const ready = address.trim().length > 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) save.mutate();
  };

  return (
    <Section className={kit.panel} id="app-setup" title={t("Your SearXNG server")}>
      {!saved && (
        <>
          <p className={kit.note}>{t("SearXNG is free software: a small server you run yourself, which asks the search engines you choose and brings their results together. Running it is a little technical — the kind of thing whoever sets up your computers does in an afternoon.")}</p>
          <Steps>
            <Step><T text="Run a SearXNG server with <link>the Docker setup in its docs</link>, somewhere Crewtavo can reach." link={(s) => <a href={DOCS} target="_blank" rel="noreferrer">{s}</a>} /></Step>
            <Step><T text="Turn on its JSON answers: in the server's <c>settings.yml</c>, under <c>search</c>, add <c>json</c> to <c>formats</c> — the Assistant reads results in it." c={(s) => <code>{s}</code>} /></Step>
            <Step>{t("Paste its address below. Crewtavo checks it with one small search before saving.")}</Step>
          </Steps>
        </>
      )}
      <form className={kit.form} onSubmit={submit}>
        <Field label={t("Address")} hint={t("Where your server answers, as the server Crewtavo runs on reaches it: its host and port.")}>
          <input className="input" inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="search.example.com" value={address} maxLength={300} onChange={(e) => { setAddress(e.target.value); save.reset(); }} />
        </Field>
        {save.error && <span className="field-error">{(save.error as Error).message}</span>}
        <div className={kit.actions}>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!ready}>{saved ? t("Save") : t("Connect")}</Button>
          {saved && app.account_label && <span className="muted small">{t("Saved: {label}.", { label: app.account_label })}</span>}
        </div>
      </form>
      <p className={kit.note}>
        {t("A server inside your own network (localhost, 192.168.x.x) is one whoever runs Crewtavo allows first, with the CREWTAVO_SEARXNG_PRIVATE_HOSTS setting — the same as a private Ollama. What someone searches for goes to your server and the engines it asks, and nowhere else.")}
      </p>
    </Section>
  );
}
