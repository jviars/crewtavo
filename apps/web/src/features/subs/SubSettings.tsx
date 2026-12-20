/**
 * The subs' settings, opened from the quiet line at the foot of the list (and its More menu):
 * whether subs get reminders when their insurance is about to run out, and which countries' numbers
 * get sign-in codes by text.
 */
import { subSettings } from "@crewtavo/core/subs";
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { supabase, unwrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { countryLabel, readCallingCode, withCountry } from "./signInCountries";
import styles from "./Subs.module.css";
import { t } from "@/lib/i18n";

export function SubSettingsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={t("Reminders and sign-in codes")} size="md" focusField={false}>
      <div className="dialog-body">
        <div className={styles.settings}>
          <Reminders />
          <SignInCountries />
        </div>
        <div className="form-actions"><Button variant="primary" onClick={onClose}>{t("Done")}</Button></div>
      </div>
    </Dialog>
  );
}

/** Whether subs hear about their own certificates running out (companies.settings.subs.remind_subs). The office always does. */
function Reminders() {
  const session = useSession();
  const on = subSettings(session.company.settings).remind_subs;
  const save = useMutation({
    meta: { inline: true },
    mutationFn: async (value: boolean) => unwrap(await supabase().rpc("set_sub_reminders", { p_company: session.company.id, p_remind_subs: value })),
    onSuccess: async (_r, value) => {
      await session.refresh();
      toast.success(value ? t("Subs will get reminders") : t("Subs won't get reminders"));
    },
  });
  const checked = save.isPending ? Boolean(save.variables) : on;
  return (
    <div className={styles.setting}>
      <h3 className={styles.settingTitle}>{t("Reminders")}</h3>
      <label className="switch-row">
        <input type="checkbox" className="switch" checked={checked} disabled={save.isPending} onChange={(e) => save.mutate(e.target.checked)} />
        {t("Remind subs when their insurance is about to expire")}
      </label>
      <span className={styles.hint}>
        {t("30 days and 7 days before, and on the day it ends, we email or text them a link to send the new one. You get a notification either way.")}
      </span>
      <FormError error={save.error} />
    </div>
  );
}

/**
 * Which countries' numbers get a sign-in code by text when a sub signs in on a new phone
 * (companies.settings.subs.sign_in_countries, set_sub_sign_in_countries). US and Canada always do.
 */
function SignInCountries() {
  const session = useSession();
  const saved = subSettings(session.company.settings).sign_in_countries;
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    meta: { inline: true },
    mutationFn: async (countries: string[]) => unwrap(await supabase().rpc("set_sub_sign_in_countries", { p_company: session.company.id, p_countries: countries })),
    onSuccess: async () => {
      setDraft("");
      await session.refresh();
    },
  });
  const countries = save.isPending && save.variables ? save.variables : saved;
  function add(e: FormEvent) {
    e.preventDefault();
    const read = readCallingCode(draft, countries);
    if ("error" in read) return setProblem(read.error);
    setProblem(null);
    save.mutate(withCountry(countries, read.code));
  }
  return (
    <form className={styles.setting} onSubmit={add}>
      <h3 className={styles.settingTitle}>{t("Sign-in codes by text")}</h3>
      <span className={styles.hint}>
        {t("A sub on a new phone can sign in with a code we text them. Texts cost money, so codes only go to the countries here, which stops strangers running up your bill. For a sub outside the US and Canada, save their number starting with + and the country code, like +52 55 1234 5678.")}
      </span>
      <div className="row wrap" style={{ gap: 6 }}>
        <span className="chip">{t("+1 US and Canada")}</span>
        {countries.map((code) => (
          <span key={code} className="chip">
            {countryLabel(code)}
            <button type="button" aria-label={t("Stop texting codes to {country}", { country: countryLabel(code) })} disabled={save.isPending} onClick={() => save.mutate(countries.filter((c) => c !== code))}><Icon name="x" size={12} bold /></button>
          </span>
        ))}
      </div>
      <div className="row" style={{ gap: 8 }}>
        <div className="input-group" style={{ maxWidth: 200 }}>
          <span className="addon">+</span>
          <input className="input" inputMode="numeric" value={draft} onChange={(e) => { setDraft(e.target.value); setProblem(null); }} placeholder="44" maxLength={8} aria-label={t("Country calling code")} />
        </div>
        <Button type="submit" loading={save.isPending} disabled={!draft.trim()}>{t("Add a country")}</Button>
      </div>
      {problem && <p role="alert" className="field-error" style={{ margin: 0 }}>{problem}</p>}
      {!session.config.features.sms && (
        <span className={styles.hint}>
          {session.config.features.email
            ? t("Texting isn't set up on this Crewtavo yet, so codes go out by email instead, to subs with an email on file.")
            : t("Texting isn't set up on this Crewtavo yet, so no codes go out for now.")}
        </span>
      )}
      <FormError error={save.error} />
    </form>
  );
}
