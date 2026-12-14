/**
 * The Crewtavo Terms and license this server runs, open to anyone (/license). Intuit asks a
 * business's own QuickBooks app for a license agreement address, and this is it (AppKeysCard).
 * In the frame of the screens before the app (AuthLayout), as a page to read: no card around it.
 */
import { useEffect } from "react";
import { Section } from "@/components/ui/Section";
import { AuthLayout } from "@/features/auth/LoginPage";
import authStyles from "@/features/auth/auth.module.css";
import { LicenseNotice, TermsSummary, TermsText } from "@/features/legal/License";
import styles from "./license.module.css";
import { getLocale, t } from "@/lib/i18n";

export function LicensePage() {
  useEffect(() => {
    document.title = t("Crewtavo Terms and License");
  }, []);
  return (
    <AuthLayout>
      <div className={`${authStyles.flow} ${authStyles.wide} ${styles.page}`}>
        <div>
          <h1 className={authStyles.title}>{t("The Crewtavo Terms")}</h1>
          <p className={authStyles.sub}>{t("The terms the business that runs this server agreed to when it set up Crewtavo.")}</p>
          {/* The terms and license themselves stay in English whatever the page's language: they are the
              binding text, and a translation could only ever be a courtesy. Said so in Spanish. */}
          {getLocale() === "es" && <p className={authStyles.sub}>{t("The English text of the terms and the license is the legally binding one.")}</p>}
        </div>
        <TermsSummary />
        <TermsText open />
        <Section title={t("License")}>
          <LicenseNotice />
        </Section>
      </div>
    </AuthLayout>
  );
}
