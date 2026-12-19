/**
 * Connected businesses for the screens (routes/connections.ts): the list, one connection, and what
 * goes between: messages, clients passed on and work offered to us.
 */
import type { ConnectionAllow, ConnectionMessage, ConnectionOffer, ConnectionReferral, ConnectionSummary } from "@crewtavo/core/connections";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { t } from "@/lib/i18n";
import { hasRole, can, useSession, type Session } from "@/lib/session";

export const connectionsKey = (company: string) => ["connections", company];
export const messagesKey = (id: string) => ["connection-messages", id];
export const referralsKey = (id: string) => ["connection-referrals", id];
export const offersKey = (id: string) => ["connection-offers", id];

/** Owners and admins who connect apps connect businesses too, and choose what each may do. */
export const managesConnections = (session: Session) => hasRole(session, "admin") && can(session, "apps");
/** The office uses a connection that's open: messages, and work offered to us. */
export const usesConnections = (session: Session) => hasRole(session, "admin", "office");
/** Clients passed on are sales work. */
export const passesClients = (session: Session) => usesConnections(session) && can(session, "sales");

export function useConnections() {
  const session = useSession();
  return useQuery({
    queryKey: connectionsKey(session.company.id),
    queryFn: () => api.get<{ connections: ConnectionSummary[] }>("/connections").then((r) => r.connections),
    enabled: usesConnections(session),
  });
}

export function useConnection(id: string) {
  const list = useConnections();
  return { ...list, data: list.data?.find((c) => c.id === id) ?? null };
}

/** The six digits to compare with theirs while a connection waits for approval (owners and admins). */
export function useCheckCode(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ["connection-check", id],
    queryFn: () => api.get<{ connection: ConnectionSummary }>(`/connections/${id}`).then((r) => r.connection.check_code ?? null),
    enabled,
  });
}

export function useMessages(id: string, enabled: boolean) {
  return useQuery({
    queryKey: messagesKey(id),
    queryFn: () => api.get<{ messages: ConnectionMessage[] }>(`/connections/${id}/messages`).then((r) => r.messages),
    enabled,
    // Theirs come in to the server whenever they're sent: look again now and then while this is open.
    refetchInterval: 20_000,
  });
}

export function useReferrals(id: string, enabled: boolean) {
  return useQuery({
    queryKey: referralsKey(id),
    queryFn: () => api.get<{ referrals: ConnectionReferral[] }>(`/connections/${id}/referrals`).then((r) => r.referrals),
    enabled,
  });
}

export function useOffers(id: string, enabled: boolean) {
  return useQuery({
    queryKey: offersKey(id),
    queryFn: () => api.get<{ offers: ConnectionOffer[] }>(`/connections/${id}/offers`).then((r) => r.offers),
    enabled,
  });
}

export function refreshConnections(queryClient: QueryClient, company: string, id?: string) {
  void queryClient.invalidateQueries({ queryKey: connectionsKey(company) });
  if (id) {
    void queryClient.invalidateQueries({ queryKey: messagesKey(id) });
    void queryClient.invalidateQueries({ queryKey: referralsKey(id) });
    void queryClient.invalidateQueries({ queryKey: offersKey(id) });
  }
}

/** Their name, or their address while they haven't said it. */
export const peerName = (c: Pick<ConnectionSummary, "peer_name" | "peer_host">) => c.peer_name || c.peer_host || t("A business you invited");

/** What either side lets the other do, in the order they're offered. */
export const ALLOW_ORDER: ConnectionAllow[] = ["referrals", "messages", "calendar", "work"];

/**
 * What one side may do, as words that finish "They can …" (theirs: what they may do here) or "You
 * can …" (ours: what we may do there): "send you clients and message you".
 */
export function allowSummary(allows: readonly ConnectionAllow[], side: "theirs" | "ours"): string {
  const words: Record<ConnectionAllow, string> = side === "theirs"
    ? { referrals: t("send you clients"), messages: t("message you"), calendar: t("see when you're busy"), work: t("offer you work") }
    : { referrals: t("send them clients"), messages: t("message them"), calendar: t("see when they're busy"), work: t("offer them work") };
  const parts = ALLOW_ORDER.filter((a) => allows.includes(a)).map((a) => words[a]);
  return new Intl.ListFormat(t.locale === "es" ? "es" : "en", { type: "conjunction" }).format(parts);
}

/** "They can send you clients and message you.", or that they can't do anything yet. */
export const theyCan = (allows: readonly ConnectionAllow[]) =>
  allows.length ? t("They can {list}.", { list: allowSummary(allows, "theirs") }) : t("They can't do anything here yet.");

/** "You can send them clients.", or that you can't do anything there yet. */
export const youCan = (allows: readonly ConnectionAllow[]) =>
  allows.length ? t("You can {list}.", { list: allowSummary(allows, "ours") }) : t("You can't do anything there yet.");
