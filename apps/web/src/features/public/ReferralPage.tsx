/** A client's referral link (/refer/:token): their friend asks for a quote, credited to the client. */
import { addressLabels } from "@crewtavo/core/countries";
import { textDisclosure } from "@crewtavo/core/marketing";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { PrivacyFooter } from "@/components/ui/PrivacyLink";
import { clientLocale, t, T, type Locale, useClientLocale } from "@/lib/i18n";
import { linkToken } from "@/lib/linkToken";
import { publicFetch, useTurnstile } from "@/lib/publicApi";
import { setCountry } from "@/lib/format";
import { formatPhoneTyping } from "@/lib/validate";
import { Broken, ClientBody, ClientHeader, ClientPage, ClientSkeleton, Done, kit as k } from "./ClientKit";

interface ReferralView {
  /** The language the page resolved for the client whose link this is. Left out by older servers. */
  locale?: Locale | null;
  company: { name: string; phone: string | null; website: string | null; country?: string | null; logo?: string | null; color?: string | null; texts?: boolean; privacy_url?: string | null };
  referrer: string;
  offer: string | null;
  /** "Ana gets a credit from Acme if you become a client.", when the business gives one. */
  disclosure?: string | null;
}

export function ReferralPage() {
  const { token: raw = "" } = useParams();
  const token = linkToken(raw);
  const view = useQuery({ queryKey: ["referral", token], retry: false, queryFn: () => publicFetch<ReferralView>(`/public/refer/${token}`) });
  useClientLocale(view.data ? clientLocale(view.data.locale, null) : undefined);
  const [f, setF] = useState({ name: "", email: "", phone: "", line1: "", city: "", postal_code: "", details: "" });
  const turnstile = useTurnstile(Boolean(view.data));
  const set = (key: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [key]: e.target.value });
  const submit = useMutation({
    mutationFn: () =>
      publicFetch<{ reference: number }>(`/public/refer/${token}`, {
        name: f.name.trim(),
        email: f.email.trim() || undefined,
        phone: f.phone.trim() || undefined,
        address: { line1: f.line1.trim(), city: f.city.trim() || undefined, postal_code: f.postal_code.trim() || undefined },
        details: f.details.trim() || undefined,
        turnstile_token: turnstile.token || undefined,
      }),
    // Its Turnstile answer was used up on this send: the next one needs a new one.
    onError: () => turnstile.reset(),
  });
  useEffect(() => {
    if (view.data) document.title = t("{referrer} recommends {company}", { referrer: view.data.referrer, company: view.data.company.name });
    // Phone boxes read numbers as the business's country writes them (lib/validate.ts); there's no session here to say it.
    if (view.data) setCountry({ country: view.data.company.country });
  });
  const missingContact = !f.email.trim() && !f.phone.trim();
  // The button stays on; trying it without a way to reach them says so on the email field.
  const [tried, setTried] = useState(false);

  return (
    <ClientPage color={view.data?.company.color}>
      {view.data && <ClientHeader name={view.data.company.name} logo={view.data.company.logo} phone={view.data.company.phone} />}
      <ClientBody>
        {view.isPending && <ClientSkeleton lines={3} />}
        {view.error && <Broken title={t("This link isn't working")}>{(view.error as Error).message}</Broken>}
        {view.data && (
          <>
            {submit.isSuccess ? (
              <Done title={t("Thanks, we'll be in touch")}>
                <p className={k.doneText}>{t("{company} will contact you soon about your request (reference #{number}).", { company: view.data.company.name, number: submit.data.reference })}</p>
                {view.data.company.phone && (
                  <p className={k.doneText}>
                    <T text="Questions? Call <link>{phone}</link>" link={(inner) => <a className={k.link} href={`tel:${view.data.company.phone}`}>{inner}</a>} phone={view.data.company.phone} />
                  </p>
                )}
              </Done>
            ) : (
              <>
                <section className={k.card} aria-labelledby="referral-title">
                  <p className={k.kick}><Icon name="gift" size={14} />{t("Referred by {referrer}", { referrer: view.data.referrer })}</p>
                  <h1 id="referral-title" className={cx(k.title, k.long)}>{t("{referrer} thinks you'll like working with {company}", { referrer: view.data.referrer, company: view.data.company.name })}</h1>
                  {view.data.offer && <p className={k.offer}>{view.data.offer}</p>}
                  {/* The person recommending gets a credit: the friend is told, where they read the recommendation. */}
                  {view.data.disclosure && <p className={k.msg}>{view.data.disclosure}</p>}
                </section>
                <form className={cx(k.card, k.formCard, k.form)} aria-label={t("Request a quote")} onSubmit={(e: FormEvent) => { e.preventDefault(); setTried(true); if (!missingContact) submit.mutate(); }}>
                  <section className={k.part} aria-labelledby="referral-you">
                    <h2 id="referral-you" className={k.legend}>{t("How to reach you")}</h2>
                    <div className={k.grid2}>
                      <Field className={k.full} label={t("Your name")} requiredMessage={t("Enter your name, so we know who to reply to.")}><input className="input" value={f.name} onChange={set("name")} required minLength={2} maxLength={120} autoComplete="name" /></Field>
                      <Field label={t("Email")} error={tried && missingContact ? t("Add an email or a phone number, so we can reach you.") : null}><input className="input" type="email" value={f.email} onChange={set("email")} maxLength={200} autoComplete="email" /></Field>
                      <Field label={t("Phone")} hint={view.data.company.texts ? textDisclosure(view.data.company.name) : undefined}><input className="input" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: formatPhoneTyping(e.target.value) })} maxLength={30} autoComplete="tel" /></Field>
                    </div>
                    {missingContact && !tried && (f.name || f.line1) && <p className={k.note}>{t("Add an email or phone number so we can reach you.")}</p>}
                  </section>
                  <section className={k.part} aria-labelledby="referral-where">
                    <h2 id="referral-where" className={k.legend}>{t("Where the work is")}</h2>
                    <Field label={t("Address where you need the work")} requiredMessage={t("Enter the address where the work is.")}><input className="input" value={f.line1} onChange={set("line1")} required minLength={3} maxLength={200} autoComplete="address-line1" /></Field>
                    <div className={cx(k.grid2, k.pair)}>
                      <Field label={t("City")}><input className="input" value={f.city} onChange={set("city")} maxLength={100} autoComplete="address-level2" /></Field>
                      <Field label={addressLabels(view.data.company.country).postalCode}><input className="input" value={f.postal_code} onChange={set("postal_code")} maxLength={12} autoComplete="postal-code" /></Field>
                    </div>
                  </section>
                  <section className={k.part} aria-labelledby="referral-job">
                    <h2 id="referral-job" className={k.legend}>{t("About the job")}</h2>
                    <Field label={t("What do you need?")} optional><textarea className="textarea" value={f.details} onChange={set("details")} maxLength={4000} /></Field>
                  </section>
                  <div ref={turnstile.ref} className={k.check} />
                  <div className={k.bar}>
                    <FormError error={submit.error} />
                    <FormChecks />
                    <Button type="submit" variant="primary" size="lg" className={k.cta} icon="send" loading={submit.isPending} disabled={turnstile.required && !turnstile.token}>{t("Request a quote")}</Button>
                  </div>
                </form>
              </>
            )}
            <div className={k.foot}><PrivacyFooter url={view.data.company.privacy_url} /></div>
          </>
        )}
      </ClientBody>
    </ClientPage>
  );
}
