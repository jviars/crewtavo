import { Link } from "react-router-dom";
import { useDocumentTitle } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/States";
import { t } from "@/lib/i18n";

/** A link to a screen that isn't there: said plainly on the page itself, no box around it. */
export function NotFound() {
  useDocumentTitle(t("Page not found"));
  return (
    <EmptyState icon="search" title={t("Page not found")} action={<Link className="btn btn-primary" to="/">{t("Go home")}</Link>}>
      {t("That page doesn't exist or was moved.")}
    </EmptyState>
  );
}
