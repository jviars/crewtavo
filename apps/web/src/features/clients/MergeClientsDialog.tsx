/**
 * Merge two clients who are the same person (public.merge_clients): the office picks the one to
 * keep, sees what moves from the other, and merges. The other is then deleted.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { initials } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Skeleton } from "@/components/ui/Skeleton";
import { supabase, unwrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useCustomFields } from "../customFields/CustomFields";
import { ClientPicker, type PickedClient } from "./ClientForm";
import styles from "./clients.module.css";
import { msg, t } from "@/lib/i18n";

type Client = { id: string; display_name: string };
interface Preview {
  moves: Record<string, number>;
  fills: string[];
  fields: string[];
  tags: string[];
  autopay_off: boolean;
}

/** What moves over, each with its count: the order they're listed in. */
const MOVES: Array<[key: string, say: (n: number) => string]> = [
  ["properties", (n) => t.plural(n, { one: "{count} property", other: "{count} properties" })],
  ["contacts", (n) => t.plural(n, { one: "{count} contact", other: "{count} contacts" })],
  ["requests", (n) => t.plural(n, { one: "{count} request", other: "{count} requests" })],
  ["quotes", (n) => t.plural(n, { one: "{count} quote", other: "{count} quotes" })],
  ["jobs", (n) => t.plural(n, { one: "{count} job", other: "{count} jobs" })],
  ["invoices", (n) => t.plural(n, { one: "{count} invoice", other: "{count} invoices" })],
  ["payments", (n) => t.plural(n, { one: "{count} payment", other: "{count} payments" })],
  ["messages", (n) => t.plural(n, { one: "{count} note or message", other: "{count} notes and messages" })],
  ["files", (n) => t.plural(n, { one: "{count} file", other: "{count} files" })],
  ["cards", (n) => t.plural(n, { one: "{count} card on file", other: "{count} cards on file" })],
  ["reviews", (n) => t.plural(n, { one: "{count} review", other: "{count} reviews" })],
  ["referrals", (n) => t.plural(n, { one: "{count} referral", other: "{count} referrals" })],
];
/** What the client kept gets from the other one, when it had none of its own. */
const FILLS: Record<string, string> = {
  email: msg("email"), phone: msg("phone"), company_name: msg("company name"), billing_address: msg("billing address"), lead_source: msg("lead source"), notes: msg("notes"), payment_terms_days: msg("payment terms"),
};

/** `client` merges into one picked here, or the two given are chosen between. */
export function MergeClientsDialog({ client, other, onClose }: { client: Client; other?: Client; onClose: () => void }) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<PickedClient>(other ?? null);
  // From a client's menu, it goes into the one picked; from a pair, the first is kept unless changed.
  const [keepId, setKeepId] = useState<string | null>(other ? client.id : null);
  const pair = picked && picked.id !== client.id ? [client, picked] : null;
  const keep = pair ? (pair.find((c) => c.id === keepId) ?? pair[1]) : null;
  const gone = pair && keep ? pair.find((c) => c.id !== keep.id)! : null;
  const fields = useCustomFields("client");

  const preview = useQuery({
    queryKey: ["client-merge", keep?.id, gone?.id],
    enabled: Boolean(keep && gone),
    queryFn: async () => unwrap(await supabase().rpc("client_merge_preview", { p_company: company.id, p_keep: keep!.id, p_merge: gone!.id })) as unknown as Preview,
  });
  const merge = useMutation({
    meta: { success: () => t("Merged {gone} into {keep}", { gone: gone!.display_name, keep: keep!.display_name }) },
    mutationFn: async () => unwrap(await supabase().rpc("merge_clients", { p_company: company.id, p_keep: keep!.id, p_merge: gone!.id })),
    onSuccess: () => {
      onClose();
      // From a client's page, which may be the one deleted; a pair's list stays open for the next one.
      if (!other) navigate(`/clients/${keep!.id}`, { replace: true });
      // The deleted client's own queries go rather than refresh (and fail).
      queryClient.removeQueries({ queryKey: ["client", gone!.id] });
      queryClient.invalidateQueries({ queryKey: ["client", keep!.id] });
      queryClient.invalidateQueries({ queryKey: ["clients", company.id] });
    },
  });

  const p = preview.data;
  const moves = p ? MOVES.filter(([key]) => p.moves[key]).map(([key, say]) => say(p.moves[key]!)) : [];
  const filled = p ? [...p.fills.map((f) => (FILLS[f] ? t(FILLS[f]) : f)), ...p.fields.flatMap((key) => fields.find((f) => f.key === key)?.label ?? [])] : [];

  return (
    <Dialog open onClose={onClose} title={t("Merge clients")} description={t("Everything on one client moves to the other, and the empty one is deleted.")}>
      <div className="form-grid">
        {!other && (
          <Field label={t("Merge {name} with", { name: client.display_name })}>
            <ClientPicker value={picked} onChange={setPicked} allowCreate={false} />
          </Field>
        )}
        {picked?.id === client.id && <span className="muted small" role="status">{t("Pick a different client.")}</span>}
        {pair && keep && (
          <fieldset className={styles.keep}>
            <legend>{t("Keep")}</legend>
            {pair.map((c) => (
              <label key={c.id} className={styles.keepRow}>
                <input type="radio" name="merge-keep" checked={keep.id === c.id} onChange={() => setKeepId(c.id)} />
                <span className={styles.keepFace} aria-hidden="true">{initials(c.display_name)}</span>
                <span className="grow">{c.display_name}</span>
              </label>
            ))}
          </fieldset>
        )}
        {gone && keep && (
          <div className={styles.preview} role="status">
            {preview.isPending ? (
              <Skeleton width="80%" height={12} />
            ) : p ? (
              <>
                <span>{moves.length ? t("Moves to {keep}: {moves}.", { keep: keep.display_name, moves: moves.join(", ") }) : t("{gone} has nothing else to move.", { gone: gone.display_name })}</span>
                {!!filled.length && <span>{t("{keep} gets their {fields}.", { keep: keep.display_name, fields: filled.join(", ") })}</span>}
                {!!p.tags.length && <span>{t("Adds the tags {tags}.", { tags: p.tags.join(", ") })}</span>}
                {p.autopay_off && <span>{t("Both are on autopay: {keep}’s stays and {gone}’s ends.", { keep: keep.display_name, gone: gone.display_name })}</span>}
                <span className={styles.quiet}>{t("Invoice totals and payments don’t change.")} {t("{gone} is then deleted, and this can’t be undone.", { gone: gone.display_name })}</span>
              </>
            ) : null}
          </div>
        )}
      </div>
      <FormError error={merge.error ?? preview.error} />
      <div className="form-actions">
        <Button onClick={onClose}>{t("Cancel")}</Button>
        <Button variant="danger" loading={merge.isPending} disabled={!p || !gone} onClick={() => merge.mutate()}>
          {gone ? t("Merge into {keep}", { keep: keep!.display_name }) : t("Merge")}
        </Button>
      </div>
    </Dialog>
  );
}
