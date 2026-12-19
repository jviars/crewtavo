/**
 * Stripe's page, once it's installed: the account, a warning when Stripe can't reach this server,
 * the prompts to swap a full secret key for a restricted one and to update a key made before
 * autopay, bringing in Stripe history (and the cards saved there), and links to the deposits it
 * fills in, as flat sections with the account as facts. Uninstall is in the page's More menu.
 */
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { Fact, Facts, Section } from "@/components/ui/Section";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { importRunning, STRIPE_NEW_KEY, type AppRow } from "./catalog";
import { kit } from "./PanelKit";
import { Select } from "@/components/ui/Select";
import { t } from "@/lib/i18n";
import { translateError } from "@crewtavo/core/i18n/patterns";

export function StripePanel({ app, onChanged }: { app: AppRow; onChanged: () => void }) {
  const details = app.stripe!;
  const year = new Date().getFullYear();
  const [since, setSince] = useState(`${year}-01-01`);
  const start = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post("/apps/stripe/import", { since: since || null }),
    onSuccess: onChanged,
  });
  const state = details.import;
  const running = importRunning(state);
  const counts = state?.counts;
  return (
    <>
      <Section className={kit.panel} title={t("Stripe account")} action={<Link to="/payouts"><Icon name="dollar" size={14} />{t("Deposits")}</Link>}>
        {details.own && !details.webhook && (
          <div className="callout callout-danger" role="alert">
            <Icon name="alert" size={16} />
            <div className="grow">
              <div>{t("Stripe can't reach this address, so payments won't show up on their own.")}</div>
              {t("Once Crewtavo has a public https address, connect the key again.")}
            </div>
          </div>
        )}
        {/* A full secret key can make payouts too: a restricted one from the same form can't. */}
        {details.own && details.full_key && (
          <div className="callout callout-warning">
            <Icon name="alert" size={16} />
            <div className="grow">
              {t("This is your full Stripe secret key, which can do anything in your Stripe account, including payouts. Get a restricted key from Stripe, paste it below, then delete the full key in Stripe.")}
              <div className="row wrap app-callout-row" style={{ gap: 8 }}>
                <a className="btn btn-sm" href={STRIPE_NEW_KEY} target="_blank" rel="noreferrer"><Icon name="external" size={14} />{t("Get a key from Stripe")}</a>
                <a className="btn btn-sm btn-ghost" href="#app-setup">{t("Paste it below")}</a>
              </div>
            </div>
          </div>
        )}
        {/* A key made before autopay can't save cards, charge them or refund: the same form, with more permissions. */}
        {details.own && !details.autopay && (
          <div className="callout callout-info">
            <Icon name="card" size={16} />
            <div className="grow">
              {t("Update your key to turn on autopay. Saving cards, charging them and refunds need a new key with more permissions.")}
              <div className="row wrap app-callout-row" style={{ gap: 8 }}>
                <a className="btn btn-sm" href={STRIPE_NEW_KEY} target="_blank" rel="noreferrer"><Icon name="external" size={14} />{t("Get a new key")}</a>
                <a className="btn btn-sm btn-ghost" href="#app-setup">{t("Paste it below")}</a>
              </div>
            </div>
          </div>
        )}
        <Facts>
          <Fact label={t("Account")}>{details.own ? (app.account_label ?? t("Connected")) : t("Using the Stripe account set up for this server")}</Fact>
          <Fact label={t("Mode")} tone="warning">{!details.livemode && t("Test mode")}</Fact>
          <Fact label={t("Last heard")}>{app.last_sync_at && timeAgo(app.last_sync_at)}</Fact>
        </Facts>
        {/* Stripe's own Billing emails would double up on Crewtavo's receipts and failed-payment notices. */}
        {details.own && details.autopay && <p className={kit.note}>{t("In Stripe, turn off emails about failed payments and receipts, so clients don't get two.")}</p>}
      </Section>

      <Section className={kit.panel} title={t("Bring in your Stripe history")}>
        <p className={kit.note}>{t("Invoices you made in Stripe, with their clients and payments, and your bank deposits. Nobody is emailed or texted, and running it again only updates what's already here.")}</p>
        {running ? (
          <span className="app-status" role="status"><span className="spinner" style={{ width: 14, height: 14 }} aria-hidden="true" />{counts ? t.plural(counts.invoices, { one: "Importing… {count} invoice so far", other: "Importing… {count} invoices so far" }) : t("Importing… so far")}</span>
        ) : (
          <div className="row wrap" style={{ gap: 8 }}>
            <Select className="select grow" style={{ maxWidth: 320 }} value={since} onChange={(e) => setSince(e.target.value)} aria-label={t("Import from")}>
              <option value={`${year}-01-01`}>{t("This year")}</option>
              <option value={`${year - 1}-01-01`}>{t("Since January {year}", { year: year - 1 })}</option>
              <option value={`${year - 2}-01-01`}>{t("Since January {year}", { year: year - 2 })}</option>
              <option value="">{t("Everything")}</option>
            </Select>
            <Button icon="download" loading={start.isPending} onClick={() => start.mutate()}>{state ? t("Import again") : t("Import")}</Button>
          </div>
        )}
        {state?.status === "done" && counts && (
          <p className={kit.note}>
            {t("Imported {when}: {invoices}, {payments}, {clients} and {payouts}.", {
              when: state.finished_at ? timeAgo(state.finished_at) : "",
              invoices: t.plural(counts.invoices, { one: "{count} invoice", other: "{count} invoices" }),
              payments: t.plural(counts.payments, { one: "{count} payment", other: "{count} payments" }),
              clients: t.plural(counts.clients, { one: "{count} new client", other: "{count} new clients" }),
              payouts: t.plural(counts.payouts, { one: "{count} deposit", other: "{count} deposits" }),
            })}
          </p>
        )}
        {/* The cards that came in wait for each client to confirm autopay (or the owner to vouch): Settings → Payments. */}
        {state?.status === "done" && Boolean(counts?.cards) && (
          <span className="app-status">
            <Icon name="card" size={14} /> <Link to="/settings?tab=payments">{t.plural(counts!.cards!, { one: "{count} client has a card saved in Stripe.", other: "{count} clients have a card saved in Stripe." })}</Link>
            {counts!.cards_unmatched ? <span className="muted"> {t("{count} more couldn't be matched to one client by email.", { count: counts!.cards_unmatched })}</span> : null}
          </span>
        )}
        {state?.status === "done" && state.cards_error && (
          <span className="field-error">{t("The cards saved in Stripe didn't come in: {error}. Import again to try once more.", { error: translateError(t.locale, state.cards_error.replace(/\.$/, "")) })}</span>
        )}
        {state?.status === "failed" && <span className="field-error">{t("The import stopped: {error}. Run it again; anything already imported is kept.", { error: translateError(t.locale, state.error ?? "") })}</span>}
        {start.error && <span className="field-error">{(start.error as Error).message}</span>}
      </Section>
    </>
  );
}
