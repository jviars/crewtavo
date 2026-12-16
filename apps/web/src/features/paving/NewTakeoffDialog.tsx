/**
 * Starting a paving takeoff or a roof estimate: who it's for and where (and, for a roof, which
 * package prices it, or two or three to offer as options), then straight onto the map. The project
 * is a draft quote, so the takeoff, estimate and proposal all live on one record. A roof's package
 * is remembered on the quote and its options are made now, without lines: they're priced once the
 * roof is measured (the estimate step's POST /quotes/:id/options/fill). When the options can't be
 * made, trying again uses the quote already made (with who, where and the name as they are then),
 * and cancelling deletes it, so no empty draft is left behind.
 *
 * A roof estimate (Trade-Roofing-New on the design canvas): the homeowner and the roof's address
 * side by side, how it'll be measured (from a roof report, on the aerial, or on site), and the
 * packages to offer, with a line on what the homeowner will see. On the aerial opens the map; from a
 * report opens the project with the report's form; on site opens it with who measures it and why.
 */
import { PAVING_CALCULATOR_ES } from "@crewtavo/core/paving";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { addDaysIso, todayIn } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { ClientPicker, PropertySelect, type PickedClient } from "../clients/ClientForm";
import { PropertyDialog } from "../clients/PropertyDialog";
import { addOptions } from "../quotes/options";
import { PackagePicker } from "../roofing/PackageCards";
import { offerLine, type MeasureWay } from "../roofing/flow/page";
import own from "../roofing/newEstimate.module.css";
import styles from "./paving.module.css";
import { canEditPackages, canSetUpRoofing, packagesKey, setUpRoofing, setupMessage, useRoofPackages } from "../roofing/packages";
import { english, languageChoice, msg, T, t } from "@/lib/i18n";

const WORDS = {
  paving: { title: msg("New takeoff"), description: msg("Who it's for and where. The map opens next, at the property."), name: msg("Lot sealcoat and restripe"), at: msg("Paving at"), untitled: msg("Paving takeoff"), start: msg("Start the takeoff") },
  roofing: { title: msg("New roof estimate"), description: "", name: msg("Full roof replacement"), at: msg("Roof at"), untitled: msg("Roof estimate"), start: msg("Start the estimate") },
} as const;

/** How a new roof gets measured: from a report's numbers, drawn on the aerial, or by someone on site. */
const WAYS: ReadonlyArray<{ id: MeasureWay; icon: "clipboard" | "map" | "ruler"; title: string; text: string }> = [
  { id: "report", icon: "clipboard", title: msg("From a roof report"), text: msg("Type in the lengths and pitch from an EagleView or Hover report") },
  { id: "aerial", icon: "map", title: msg("On the aerial"), text: msg("Draw the roof over the photo and set each pitch") },
  { id: "onsite", icon: "ruler", title: msg("On site"), text: msg("Trees or a tight lot? Someone measures it there") },
];

export function NewTakeoffDialog({ open, onClose, trade = "paving" }: { open: boolean; onClose: () => void; trade?: keyof typeof WORDS }) {
  const words = WORDS[trade];
  const roofing = trade === "roofing";
  const session = useSession();
  const { company } = session;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [client, setClient] = useState<PickedClient>(null);
  const [propertyId, setPropertyId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [packageIds, setPackageIds] = useState<string[] | null>(null);
  const [addingAddress, setAddingAddress] = useState(false);
  const [way, setWay] = useState<MeasureWay>("aerial");
  // Tried to start without saying who it's for: the picker says so until someone's picked.
  const [noClient, setNoClient] = useState(false);
  // The quote made by a try that then couldn't offer the options: trying again offers them on it.
  const made = useRef<string | null>(null);
  const kindId = useId();
  useEffect(() => {
    if (open) {
      setClient(null);
      setPropertyId(null);
      setTitle("");
      setPackageIds(null);
      setNoClient(false);
      setWay("aerial");
      made.current = null;
    }
  }, [open]);
  useEffect(() => setPropertyId(null), [client?.id]);

  // A roof estimate starts from a package (the default one unless another is picked), or two or three offered as options.
  const packages = useRoofPackages({ enabled: roofing && open });
  const list = packages.data ?? [];
  const fallback = list.find((p) => p.is_default) ?? list[0] ?? null;
  const chosen = (packageIds ?? (fallback ? [fallback.id] : [])).flatMap((id) => list.filter((p) => p.id === id));
  const setup = useMutation({
    meta: { success: setupMessage },
    mutationFn: setUpRoofing,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: packagesKey(company.id) });
      queryClient.invalidateQueries({ queryKey: ["services", company.id] });
    },
  });

  const create = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const picked = roofing ? chosen.map((p) => p.id) : [];
      const db = supabase();
      const street = propertyId ? unwrap(await db.from("properties").select("line1").eq("id", propertyId).maybeSingle())?.line1 : null;
      const spanishPaving = trade === "paving" && languageChoice() && company.settings?.locale === "es";
      // i18n-ignore: canonical saved English, translated by shape where shown; a Spanish business's paving title starts in Spanish
      const generated = street ? (spanishPaving ? PAVING_CALCULATOR_ES.titleAt(PAVING_CALCULATOR_ES.words.paving, street) : `${english(words.at)} ${street}`) : spanishPaving ? PAVING_CALCULATOR_ES.words.takeoff : english(words.untitled);
      // The section it's made in says whether it's roof or paving work (quotes.work_kind), for a business with both apps.
      const about = { client_id: client!.id, property_id: propertyId, title: title.trim() || generated, work_kind: trade };
      // One package is remembered on the quote; two or three become its options next.
      const one = picked.length === 1 ? { roof_package_id: picked[0] } : {};
      let id = made.current;
      if (id) {
        // Trying again on the quote made, as the form says now.
        unwrap(await db.from("quotes").update({ ...about, ...one }).eq("id", id));
      } else {
        const settings = company.settings as { default_tax_rate?: number; quote_valid_days?: number };
        const quote = unwrap(
          await db
            .from("quotes")
            .insert({
              company_id: company.id,
              ...about,
              tax_rate: Number(settings.default_tax_rate ?? 0),
              valid_until: addDaysIso(todayIn(company.timezone), Number(settings.quote_valid_days ?? 30)),
              ...one,
            })
            .select("id")
            .single(),
        );
        id = quote.id;
      }
      if (picked.length < 2) return id;
      made.current = id;
      await addOptions(id, picked, "add");
      return id;
    },
    onSuccess: (id) => {
      made.current = null;
      queryClient.invalidateQueries({ queryKey: ["quotes", company.id] });
      queryClient.invalidateQueries({ queryKey: [`${trade}-projects`, company.id] });
      // A roof from a report, or one measured on site, opens on its page with that form; the rest on the map.
      if (roofing && way !== "aerial") return navigate(`/roofing/${id}?measure=${way}`);
      const at = new URLSearchParams({ quote: id, [trade]: "1", ...(propertyId ? { property: propertyId } : {}) });
      navigate(`/measure?${at}`);
    },
  });

  // Cancelled after the options couldn't be made: the empty draft made for them goes.
  const close = () => {
    const draft = made.current;
    made.current = null;
    if (draft) {
      void supabase()
        .from("quotes")
        .delete()
        .eq("id", draft)
        .eq("status", "draft")
        .then(({ error }) => {
          if (error) toast.info(t("The draft made for this estimate was kept. Delete it from Quotes if you don't need it."));
          queryClient.invalidateQueries({ queryKey: ["quotes", company.id] });
        });
    }
    onClose();
  };

  return (
    <>
      {/* Adding an address opens over this one: closing a native dialog would close the takeoff too. */}
      <Dialog open={open} onClose={close} title={t(words.title)} description={words.description ? t(words.description) : undefined} size={roofing ? "lg" : "md"}>
        <form
          onSubmit={(e: FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            if (client) return create.mutate();
            setNoClient(true);
            e.currentTarget.querySelector<HTMLInputElement>(".menu-search-input")?.focus();
          }}
        >
          {roofing ? (
            <div className={own.pair}>
              <Field label={t("Homeowner")} error={noClient && !client ? t("Pick who it's for, or type a name to add them.") : null}>
                <ClientPicker value={client} onChange={setClient} />
              </Field>
              <Field label={t("Roof at")}>
                {client ? (
                  <div className={styles.property}>
                    <PropertySelect clientId={client.id} value={propertyId} onChange={setPropertyId} />
                    <button type="button" className={styles.addLink} onClick={() => setAddingAddress(true)}><Icon name="plus" size={14} />{t("Add an address")}</button>
                  </div>
                ) : (
                  <span className={own.waiting}><Icon name="pin" size={16} />{t("Pick the homeowner first")}</span>
                )}
              </Field>
            </div>
          ) : (
            <>
              <Field label={t("Client")} error={noClient && !client ? t("Pick who it's for, or type a name to add them.") : null}>
                <ClientPicker value={client} onChange={setClient} />
              </Field>
              {client && (
                <Field label={t("Property")}>
                  <div className={styles.property}>
                    <PropertySelect clientId={client.id} value={propertyId} onChange={setPropertyId} />
                    <button type="button" className={styles.addLink} onClick={() => setAddingAddress(true)}><Icon name="plus" size={14} />{t("Add an address")}</button>
                  </div>
                </Field>
              )}
            </>
          )}
          {roofing && (
            <fieldset className={own.ways}>
              <legend className="field-label">{t("Measure it", { context: "roof" })}</legend>
              <div className={own.wayRow}>
                {WAYS.map((w) => (
                  <label key={w.id} className={own.way}>
                    <input type="radio" className="sr-only" name={`${kindId}-way`} value={w.id} checked={way === w.id} onChange={() => setWay(w.id)} />
                    <span className={own.wayTitle}><Icon name={w.icon} size={16} />{t(w.title)}</span>
                    <span className={own.wayText}>{t(w.text)}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {roofing && (
            <div className="field" role="group" aria-labelledby={kindId} style={{ minWidth: 0 }}>
              <span id={kindId} className="field-label">{t("Packages to offer")} <span className={own.labelSub}>· {t("one, or two or three as options")}</span></span>
              {packages.isPending ? (
                <div className="row" style={{ gap: 12 }} aria-hidden="true">
                  <Skeleton height={150} radius={12} style={{ flex: 1 }} />
                  <Skeleton height={150} radius={12} style={{ flex: 1 }} />
                  <Skeleton height={150} radius={12} style={{ flex: 1 }} />
                </div>
              ) : packages.error ? (
                <ErrorState compact error={packages.error} onRetry={() => packages.refetch()} />
              ) : list.length ? (
                <div className="stack-sm">
                  <PackagePicker packages={list} value={chosen.map((p) => p.id)} onChange={setPackageIds} flagExamples highlights />
                  {canEditPackages(session) && <span className="hint"><T text="You can change them later. <link>Edit packages</link>" link={(inner) => <Link to="/roofing/packages">{inner}</Link>} /></span>}
                </div>
              ) : canSetUpRoofing(session) ? (
                <div className="callout callout-info" style={{ fontWeight: 400 }}>
                  <Icon name="package" size={20} />
                  <span className="grow stack-sm" style={{ gap: 8 }}>
                    <span>{t("Packages price a roof in one tap: Architectural shingle, Designer shingle and Standing-seam metal, from your price list.")}</span>
                    <Button size="sm" icon="package" style={{ justifySelf: "start" }} loading={setup.isPending} onClick={() => setup.mutate()}>{t("Set up the standard packages")}</Button>
                  </span>
                </div>
              ) : (
                <span className="hint">{t("No roof packages yet, so you'll price this roof by hand. The office can set them up in Roofing → Packages.")}</span>
              )}
            </div>
          )}
          <Field label={t("Project name")} optional hint={t("For example: {name}.", { name: t(words.name) })}>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t(words.name)} />
          </Field>
          <FormError error={create.error} />
          <div className="form-actions">
            <FormChecks />
            {roofing && <span className={`muted small hide-mobile ${own.footLine}`}>{offerLine(chosen, client?.display_name ?? null, way)}</span>}
            <Button onClick={close}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary" icon={roofing ? undefined : "area"} loading={create.isPending} disabled={roofing && setup.isPending}>{t(words.start)}</Button>
          </div>
        </form>
      </Dialog>
      {addingAddress && client && <PropertyDialog clientId={client.id} onClose={() => setAddingAddress(false)} />}
    </>
  );
}
