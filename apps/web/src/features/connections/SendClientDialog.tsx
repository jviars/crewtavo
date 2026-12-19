/**
 * Send to a connected business, from a client's page: a client passed on to a business that runs
 * its own Crewtavo and takes clients from this one. Their name always goes; their email, phone and
 * address only when ticked, and only with a tick saying the client agreed to be passed on. It
 * arrives there to be taken on or turned down, and this client stays here as it is.
 */
import { CONNECTION_LIMITS } from "@crewtavo/core/connections";
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { kit } from "../apps/PanelKit";
import { peerName, useConnections } from "./connectionsData";

export interface SendableClient {
  id: string;
  display_name: string;
  email: string | null;
  phone: string | null;
  hasAddress: boolean;
}

export function SendClientDialog({ client, onClose }: { client: SendableClient; onClose: () => void }) {
  const connections = useConnections();
  const takers = (connections.data ?? []).filter((c) => c.status === "active" && c.peer_allows.includes("referrals"));
  const [to, setTo] = useState("");
  const [include, setInclude] = useState({ email: Boolean(client.email), phone: Boolean(client.phone), address: client.hasAddress });
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState(false);
  const chosen = takers.find((c) => c.id === to) ?? (takers.length === 1 ? takers[0] : undefined);
  const send = useMutation({
    meta: { inline: true, success: t("Sent to {name}", { name: chosen ? peerName(chosen) : "" }) },
    mutationFn: () => api.post(`/connections/${chosen!.id}/referrals`, { client_id: client.id, include, title: title.trim(), details: details.trim() || null, note: note.trim() || null, consent }),
    onSuccess: onClose,
  });
  return (
    <Dialog open onClose={onClose} title={t("Send {name} to a connected business", { name: client.display_name })}>
      {connections.isPending ? null : !takers.length ? (
        <div className="stack-sm">
          <p className={kit.note}>{t("None of your connected businesses takes clients from you yet. They choose that in their own Crewtavo.")}</p>
          <div className="form-actions">
            <Link className="btn" to="/connections">{t("Connected businesses")}</Link>
            <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
          </div>
        </div>
      ) : (
        <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); send.mutate(); }}>
          {takers.length > 1 && (
            <Field label={t("Send to")}>
              <select className="input" value={chosen?.id ?? ""} onChange={(e) => setTo(e.target.value)} required>
                <option value="" disabled>{t("Choose a business")}</option>
                {takers.map((c) => <option key={c.id} value={c.id}>{`${peerName(c)} (${c.peer_host})`}</option>)}
              </select>
            </Field>
          )}
          {takers.length === 1 && chosen && <p className={kit.note}>{t("To {name} at {host}.", { name: peerName(chosen), host: chosen.peer_host })}</p>}
          <Field label={t("What it's for")}>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={CONNECTION_LIMITS.referralTitle} required placeholder={t("Tree removal in the back yard")} />
          </Field>
          <Field label={t("Details (optional)")}>
            <textarea className="input" rows={3} value={details} onChange={(e) => setDetails(e.target.value)} maxLength={CONNECTION_LIMITS.referralDetails} />
          </Field>
          <fieldset className={kit.areas}>
            <legend className={kit.label}>{t("Send with their name")}</legend>
            <label className="checkbox"><input type="checkbox" checked={include.email} disabled={!client.email} onChange={(e) => setInclude({ ...include, email: e.target.checked })} /><span>{client.email ? t("Email: {email}", { email: client.email }) : t("Email (none on file)")}</span></label>
            <label className="checkbox"><input type="checkbox" checked={include.phone} disabled={!client.phone} onChange={(e) => setInclude({ ...include, phone: e.target.checked })} /><span>{client.phone ? t("Phone: {phone}", { phone: client.phone }) : t("Phone (none on file)")}</span></label>
            <label className="checkbox"><input type="checkbox" checked={include.address} disabled={!client.hasAddress} onChange={(e) => setInclude({ ...include, address: e.target.checked })} /><span>{client.hasAddress ? t("Their first property's address") : t("Address (none on file)")}</span></label>
          </fieldset>
          <Field label={t("A note for them (optional)")}>
            <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={CONNECTION_LIMITS.referralNote} />
          </Field>
          <label className="checkbox">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} required />
            <span>{t("{name} agreed to be passed on to this business.", { name: client.display_name })}</span>
          </label>
          <FormError error={send.error} />
          <div className="form-actions">
            <Button onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary" icon="send" loading={send.isPending} disabled={!consent || !chosen}>{t("Send")}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
