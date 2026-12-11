/**
 * The office's "Marketing texts" switch on a client: whether they agreed in writing to get marketing
 * texts (clients.marketing_texts_*). A campaign's text goes only to clients with this on, a mobile
 * number and texts not off (public.campaign_text_audience). Owners, admins and the office record how
 * they agreed; the database stamps when and who, and clears it when their number changes.
 */
import { MARKETING_TEXTS_HOW_LABELS, MARKETING_TEXTS_HOWS, type MarketingTextsHow } from "@crewtavo/core/campaigns";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Select } from "@/components/ui/Select";
import { supabase, unwrap } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useSession } from "@/lib/session";

export interface MarketingTexts {
  marketing_texts_at: string | null;
  marketing_texts_how: string | null;
  marketing_texts_note: string | null;
}

/** "Agreed Dec 10, 2026, by email · Signed at the spring open house". */
export function marketingTextsLine(c: MarketingTexts): string {
  if (!c.marketing_texts_at) return "Campaigns don't text them until they agree in writing.";
  const how = MARKETING_TEXTS_HOW_LABELS[c.marketing_texts_how as MarketingTextsHow] ?? "";
  return [`Agreed ${formatDate(c.marketing_texts_at)}${how ? `, ${how.charAt(0).toLowerCase()}${how.slice(1)}` : ""}`, c.marketing_texts_note].filter(Boolean).join(" · ");
}

export function MarketingTextsSwitch({ clientId, name, phone, texts, held }: {
  clientId: string;
  name: string;
  phone: string;
  texts: MarketingTexts;
  /** Why campaigns don't text them even so (texts off, unsubscribed), or null. */
  held: string | null;
}) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [how, setHow] = useState<MarketingTextsHow>("signed");
  const [note, setNote] = useState("");
  const on = Boolean(texts.marketing_texts_at);
  const save = useMutation({
    meta: { success: (r: { on: boolean }) => (r.on ? "Agreement recorded" : "Agreement taken off") },
    mutationFn: async (body: { how: MarketingTextsHow | null; note: string | null }) => {
      unwrap(await supabase().from("clients").update({ marketing_texts_how: body.how, marketing_texts_note: body.note }).eq("id", clientId));
      return { on: body.how !== null };
    },
    onSuccess: () => {
      setAsking(false);
      setNote("");
      queryClient.invalidateQueries({ queryKey: ["client", clientId] });
    },
  });
  const flip = async () => {
    if (!on) return setAsking(true);
    if (await confirm({ title: `Take off ${name}'s agreement to marketing texts?`, body: "Campaigns won't text them. Their reminders, visit notices and other texts still go.", confirmLabel: "Take it off" })) save.mutate({ how: null, note: null });
  };
  return (
    <>
      <label className="switch-row" style={{ fontWeight: 400 }}>
        <input type="checkbox" className="switch" checked={on} disabled={save.isPending} onChange={() => void flip()} />
        Agreed in writing to marketing texts
      </label>
      <span className="muted small" style={{ display: "block" }}>
        {marketingTextsLine(texts)}
        {on && held ? ` ${held}` : ""}
      </span>
      <Dialog open={asking} onClose={() => setAsking(false)} title="Record their written agreement" size="sm">
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate({ how, note: note.trim() || null }); }}>
          <p className="muted" style={{ marginTop: 0 }}>
            Text campaigns from {company.name} go to {phone} only once {name} has agreed in writing to marketing texts. Keep what they signed or sent: texting rules can ask for it.
          </p>
          <Field label="How did they agree?">
            <Select className="input" value={how} onChange={(e) => setHow(e.target.value as MarketingTextsHow)}>
              {MARKETING_TEXTS_HOWS.map((value) => <option key={value} value={value}>{MARKETING_TEXTS_HOW_LABELS[value]}</option>)}
            </Select>
          </Field>
          <Field label="Note" optional>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Where it's kept, if it helps later" />
          </Field>
          <FormError error={save.error} />
          <div className="form-actions">
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={save.isPending}>Record agreement</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
