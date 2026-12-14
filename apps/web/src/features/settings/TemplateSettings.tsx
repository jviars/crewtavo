/**
 * Settings → Document style: how a business's estimates, proposals and invoices look, in every
 * trade. The letterhead (Crewtavo's in a style, color and lettering, or the business's own, uploaded),
 * the license and insurer, the contract (the terms printed above the signatures, and which of the
 * business's contract sections every estimate and every invoice prints, from Settings → Contract
 * terms), the signature lines and the footer, with a live preview of the pages (letter size, or A4
 * outside the US and Canada).
 * A business can keep several templates (one is the default; a quote can pick another). One that
 * never saved a template prints with the built-in one, and its first save keeps it as "Standard".
 */
import {
  defaultTerms,
  documentColor,
  HEADER_STYLES,
  ownLetterhead,
  TEMPLATE_COLORS,
  TEMPLATE_LIMITS,
  templateSettings,
  type HeaderStyle,
  type TemplateSettings as Template,
} from "@crewtavo/core/documents";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { LibrarySection } from "@crewtavo/core/contracts";
import { useEffect, useId, useMemo, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button, useJustDone } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Loading, SectionSkeleton, Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { hasRole, useSession } from "@/lib/session";
import { undoable } from "@/lib/undo";
import { CLASSIC_FONT, DocumentSheet, PrintableDocument, printDocument } from "../documents/EstimateDocument";
import { documentCompany, letterheadKey, sampleDocument, templatesKey, useLetterhead, useTemplates, websiteLabel, type TemplateRow } from "../documents/data";
import { CompanyLogo } from "./CompanyLogo";
import { contractPreview, contractSummary, inLibraryOrder, pickSection, placeLabel, useContractSections } from "./ContractSettings";
import { OwnLetterhead } from "./OwnLetterhead";
import { SettingsActions, SwitchRow, usePhoneLayout } from "./SettingsKit";
import { SpanishTermsNote } from "./SpanishTerms";
import styles from "./TemplateSettings.module.css";
import { Select } from "@/components/ui/Select";
import { msg, T, t } from "@/lib/i18n";

type SectionId = "letterhead" | "details" | "contract" | "signatures" | "footer";

/** Before the contract sections load (or when there are none). */
const NO_SECTIONS: LibrarySection[] = [];

/** The tagline's placeholder, in the trade's words (companies.trade_preset). */
const TAGLINES: Record<string, string> = {
  roofing_exteriors: msg("Roofing · Siding · Gutters"),
  lawn_exterior: msg("Mowing · Cleanups · Snow removal"),
  paving: msg("Paving · Sealcoating · Striping"),
  landscaping: msg("Design · Planting · Patios"),
  plumbing: msg("Repairs · Drains · Water heaters"),
  hvac: msg("Heating · Cooling · Maintenance plans"),
  electrical: msg("Repairs · Panels · EV chargers"),
  handyman: msg("Repairs · Installs · Odd jobs"),
  cleaning: msg("Homes · Offices · Move-outs"),
  pool_service: msg("Weekly service · Openings · Repairs"),
  pest_control: msg("Pest plans · Termites · Rodents"),
};

export function TemplateSettings() {
  const templates = useTemplates();
  const [selected, setSelected] = useState<string | null>(null);

  if (templates.isPending) {
    return (
      <Loading label={t("Loading your document style")}>
        <div className={styles.wrap}>
          <Skeleton width="55%" height={12} />
          <div className={styles.layout}>
            <div className={styles.controls}><SectionSkeleton rows={3} /><SectionSkeleton rows={2} /></div>
            <div className={styles.preview}><Skeleton height={520} radius={4} /></div>
          </div>
        </div>
      </Loading>
    );
  }
  if (templates.error) return <ErrorState error={templates.error} onRetry={() => templates.refetch()} />;
  const rows = templates.data;
  const current = rows.find((r) => r.id === selected) ?? rows.find((r) => r.is_default) ?? rows[0] ?? null;
  return <TemplateEditor key={current?.id ?? "built-in"} row={current} rows={rows} onSelect={setSelected} />;
}

function TemplateEditor({ row, rows, onSelect }: { row: TemplateRow | null; rows: TemplateRow[]; onSelect: (id: string | null) => void }) {
  const session = useSession();
  const { company } = session;
  const isAdmin = hasRole(session, "admin");
  const queryClient = useQueryClient();
  const letterhead = useLetterhead();
  // A business that never saved a template starts from the built-in look, with its trade's starter terms.
  const trade = company.trade_preset;
  const saved = useMemo(() => templateSettings(row?.settings, trade), [row, trade]);
  const [tpl, setTpl] = useState<Template>(saved);
  const [open, setOpen] = useState<Record<SectionId, boolean>>({ letterhead: true, details: true, contract: false, signatures: true, footer: false });
  const [previewing, setPreviewing] = useState<"estimate" | "invoice">("estimate");
  const library = useContractSections();
  const [naming, setNaming] = useState<null | "new" | "rename">(null);
  const dirty = JSON.stringify(tpl) !== JSON.stringify(saved);
  const set = <K extends keyof Template>(key: K, value: Template[K]) => setTpl((prev) => ({ ...prev, [key]: value }));
  const toggle = (id: SectionId) => setOpen((prev) => ({ ...prev, [id]: !prev[id] }));
  const reload = () => queryClient.invalidateQueries({ queryKey: templatesKey(company.id) });

  // The logo is changed right here (or in Settings → Company): the preview picks it up.
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type === "updated" && event.action.type === "success") queryClient.invalidateQueries({ queryKey: letterheadKey(company.id) });
      }),
    [queryClient, company.id],
  );

  const save = useMutation({
    // The button says it saved, except after the first save: the editor starts again on the new
    // template then, so a toast says it instead.
    meta: { inline: true, success: (r: { first: boolean }) => (r.first ? t("Document style saved") : null) },
    mutationFn: async () => {
      const settings = templateSettings(tpl, trade);
      if (row) {
        unwrap(await supabase().from("document_templates").update({ settings: settings as never }).eq("id", row.id));
        return { id: row.id, settings, first: false };
      }
      // The first save keeps the built-in look as the business's own "Standard", used everywhere.
      const created = unwrap(await supabase().from("document_templates").insert({ company_id: company.id, name: "Standard", is_default: true, settings: settings as never }).select("id").single());
      return { id: created.id, settings, first: true };
    },
    onSuccess: ({ id, settings }) => {
      setTpl(settings);
      onSelect(id);
      return reload();
    },
  });

  const create = useMutation({
    meta: { inline: true, success: (r: { name: string }) => t("“{name}” is ready. Change it, then save.", { name: r.name }) },
    mutationFn: async (name: string) => {
      // Before the business has a template of its own, the one it's been using becomes "Standard".
      if (!row) unwrap(await supabase().from("document_templates").insert({ company_id: company.id, name: "Standard", is_default: true, settings: saved as never }));
      const created = unwrap(await supabase().from("document_templates").insert({ company_id: company.id, name, is_default: false, settings: saved as never }).select("id, name").single());
      return created;
    },
    onSuccess: (created) => {
      setNaming(null);
      onSelect(created.id);
      return reload();
    },
  });

  const rename = useMutation({
    meta: { inline: true, success: t("Document style renamed") },
    mutationFn: async (name: string) => unwrap(await supabase().from("document_templates").update({ name }).eq("id", row!.id)),
    onSuccess: () => {
      setNaming(null);
      return reload();
    },
  });

  const makeDefault = useMutation({
    meta: { success: () => t("“{name}” is now used for every estimate and invoice, unless a quote picks another.", { name: row?.name ?? "" }) },
    mutationFn: async () => {
      // One default at a time (a unique index): the old one steps down first.
      unwrap(await supabase().from("document_templates").update({ is_default: false }).eq("company_id", company.id).eq("is_default", true));
      unwrap(await supabase().from("document_templates").update({ is_default: true }).eq("id", row!.id));
    },
    onSettled: reload,
  });

  const remove = useMutation({
    meta: { inline: true },
    mutationFn: async (id: string) => unwrap(await supabase().from("document_templates").delete().eq("id", id)),
    onSettled: reload,
  });
  // Gone at once, with Undo. Quotes that use it print with the default template once it's deleted for real.
  const deleteTemplate = (doomed: TemplateRow) =>
    undoable({
      title: t("Document style deleted"),
      hide: () => {
        void queryClient.cancelQueries({ queryKey: templatesKey(company.id) });
        queryClient.setQueryData<TemplateRow[]>(templatesKey(company.id), (old) => old?.filter((r) => r.id !== doomed.id));
        onSelect(null);
      },
      restore: () => {
        queryClient.setQueryData<TemplateRow[]>(templatesKey(company.id), (old) => (old && !old.some((r) => r.id === doomed.id) ? [...old, doomed].sort((a, b) => a.name.localeCompare(b.name)) : old));
        onSelect(doomed.id);
      },
      commit: () => remove.mutateAsync(doomed.id),
    });
  const justSaved = useJustDone(save);
  const phone = usePhoneLayout();

  /** Leaving a template with changes that aren't saved asks first. */
  const leave = async () => !dirty || confirm({ title: t("Discard your changes?"), body: t("The changes you made to this style aren't saved."), confirmLabel: t("Discard changes"), danger: true });

  // If the business's details can't load, the page still shows what the session knows.
  const doc = letterhead.data ?? documentCompany(company);
  const brand = documentColor({ color: null }, doc.settings);
  const custom = tpl.color && !TEMPLATE_COLORS.some((c) => c.hex === tpl.color) ? tpl.color : null;
  const colorName = tpl.color === null ? t("Brand color") : t(TEMPLATE_COLORS.find((c) => c.hex === tpl.color)?.name ?? msg("Custom"));
  const color = documentColor(tpl, doc.settings);
  const logoPath = ((doc.settings as { branding?: { logo?: string | null } } | null)?.branding?.logo ?? null) || null;
  const sample = sampleDocument(company.trade_preset);
  const name = row?.name ?? t("Standard");
  const isDefault = row ? row.is_default : true;
  const own = ownLetterhead(tpl);
  // Crewtavo's header prints at the top unless the business's own letterhead has a top.
  const builtInTop = !own.header;
  const sections = library.data ?? NO_SECTIONS;
  // Sections deleted from the library since don't print, so they don't count.
  const counted = (ids: string[]) => (library.data ? inLibraryOrder(ids, library.data).length : ids.length);
  // The sample with the contract this template prints, filled in like a real estimate's (or invoice's).
  const preview = useMemo(
    () => contractPreview({ kind: previewing, sample, template: tpl, library: sections, company: { name: doc.name, phone: doc.phone, timezone: company.timezone, currency: company.currency } }),
    [previewing, sample, tpl, sections, doc.name, doc.phone, company.timezone, company.currency],
  );

  const summary: Record<SectionId, string> = {
    letterhead: letterheadSummary(tpl, colorName),
    details: [doc.name, tpl.show_license && tpl.license.trim() ? t("License {number}", { number: tpl.license.trim() }) : null].filter(Boolean).join(" · "),
    contract: contractSummary(tpl.terms, counted(tpl.sections), counted(tpl.invoice_sections)),
    signatures: tpl.customer_signs && tpl.company_signs ? t("The customer and your company sign") : tpl.customer_signs ? t("The customer signs") : tpl.company_signs ? t("Your company signs") : t("No signature lines"),
    footer: [own.footer ? t("Your letterhead's bottom") : tpl.footer.trim(), tpl.page_numbers ? t("Page numbers") : null].filter(Boolean).join(" · ") || t("Nothing along the bottom"),
  };

  return (
    <div className={styles.wrap}>
      <SettingsActions>
        <Menu
          label={t("More for this style")}
          title={name}
          triggerClassName="btn btn-icon"
          items={[
            { label: t("Print a sample"), icon: "printer", kbd: "P", onSelect: () => void printDocument() },
            { separator: true },
            { label: t("New style"), icon: "plus", kbd: "N", onSelect: async () => { if (await leave()) setNaming("new"); } },
            { label: t("Rename"), icon: "edit", hidden: !row, onSelect: () => setNaming("rename") },
            { label: t("Make it the default"), icon: "check", hidden: !row || isDefault, onSelect: () => makeDefault.mutate() },
            { separator: true, hidden: !row || isDefault },
            { label: t("Delete style"), icon: "trash", danger: true, hidden: !row || isDefault, onSelect: () => row && deleteTemplate(row) },
          ]}
        />
        {/* A phone floats it over the page, so it shows there only once there's something to save. */}
        {(!phone || dirty || justSaved || save.isPending) && (
          <Button variant="primary" icon="check" loading={save.isPending} done={justSaved} disabled={!dirty && !justSaved} onClick={() => save.mutate()}>{t("Save style")}</Button>
        )}
      </SettingsActions>

      <div className={styles.bar}>
        <div className={styles.tools}>
          <label className={styles.picker}>
            <span>{t("Style")}</span>
            <Select
              className="select"
              value={row?.id ?? ""}
              // The size .picker select gives the native one, for the list's button too.
              style={{ width: "auto", minWidth: 200, maxWidth: "100%" }}
              onChange={async (e) => {
                const next = e.target.value;
                if (await leave()) onSelect(next || null);
              }}
            >
              {rows.length ? rows.map((r) => <option key={r.id} value={r.id}>{r.is_default ? t("{name} (default)", { name: r.name }) : r.name}</option>) : <option value="">{t("Standard (default)")}</option>}
            </Select>
          </label>
          <span className={styles.which}>
            {isDefault ? t("Used for every estimate and invoice, unless a quote picks another.") : t("Used on the quotes that pick it. Pick it on a quote, beside its totals.")}
          </span>
          {dirty && <span className={styles.dirty} aria-live="polite">{t("Not saved yet")}</span>}
        </div>
        <FormError error={save.error} />
      </div>

      <div className={styles.layout}>
        <div className={styles.controls}>
          <Fold id="letterhead" title={t("Letterhead")} summary={summary.letterhead} open={open.letterhead} onToggle={toggle}>
            <div className={styles.group}>
              {/* The fold's own heading says it: the name is for the switch. */}
              <span className="sr-only" id="letterhead-kind">{t("Letterhead")}</span>
              <div className="segmented" role="group" aria-labelledby="letterhead-kind" style={{ justifySelf: "start" }}>
                <button type="button" aria-pressed={tpl.letterhead === "built_in"} onClick={() => set("letterhead", "built_in")}>{t("Crewtavo's")}</button>
                <button type="button" aria-pressed={tpl.letterhead === "custom"} onClick={() => set("letterhead", "custom")}>{t("Your own")}</button>
              </div>
            </div>

            {tpl.letterhead === "custom" && (
              <OwnLetterhead
                header={tpl.letterhead_header}
                footer={tpl.letterhead_footer}
                onChange={(pictures) => setTpl((prev) => ({ ...prev, letterhead: "custom", letterhead_header: pictures.header, letterhead_footer: pictures.footer }))}
              />
            )}
            {own.footer && builtInTop && <p className={styles.note}>{t("Your letterhead has no top, so Crewtavo's header prints at the top of the first page, in the style below.")}</p>}

            {builtInTop && (
              <>
                <div className={styles.group}>
                  <span className={styles.label} id="header-style">{t("Header style")}</span>
                  <div className={styles.tiles} role="group" aria-labelledby="header-style">
                    {HEADER_STYLES.map((h) => (
                      <button key={h.id} type="button" className={styles.tile} aria-pressed={tpl.header === h.id} onClick={() => set("header", h.id)}>
                        <MiniHeader style={h.id} color={color} />
                        {t(h.label)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className={styles.group}>
                  <span className={styles.label}>{t("Logo")}</span>
                  {isAdmin ? (
                    <CompanyLogo path={logoPath} />
                  ) : doc.logo ? (
                    <div className="row wrap" style={{ gap: 12 }}>
                      <span className={styles.logoTile}><img src={doc.logo} alt={t("Your logo")} /></span>
                      <span className="set-note">{t("From Settings → Company. An admin can change it there.")}</span>
                    </div>
                  ) : (
                    <span className="set-note">{t("No logo yet, so your initials go at the top. An admin can add a logo in Settings → Company.")}</span>
                  )}
                </div>
              </>
            )}

            <div className={styles.group}>
              <span className={styles.label} id="doc-color">{t("Color")} <span className={styles.labelNote}>{colorName}</span></span>
              <div className={styles.swatches} role="group" aria-labelledby="doc-color">
                <button type="button" className={styles.brandSwatch} style={{ "--swatch": brand } as CSSProperties} aria-pressed={tpl.color === null} onClick={() => set("color", null)}>
                  {t("Brand color")}
                </button>
                {TEMPLATE_COLORS.map((c) => (
                  <button key={c.hex} type="button" className={styles.swatch} title={t(c.name)} aria-label={t(c.name)} aria-pressed={tpl.color === c.hex} style={{ background: c.hex, "--swatch": c.hex } as CSSProperties} onClick={() => set("color", c.hex)} />
                ))}
                {custom && <button type="button" className={styles.swatch} title={t("Custom")} aria-label={t("Custom color")} aria-pressed style={{ background: custom, "--swatch": custom } as CSSProperties} />}
              </div>
              <span className="set-note">{t("Brand color is the one in Settings → Company, also on your Client Hub.")}</span>
            </div>

            <div className={styles.group}>
              <span className={styles.label} id="lettering">{t("Lettering")}</span>
              <div className="segmented" role="group" aria-labelledby="lettering" style={{ justifySelf: "start" }}>
                <button type="button" aria-pressed={tpl.font === "modern"} onClick={() => set("font", "modern")}>{t("Modern")}</button>
                <button type="button" aria-pressed={tpl.font === "classic"} onClick={() => set("font", "classic")} style={{ fontFamily: CLASSIC_FONT, fontSize: 14 }}>{t("Classic")}</button>
              </div>
            </div>
          </Fold>

          <Fold id="details" title={t("Business details")} summary={summary.details} open={open.details} onToggle={toggle}>
            {own.header && <p className={styles.note}>{t("Your own letterhead prints at the top in place of these.")}</p>}
            <div className={styles.readonly}>
              <strong>{doc.name}</strong>
              {doc.address.length ? doc.address.map((line, i) => <span key={i}>{line}</span>) : <span>{t("No address yet")}</span>}
              {(doc.phone || doc.email) && <span>{[doc.phone, doc.email].filter(Boolean).join(" · ")}</span>}
              {doc.website && <span>{websiteLabel(doc.website)}</span>}
              {isAdmin ? <Link to="/settings?tab=company">{t("Change in Settings → Company")}</Link> : <span className="small">{t("An admin can change these in Settings → Company.")}</span>}
            </div>
            <Field label={t("Under the name")} optional hint={t("A few words on what you do.")}>
              <input className="input" value={tpl.tagline} maxLength={TEMPLATE_LIMITS.tagline} placeholder={(company.trade_preset && TAGLINES[company.trade_preset] && t(TAGLINES[company.trade_preset]!)) || t("What you do, in a few words")} onChange={(e) => set("tagline", e.target.value)} />
            </Field>
            <div className="set-grid">
              <Field label={t("License number")} optional>
                <input className="input" value={tpl.license} maxLength={TEMPLATE_LIMITS.license} placeholder={t("#RC-104882")} onChange={(e) => set("license", e.target.value)} />
              </Field>
              <Field label={t("Insured by")} optional>
                <input className="input" value={tpl.insurer} maxLength={TEMPLATE_LIMITS.insurer} placeholder={t("Your insurance company")} onChange={(e) => set("insurer", e.target.value)} />
              </Field>
            </div>
            <div className="set-rows">
              <SwitchRow label={t("Show the license number")} checked={tpl.show_license} onChange={(on) => set("show_license", on)} />
              <SwitchRow label={t("Show who insures you")} checked={tpl.show_insurer} onChange={(on) => set("show_insurer", on)} />
            </div>
          </Fold>

          <Fold id="contract" title={t("Contract")} summary={summary.contract} open={open.contract} onToggle={toggle}>
            <Field label={t("Printed above the signatures")} hint={t("Payment, changes and your warranty, in plain words. Each line prints on its own line.")}>
              <textarea className="textarea" rows={7} value={tpl.terms} maxLength={TEMPLATE_LIMITS.terms} onChange={(e) => set("terms", e.target.value)} />
            </Field>
            <SpanishTermsNote terms={tpl.terms} />
            {tpl.terms.trim() !== defaultTerms(trade) && (
              <Button size="sm" variant="ghost" icon="undo" style={{ justifySelf: "start" }} onClick={() => set("terms", defaultTerms(trade))}>{t("Use the suggested wording")}</Button>
            )}
            {library.isPending ? (
              <div className={styles.group} aria-hidden="true"><Skeleton width="45%" /><Skeleton width="80%" /><Skeleton width="70%" /></div>
            ) : library.error ? (
              <ErrorState compact title={t("Your contract sections couldn't load")} error={library.error} onRetry={() => library.refetch()} />
            ) : sections.length ? (
              <>
                <SectionPicks
                  label={t("Sections on estimates")}
                  hint={t("After the terms above, in the order of your contract terms. A package can bring more, and a quote can add more for one job.")}
                  library={sections}
                  ids={tpl.sections}
                  showPlace
                  onChange={(ids) => set("sections", ids)}
                />
                <SectionPicks label={t("Sections on invoices")} hint={t("Printed after the invoice's totals.")} library={sections} ids={tpl.invoice_sections} onChange={(ids) => set("invoice_sections", ids)} />
                <p className={styles.note}>
                  <T text="Write, change and reorder your sections in <contracts>Settings → Contract terms</contracts>." contracts={(s) => <Link to="/settings?tab=contracts">{s}</Link>} />
                </p>
              </>
            ) : (
              <p className={styles.note}>
                <T text="Add sections like payment, your warranty and the right to cancel in <contracts>Settings → Contract terms</contracts>, then pick the ones every estimate and invoice prints here." contracts={(s) => <Link to="/settings?tab=contracts">{s}</Link>} />
              </p>
            )}
          </Fold>

          <Fold id="signatures" title={t("Signatures")} summary={summary.signatures} open={open.signatures} onToggle={toggle}>
            <div className="set-rows">
              <SwitchRow label={t("The customer signs")} checked={tpl.customer_signs} onChange={(on) => set("customer_signs", on)}>
                <input className={`input ${styles.rowInput}`} aria-label={t("Words under the customer's line")} value={tpl.customer_label} maxLength={TEMPLATE_LIMITS.label} placeholder={t("Customer")} disabled={!tpl.customer_signs} onChange={(e) => set("customer_label", e.target.value)} />
              </SwitchRow>
              <SwitchRow label={t("Your company signs too")} checked={tpl.company_signs} onChange={(on) => set("company_signs", on)}>
                <input className={`input ${styles.rowInput}`} aria-label={t("Words under your company's line")} value={tpl.company_label} maxLength={TEMPLATE_LIMITS.label} placeholder={t("{company} representative", { company: doc.name })} disabled={!tpl.company_signs} onChange={(e) => set("company_label", e.target.value)} />
              </SwitchRow>
              <SwitchRow label={t("A date beside each signature")} checked={tpl.sign_dates} onChange={(on) => set("sign_dates", on)} />
            </div>
            <p className={styles.note}>
              {t("Each salesperson's signature is saved the first time they sign, so on site it's one tap.")} <T text="<profile>Add yours in Profile</profile>." profile={(s) => <Link to="/settings?tab=profile">{s}</Link>} />
            </p>
          </Fold>

          <Fold id="footer" title={t("Footer")} summary={summary.footer} open={open.footer} onToggle={toggle}>
            {own.footer ? (
              <p className={styles.note}>{t("The bottom of your own letterhead prints along the bottom of the page. To print words here instead, upload your letterhead again and leave its bottom out.")}</p>
            ) : (
              <Field label={t("Along the bottom of every page")} optional>
                <input className="input" value={tpl.footer} maxLength={TEMPLATE_LIMITS.footer} placeholder={t("Licensed and insured · Family owned since 1998")} onChange={(e) => set("footer", e.target.value)} />
              </Field>
            )}
            <div className="set-rows">
              <SwitchRow label={t("Page numbers")} checked={tpl.page_numbers} onChange={(on) => set("page_numbers", on)} />
            </div>
          </Fold>
        </div>

        <section className={styles.preview} aria-label={t("Live preview")}>
          <div className={styles.previewHead}>
            <div className="segmented" role="group" aria-label={t("Sample to show")}>
              <button type="button" aria-pressed={previewing === "estimate"} onClick={() => setPreviewing("estimate")}>{t("Estimate")}</button>
              <button type="button" aria-pressed={previewing === "invoice"} onClick={() => setPreviewing("invoice")}>{t("Invoice")}</button>
            </div>
            <span className={styles.previewNote}>{previewing === "invoice"
              ? t("Live preview, with a sample invoice.")
              : company.trade_preset === "roofing_exteriors"
                ? t("Live preview, with a sample roof estimate.")
                : t("Live preview, with a sample estimate.")}{" "}
              {doc.paper === "a4" ? t("A4, prints and saves as a PDF.") : t("Letter size, prints and saves as a PDF.")}</span>
          </div>
          <DocumentSheet template={preview.template} company={doc} data={preview.data} />
        </section>
      </div>

      <PrintableDocument template={preview.template} company={doc} data={preview.data} />
      {naming === "new" && (
        <NameDialog
          title={t("New style")}
          description={t("It starts as a copy of “{name}”.", { name })}
          confirmLabel={t("Make the style")}
          pending={create.isPending}
          error={create.error}
          taken={rows.map((r) => r.name)}
          onClose={() => setNaming(null)}
          onSave={(value) => create.mutate(value)}
        />
      )}
      {naming === "rename" && row && (
        <NameDialog
          title={t("Rename style")}
          initial={row.name}
          confirmLabel={t("Save name")}
          pending={rename.isPending}
          error={rename.error}
          taken={rows.filter((r) => r.id !== row.id).map((r) => r.name)}
          onClose={() => setNaming(null)}
          onSave={(value) => rename.mutate(value)}
        />
      )}
    </div>
  );
}

/**
 * The Letterhead fold's line: whose letterhead prints, its color and lettering. With the business's
 * own letterhead that has no top, Crewtavo's header still prints there, so it says which style.
 */
export function letterheadSummary(tpl: Pick<Template, "letterhead" | "letterhead_header" | "letterhead_footer" | "header" | "font">, colorName: string): string {
  const own = ownLetterhead(tpl);
  const style = HEADER_STYLES.find((h) => h.id === tpl.header)?.label ?? msg("Classic");
  const lettering = tpl.font === "classic" ? t("Classic lettering") : t("Modern lettering");
  if (tpl.letterhead !== "custom") return [t(style), colorName, lettering].join(" · ");
  if (own.header) return [t("Your own letterhead"), colorName, lettering].join(" · ");
  if (own.footer) return [t("{style} header", { style: t(style) }), t("Your letterhead's bottom"), colorName, lettering].join(" · ");
  return t("Your own letterhead, not uploaded yet");
}

/** One fold of the template's settings, on a hairline: a heading that says what's chosen, and the choices. */
function Fold({ id, title, summary, open, onToggle, children }: { id: SectionId; title: string; summary: string; open: boolean; onToggle: (id: SectionId) => void; children: ReactNode }) {
  const bodyId = useId();
  return (
    <section className={styles.section} aria-label={title}>
      <h3 className={styles.sectionHeading}>
        <button type="button" className={styles.sectionHead} aria-expanded={open} aria-controls={bodyId} onClick={() => onToggle(id)}>
          <span className={styles.sectionTitle}>
            <strong>{title}</strong>
            <span>{summary}</span>
          </span>
          <span className={styles.chevron} aria-hidden="true"><Icon name="chevronDown" size={16} /></span>
        </button>
      </h3>
      <div id={bodyId} className={styles.sectionBody} hidden={!open}>{children}</div>
    </section>
  );
}

/** A checklist of the library's sections, in its order, for the ones a template prints. */
function SectionPicks({ label, hint, library, ids, showPlace = false, onChange }: { label: string; hint: string; library: LibrarySection[]; ids: string[]; showPlace?: boolean; onChange: (ids: string[]) => void }) {
  const labelId = useId();
  const hintId = useId();
  const chosen = new Set(ids.map((id) => id.toLowerCase()));
  return (
    <div className={styles.group}>
      <span className={styles.label} id={labelId}>{label}</span>
      <div className={styles.picks} role="group" aria-labelledby={labelId} aria-describedby={hintId}>
        {library.map((s) => (
          <label key={s.id} className="checkbox">
            <input type="checkbox" checked={chosen.has(s.id.toLowerCase())} onChange={(e) => onChange(pickSection(ids, s.id, e.target.checked, library))} />
            <span className={styles.pick}>
              {s.title}
              {showPlace && (
                <span className={styles.pickMeta}>
                  {[t(placeLabel(s.place)), s.initials ? t("The customer initials it") : null].filter(Boolean).join(" · ")}
                </span>
              )}
            </span>
          </label>
        ))}
      </div>
      <span className="set-note" id={hintId}>{hint}</span>
    </div>
  );
}

/** A tiny page in each header style, in the template's color. */
function MiniHeader({ style, color }: { style: HeaderStyle; color: string }) {
  const vars = { "--mini-color": color } as CSSProperties;
  if (style === "centered") {
    return (
      <span className={`${styles.mini} ${styles.miniCentered}`} style={vars} aria-hidden="true">
        <i className={styles.square} /><i className={styles.name} /><i className={styles.line} />
      </span>
    );
  }
  if (style === "banner") {
    return (
      <span className={`${styles.mini} ${styles.miniBanner}`} style={vars} aria-hidden="true">
        <span><span><i className={styles.square} /><i className={styles.name} /></span><i className={styles.line} /></span>
      </span>
    );
  }
  return (
    <span className={`${styles.mini} ${styles.miniClassic}`} style={vars} aria-hidden="true">
      <span><i className={styles.square} /><i className={styles.name} /></span>
      <span><i style={{ width: 22 }} /><i style={{ width: 16 }} /><i style={{ width: 20 }} /></span>
    </span>
  );
}

/** Naming a new template, or renaming one. */
function NameDialog({ title, description, initial = "", confirmLabel, pending, error, taken, onClose, onSave }: {
  title: string;
  description?: string;
  initial?: string;
  confirmLabel: string;
  pending: boolean;
  error: unknown;
  taken: string[];
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const clean = value.trim();
  const duplicate = taken.some((n) => n.trim().toLowerCase() === clean.toLowerCase());
  return (
    <Dialog open onClose={onClose} title={title} description={description} size="sm">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (clean && !duplicate) onSave(clean);
        }}
      >
        <Field label={t("Name")} error={duplicate ? t("You already have a style with that name.") : null} hint={t("Like “Storm and insurance work”.")}>
          <input className="input" value={value} maxLength={TEMPLATE_LIMITS.name} required onChange={(e) => setValue(e.target.value)} />
        </Field>
        <FormError error={error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={pending} disabled={!clean || duplicate}>{confirmLabel}</Button>
        </div>
      </form>
    </Dialog>
  );
}
