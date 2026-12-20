/**
 * The pieces of a roofing project's estimate in the office (Trade-Roofing-Estimate and
 * Trade-Roofing-Visit on the design canvas):
 *
 * - OptionCards: the options side by side, each with its tier, name, its own range, what the estimate
 *   comes to and keeps, and its warranty. In the office a card is a tab: looking at one shows its
 *   lines (it changes nothing); under them, showing one first, editing it, starting over and taking
 *   one off, and "Add an option". Read only, they show what the homeowner said yes to, the one the
 *   visit opens at marked.
 * - RangeLine: the range on one rail, from its low end to its high, with a marker at each option's
 *   estimate and the part the estimates span filled in.
 * - HomeownerPaper: the range page in short, as the homeowner sees it (hub/document.ts rangeWords).
 *
 * The management is the options bar's (quotes/QuoteOptions.tsx), laid out as the board's cards.
 */
import { andList } from "@crewtavo/core/andList";
import { STARTER_NOTE } from "@crewtavo/core/contracts";
import { isExampleWarranty, PACKAGE_LIMITS } from "@crewtavo/core/presets";
import { toCents } from "@crewtavo/core/money";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { initials } from "@/components/ui/Avatar";
import { formatMoney } from "@/lib/format";
import { T, t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { canonicalTierWord, documentTierWord } from "../../documents/build";
import { rangeWords as hubWords } from "../../hub/document";
import { optionsOpen, quoteOptionsKey, removeOption, saveOption, showAsk, showOption, shownWords, type QuoteOptionRow } from "../../quotes/options";
import { AddOptionsDialog } from "../../quotes/QuoteOptions";
import { rangeSettings } from "@crewtavo/core/estimates";
import { cleanHighlights, MAX_OPTIONS } from "../data";
import { estimateFigures, type EstimateQuote } from "../estimate";
import { HighlightsField, TierWords } from "../PackageCards";
import { leaningChoices, optionPrices } from "./model";
import styles from "./project.module.css";

export interface OptionCard {
  option: QuoteOptionRow;
  tier: string | null;
  /** Its own range, from its estimate; null while it has no lines. */
  range: { low: number; high: number } | null;
  /** What its estimate comes to (with tax, as the range is made from it), and the margin it keeps. */
  total: number | null;
  keeps: number | null;
  shown: boolean;
}

/** The estimate's options as cards: each one's tier, own range, estimate (with tax, as the range is made from it) and margin. */
export function optionCards(quote: EstimateQuote, settings: ReturnType<typeof rangeSettings>): OptionCard[] {
  const prices = optionPrices(quote);
  return leaningChoices(quote, settings).map(({ option, tier, range }) => ({
    option,
    tier: tier ? documentTierWord(tier, t) : null,
    range,
    total: prices.find((p) => p.id === option.id)?.total ?? null,
    keeps: estimateFigures(quote, option.id)?.margin ?? null,
    shown: option.id === quote.option_id,
  }));
}

/** "$23,650 to $27,250" as the board draws it: the low end large, the rest quiet. */
function RangePrice({ range, total }: { range: { low: number; high: number } | null; total: number | null }) {
  if (range) {
    return (
      <p className={styles.optPrice}>
        <T text="{low} <small>to {high}</small>" low={formatMoney(range.low)} high={formatMoney(range.high)} small={(inner) => <small>{inner}</small>} />
      </p>
    );
  }
  return <p className={styles.optPrice}><small>{total === null ? t("No lines yet") : formatMoney(total)}</small></p>;
}

function CardBody({ card, pill }: { card: OptionCard; pill?: ReactNode }) {
  const line = card.option.warranty?.trim() || card.option.highlights[0] || null;
  return (
    <>
      <span className={styles.optTop}>
        {card.tier ? <span className={styles.optTier}>{card.tier}</span> : <span />}
        {pill}
      </span>
      <span className={styles.optName}>{card.option.name}</span>
      <RangePrice range={card.range} total={card.total} />
      {card.total !== null && (
        <span className={styles.optSm}>
          {card.keeps !== null
            ? t("Estimate {total} · keeps {margin}%", { total: formatMoney(card.total), margin: card.keeps })
            : t("Estimate {total}", { total: formatMoney(card.total) })}
        </span>
      )}
      {line && <span className={`${styles.optSm} ${styles.optLine}`}>{line}</span>}
    </>
  );
}

/**
 * The options as cards. `viewed` is the one looked at (its lines show below); `onView` looks at
 * another. Everything that changes the options is here too: show one first, edit one, start over
 * from packages, take one off, and add one (up to MAX_OPTIONS).
 */
export function OptionCards({ quote, cards, viewed, onView, canSell, onChanged, panelId }: {
  quote: EstimateQuote;
  cards: OptionCard[];
  viewed: string | null;
  onView: (id: string | null) => void;
  canSell: boolean;
  onChanged: () => void;
  panelId?: string;
}) {
  const queryClient = useQueryClient();
  const open = canSell && optionsOpen(quote.status);
  const signed = quote.status === "approved" || quote.status === "converted";
  const current = cards.find((c) => c.option.id === viewed) ?? null;
  const [adding, setAdding] = useState<"add" | "startOver" | null>(null);
  const [editing, setEditing] = useState<QuoteOptionRow | null>(null);
  const words = shownWords("office", signed);

  const changed = () => {
    void queryClient.invalidateQueries({ queryKey: quoteOptionsKey(quote.id) });
    onChanged();
  };
  const show = useMutation({
    meta: { success: t("Option shown first"), tone: "quote" },
    mutationFn: (optionId: string) => showOption(quote.id, optionId),
    onSuccess: changed,
  });
  const remove = useMutation({
    meta: { success: (r: { options: unknown[] }) => (r.options.length ? t("Option taken off") : t("Back to a single estimate")), tone: "quote" },
    mutationFn: (optionId: string) => removeOption(quote.id, optionId),
    onSuccess: (_, optionId) => {
      if (viewed === optionId) onView(null);
      changed();
    },
  });
  const choose = async (option: QuoteOptionRow) => {
    const ask = showAsk("office", quote, option.name);
    if (ask && !(await confirm(ask))) return;
    show.mutate(option.id);
  };
  const takeOff = async (option: QuoteOptionRow) => {
    const last = cards.length <= 2;
    const ok = await confirm({
      title: t("Take {name} off this estimate?", { name: option.name }),
      body: last ? t("Its lines go with it, and the estimate goes back to a single one with the other option's lines.") : t("Its lines go with it."),
      confirmLabel: t("Take it off"),
      danger: true,
    });
    if (ok) remove.mutate(option.id);
  };
  // Arrow keys move between the cards, as in any set of tabs.
  const onKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = cards.findIndex((c) => c.option.id === viewed);
    const to = e.key === "ArrowRight" || e.key === "ArrowDown" ? at + 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? cards.length - 1 : null;
    if (to === null || !cards.length) return;
    e.preventDefault();
    const next = (to + cards.length) % cards.length;
    onView(cards[next]!.option.id);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div className={styles.opts}>
      <div className={styles.optRow} role="tablist" aria-label={t("Options on this estimate")} onKeyDown={onKeys}>
        {cards.map((card) => {
          const on = card.option.id === viewed;
          return (
            <button
              key={card.option.id}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={panelId}
              tabIndex={on ? 0 : -1}
              className={styles.opt}
              data-on={on || undefined}
              onClick={() => onView(card.option.id)}
            >
              <CardBody card={card} pill={card.shown ? <span className={styles.optShown}>{words.chip}</span> : null} />
              {isExampleWarranty(card.option.warranty) && (
                <span className={styles.optFlag}><Icon name="alert" size={12} />{t("Example warranty")}</span>
              )}
            </button>
          );
        })}
        {open && cards.length < MAX_OPTIONS && (
          <button type="button" className={styles.optAdd} onClick={() => setAdding("add")}>
            <Icon name="plus" size={16} />
            {t("Add an option")}
          </button>
        )}
      </div>
      {open && current ? (
        <div className={styles.optActions}>
          {current.shown ? (
            <span className={styles.quiet}>{words.note}</span>
          ) : (
            <Button size="sm" variant="ghost" icon="check" loading={show.isPending} onClick={() => void choose(current.option)}>{t("Show {name} first", { name: current.option.name })}</Button>
          )}
          <span className="grow" />
          <Menu
            label={t("More for {name}", { name: current.option.name })}
            title={current.option.name}
            triggerClassName="btn btn-sm btn-ghost btn-icon"
            items={[
              { label: t("Edit this option"), icon: "edit", kbd: "E", onSelect: () => setEditing(current.option) },
              { label: t("Start over from packages"), icon: "refresh", onSelect: () => setAdding("startOver") },
              { separator: true },
              { label: t("Take this option off"), icon: "trash", danger: true, disabled: remove.isPending, onSelect: () => void takeOff(current.option) },
            ]}
          />
        </div>
      ) : signed && cards.some((c) => c.shown) ? (
        <p className={styles.quiet}>{t("They chose {name}.", { name: cards.find((c) => c.shown)!.option.name })} {words.note}</p>
      ) : null}
      {adding && (
        <AddOptionsDialog
          quote={quote}
          options={quote.options}
          lines={quote.lines}
          startOver={adding === "startOver"}
          mode="office"
          onClose={() => setAdding(null)}
          onDone={() => {
            setAdding(null);
            onView(null);
            changed();
          }}
        />
      )}
      {editing && (
        <EditOptionDialog
          option={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            changed();
          }}
        />
      )}
    </div>
  );
}

/** The options the homeowner said yes to, read only: the one the visit opens at is marked. */
export function ChosenCards({ cards, pill }: { cards: OptionCard[]; pill: string }) {
  return (
    <ul className={styles.optRow} aria-label={t("The options")}>
      {cards.map((card) => (
        <li key={card.option.id} className={styles.opt} data-on={card.shown || undefined}>
          <CardBody card={card} pill={card.shown && pill ? <span className={styles.optPick}>{pill}</span> : null} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The range on a rail: its low end at the left, its high end at the right, the part the estimates
 * span filled in, and a marker at each estimate with its name on a chip above.
 */
export function RangeLine({ low, high, marks }: { low: number; high: number; marks: Array<{ id: string; label: string; value: number }> }) {
  const span = Math.max(toCents(high) - toCents(low), 1);
  const at = (v: number) => Math.min(1, Math.max(0, (toCents(v) - toCents(low)) / span));
  const top = marks.length ? Math.max(...marks.map((m) => at(m.value))) : 1;
  const range = t("{low} to {high}", { low: formatMoney(low), high: formatMoney(high) });
  const names = marks.map((m) => t("{label} at {value}", { label: m.label, value: formatMoney(m.value) }));
  const marksText = t.locale === "en" ? names.join(", ") : andList(names, t);
  const label = marks.length ? t("The range, {range}, with {marks}", { range, marks: marksText }) : t("The range, {range}", { range });
  return (
    <div className={styles.rangeLine} role="img" aria-label={label}>
      <div className={styles.rail}>
        <i className={styles.band} style={{ width: `${Math.max(top, 0.02) * 100}%` }} />
        {marks.map((m) => (
          <span key={m.id} className={styles.mk} data-edge={at(m.value) < 0.08 ? "start" : at(m.value) > 0.92 ? "end" : undefined} style={{ left: `${at(m.value) * 100}%` } as CSSProperties}>
            <b>{m.label}</b>
          </span>
        ))}
      </div>
      <div className={styles.ends}>
        <span><T text="<b>{low}</b> low" low={formatMoney(low)} b={(inner) => <b>{inner}</b>} /></span>
        <span><T text="high <b>{high}</b>" high={formatMoney(high)} b={(inner) => <b>{inner}</b>} /></span>
      </div>
    </div>
  );
}

/**
 * The homeowner's range page in short, on paper: the business at the top, the page's own heading,
 * each option with its range (or what's included without options), the range, why it's a range,
 * and the two buttons they'll have. A picture of the page, not the page: Preview opens the real one.
 */
export function HomeownerPaper({ quote, range, cards, first }: { quote: EstimateQuote; range: { low: number; high: number }; cards: OptionCard[]; first: string | null }) {
  const { company } = useSession();
  const words = hubWords({ roof: true, options: cards.filter((c) => c.range).length, first });
  const where = [company.address?.city, company.address?.region].filter(Boolean).join(", ");
  const contact = [where, company.phone].filter(Boolean).join(" · ");
  const street = quote.property?.line1;
  return (
    <figure className={styles.paperGround} aria-label={t("What {who} will see, in short", { who: first ?? t("the homeowner") })}>
      <div className={styles.sheet}>
        <div className={styles.lh}>
          <span className={styles.lhTile} aria-hidden="true">{initials(company.name)}</span>
          <span className={styles.lhWho}>
            <b>{company.name}</b>
            {contact && <small>{contact}</small>}
          </span>
          <span className={styles.lhNo}>{quote.number ? t("Roof estimate #{number}", { number: quote.number }) : t("Roof estimate")}</span>
        </div>
        <h4 className={styles.paperHead}>{street ? t("{heading}, {street}", { heading: words.heading, street }) : words.heading}</h4>
        {cards.length > 0 ? (
          <ul className={styles.pl}>
            {cards.map((c) => (
              <li key={c.option.id}>
                <span><b>{c.option.name}</b>{c.option.warranty?.trim() ? ` · ${c.option.warranty.trim()}` : ""}</span>
                <span>{c.range ? t("{low} to {high}", { low: formatMoney(c.range.low), high: formatMoney(c.range.high) }) : t("Ask us about this one")}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <p className={styles.paperTot}>
          <span>{cards.length > 1 ? t("From") : t("Estimated price")}</span>
          <span>{t("{low} to {high}", { low: formatMoney(range.low), high: formatMoney(range.high) })}</span>
        </p>
        <p className={styles.paperWhy}>{words.why}</p>
        <div className={styles.paperBtns} aria-hidden="true">
          <span className={styles.paperYes}>{t("Yes, send someone out")}</span>
          <span className={styles.paperAsk}>{t("I have a question")}</span>
        </div>
      </div>
    </figure>
  );
}

/** The words on an option's card: its name, tier, highlights and warranty (as on the options bar). */
function EditOptionDialog({ option, onClose, onSaved }: { option: QuoteOptionRow; onClose: () => void; onSaved: () => void }) {
  const tiersId = useId();
  const [name, setName] = useState(option.name);
  const [tier, setTier] = useState(option.tier ? documentTierWord(option.tier, t) : "");
  const [highlights, setHighlights] = useState(option.highlights);
  const [warranty, setWarranty] = useState(option.warranty);
  const save = useMutation({
    meta: { inline: true, success: t("Option saved"), tone: "quote" },
    mutationFn: () => saveOption(option.id, { name: name.trim(), tier: tier.trim() ? canonicalTierWord(tier, t) : null, highlights: cleanHighlights(highlights), warranty: warranty.trim() }),
    onSuccess: onSaved,
  });
  return (
    <Dialog open onClose={onClose} title={t("Edit this option")} description={t("What the customer reads on its card. Its lines are changed on the estimate.")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <div className={styles.nameRow}>
          <Field label={t("Name")} className={styles.nameField}>
            <input className="input" required value={name} maxLength={PACKAGE_LIMITS.name} onChange={(e) => setName(e.target.value.trimStart())} />
          </Field>
          <Field label={t("Tier")} optional className={styles.tierField}>
            <input className="input" list={tiersId} value={tier} maxLength={PACKAGE_LIMITS.tier} placeholder={t("Good, Better…")} onChange={(e) => setTier(e.target.value)} />
            <TierWords id={tiersId} />
          </Field>
        </div>
        <HighlightsField value={highlights} onChange={setHighlights} />
        <Field label={t("Warranty")} optional hint={t("One line: what it covers, and for how long.")}>
          <textarea className="textarea" rows={2} style={{ minHeight: 0 }} value={warranty} maxLength={PACKAGE_LIMITS.warranty} onChange={(e) => setWarranty(e.target.value)} />
        </Field>
        {isExampleWarranty(warranty) && <p className="callout callout-info" style={{ margin: 0 }}>{t(STARTER_NOTE)}</p>}
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{t("Save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
