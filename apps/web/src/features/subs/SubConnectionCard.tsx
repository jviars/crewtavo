/**
 * On a sub's page: their own Crewtavo, when they run one and it's connected to this one
 * (features/connections). Linked, the job offers made to this sub also go there, to accept or decline
 * in their own office, with what a signed-in sub would see and their pay; their address only once
 * they've taken it on. Only a connection whose business lets this one offer them work can be linked.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { confirm } from "@/components/ui/Confirm";
import { FormError } from "@/components/ui/Field";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { peerName, useConnections } from "../connections/connectionsData";
import { refreshSubs, type Sub } from "./subsData";
import styles from "./Subs.module.css";

export function SubConnectionCard({ sub }: { sub: Sub }) {
  const queryClient = useQueryClient();
  const connections = useConnections();
  const link = useMutation({
    meta: { success: (_: unknown, id: string | null) => (id ? t("Their offers go to their Crewtavo too") : t("Unlinked")) },
    mutationFn: (id: string | null) => api.put(`/subcontractors/${sub.id}/connection`, { connection_id: id }),
    onSettled: () => refreshSubs(queryClient),
  });
  const open = (connections.data ?? []).filter((c) => c.status === "active");
  const linked = open.find((c) => c.id === sub.connection_id);
  // Linking sends this sub's open offers and agreed work there at once: asked first, by name.
  const choose = async (id: string | null) => {
    const to = open.find((c) => c.id === id);
    if (to) {
      const ok = await confirm({
        title: t("Send {name}'s offers to {business}?", { name: sub.name, business: peerName(to) }),
        body: t("Their open offers and the work they've agreed go to {business} ({host}) now, with the job's address for work they've agreed. Link it only if that's {name}'s own business.", { business: peerName(to), host: to.peer_host, name: sub.name }),
        confirmLabel: t("Link it"),
      });
      if (!ok) return;
    }
    link.mutate(id);
  };
  // Nothing to say until there's a connected business, or this sub is linked to one.
  if (!open.length && !sub.connection_id) return null;
  return (
    <section className={styles.section} aria-labelledby="sub-crewtavo">
      <div className={styles.head}>
        <h2 className={styles.h2} id="sub-crewtavo">{t("Their own Crewtavo")}</h2>
      </div>
      <select
        className="input"
        value={sub.connection_id ?? ""}
        disabled={link.isPending}
        onChange={(e) => void choose(e.target.value || null)}
        aria-label={t("Their own Crewtavo")}
      >
        <option value="">{t("Not linked")}</option>
        {open.map((c) => (
          <option key={c.id} value={c.id} disabled={!c.peer_allows.includes("work")}>
            {`${peerName(c)} (${c.peer_host})${c.peer_allows.includes("work") ? "" : ` · ${t("doesn't take work offers")}`}`}
          </option>
        ))}
      </select>
      <p className={styles.note}>
        {linked
          ? t("Offers to {name} also go to {business}'s Crewtavo, to answer there. Their address goes only once they've accepted.", { name: sub.name, business: peerName(linked) })
          : <>{t("If {name} runs their own Crewtavo and you're connected, link it here and your offers reach their office too.", { name: sub.name })} <Link to="/connections">{t("Connected businesses")}</Link></>}
      </p>
      <FormError error={link.error} />
    </section>
  );
}
