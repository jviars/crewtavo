/**
 * Settings → Company → Invoice email: the business's own words for the email that sends an invoice
 * (settings.invoice_email, core invoiceEmail.ts), with fields from the invoice in them. The send
 * dialog fills them in for each invoice (quotes/SendDialog.tsx). Saved on their own
 * (merge_company_settings), so they never undo a change made elsewhere meanwhile. Off, an invoice
 * goes with Crewtavo's usual email, in each client's own language.
 */
import { INVOICE_EMAIL_BODY_MAX, INVOICE_EMAIL_FIELDS, INVOICE_EMAIL_SUBJECT_MAX, invoiceEmail, starterInvoiceEmail } from "@crewtavo/core/invoiceEmail";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button, useJustDone } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Section } from "@/components/ui/Section";
import { TokenButtons } from "@/components/ui/TokenButtons";
import { supabase, unwrap } from "@/lib/api";
import { loadSettings } from "@/lib/companySettings";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import p from "./Prefs.module.css";
import { SwitchRow } from "./SettingsKit";

export interface InvoiceEmailForm {
  on: boolean;
  subject: string;
  body: string;
}

/** The form's values from the company's settings: the saved email, or the starter to write from. */
export function invoiceEmailForm(settings: unknown): InvoiceEmailForm {
  const own = invoiceEmail(settings);
  const starter = starterInvoiceEmail(t);
  return own ? { on: true, subject: own.subject || starter.subject, body: own.body } : { on: false, ...starter };
}

/** What's saved: the business's own email, or null for Crewtavo's usual one. Throws the field's message when there's nothing to send. */
export function invoiceEmailSetting(f: InvoiceEmailForm): { subject: string; body: string } | null {
  if (!f.on) return null;
  const body = f.body.trim();
  if (!body) throw new Error(t("Write the message, or turn your own invoice email off."));
  return { subject: f.subject.trim().replace(/\s+/g, " "), body };
}

export function InvoiceEmailSettings() {
  const session = useSession();
  const { company } = session;
  const queryClient = useQueryClient();
  const details = useQuery({
    queryKey: ["company", company.id],
    queryFn: async () => {
      const [row, settings] = await Promise.all([supabase().from("companies").select("name, slug, phone, email, website, address, timezone, currency, trade_preset").eq("id", company.id).single(), loadSettings(company.id)]);
      return { ...unwrap(row), settings };
    },
  });
  const [f, setF] = useState<InvoiceEmailForm | null>(null);
  useEffect(() => {
    if (details.data && !f) setF(invoiceEmailForm(details.data.settings));
  }, [details.data, f]);
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  // A field goes into whichever box was written in last.
  const [target, setTarget] = useState<"subject" | "body">("body");
  const save = useMutation({
    meta: { inline: true },
    mutationFn: async (v: InvoiceEmailForm) => {
      unwrap(await supabase().rpc("merge_company_settings", { p_company: company.id, p_settings: { invoice_email: invoiceEmailSetting(v) } as never }));
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["company", company.id] });
      void session.refresh();
    },
  });
  const saved = useJustDone(save);
  if (!f) return null;
  const was = details.data ? invoiceEmailForm(details.data.settings) : f;
  // Off, the words below it don't count: turning it off and on again isn't a change.
  const dirty = f.on !== was.on || (f.on && (f.subject !== was.subject || f.body !== was.body));
  const starter = starterInvoiceEmail(t);
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(f); }}>
      <Section level={3} title={t("Invoice email")}>
        <div className="set-rows">
          <SwitchRow
            label={t("Write your own invoice email")}
            hint={t("When you send an invoice, the email starts with these words and that invoice's details filled in, and you can still change them before it goes. Off: Crewtavo's usual email, in each client's language.")}
            checked={f.on}
            onChange={(on) => setF({ ...f, on })}
          />
        </div>
        {f.on && (
          <div className={p.after}>
            <Field label={t("Subject")}>
              <input ref={subjectRef} className="input" value={f.subject} onFocus={() => setTarget("subject")} onChange={(e) => setF({ ...f, subject: e.target.value })} maxLength={INVOICE_EMAIL_SUBJECT_MAX} />
            </Field>
            <Field label={t("Message")} hint={t("{link} is where the link to the invoice goes. Take it out and the link goes at the end.", { link: "{{link}}" })}>
              <textarea ref={bodyRef} className="textarea" rows={10} value={f.body} onFocus={() => setTarget("body")} onChange={(e) => setF({ ...f, body: e.target.value })} maxLength={INVOICE_EMAIL_BODY_MAX} required />
            </Field>
            <div className="field">
              <span>{t("Add from the invoice")}</span>
              <TokenButtons tokens={INVOICE_EMAIL_FIELDS} target={target === "subject" ? subjectRef : bodyRef} onInsert={(text) => setF({ ...f, [target]: text })} />
            </div>
            {(f.subject !== starter.subject || f.body !== starter.body) && (
              <div>
                <Button size="sm" variant="ghost" icon="undo" onClick={() => setF({ ...f, ...starter })}>{t("Start from Crewtavo's words again")}</Button>
              </div>
            )}
          </div>
        )}
        <FormError error={save.error} />
        <div className={p.groupSave}>
          <Button type="submit" size="sm" loading={save.isPending} done={saved} disabled={!dirty && !saved}>{t("Save")}</Button>
          {dirty && !save.isPending && <span className="set-save-note">{t("Not saved yet")}</span>}
        </div>
      </Section>
    </form>
  );
}
