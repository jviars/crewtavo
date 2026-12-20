/**
 * Settings → API and webhooks, for owners and admins who connect apps (routes/apiSettings.ts): the
 * business's own API keys for Zapier, Make, n8n or its own tools, and the addresses told when
 * something happens (webhooks), with each one's delivery log, Send test event and Resend.
 *
 * A key and a webhook's signing secret are shown once, in the dialog that made them; Crewtavo keeps
 * only a key's hash and the secret sealed. Making either asks for the person's password. The API
 * reference and the webhook guide are docs/api.md and docs/webhooks.md (crewtavo.com/docs).
 */
import { API_AREAS, apiAreaLabel, describeApiKeyAccess, WEBHOOK_EVENTS, webhookEventLabel, type ApiArea, type ApiKeyAccess, type ApiKeyLevel } from "@crewtavo/core/api";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import makeLogo from "@/assets/apps/make.svg";
import n8nLogo from "@/assets/apps/n8n.svg";
import zapierLogo from "@/assets/apps/zapier.svg";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormError } from "@/components/ui/Field";
import { Section } from "@/components/ui/Section";
import { EmptyState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { PASSWORD_HINT } from "../apps/catalog";
import { CodeRow, dotted, Fold, kit, Row, RowsSkeleton, SwitchLine } from "../apps/PanelKit";
import styles from "./ApiSettings.module.css";
import { translateError } from "@crewtavo/core/i18n/patterns";
import { msg, t } from "@/lib/i18n";

const API_DOCS = "https://crewtavo.com/docs/connections/api/";
const WEBHOOK_DOCS = "https://crewtavo.com/docs/connections/webhooks/";

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  access: ApiKeyAccess;
  created_at: string;
  created_by: string | null;
  last_used_at: string | null;
}

interface Endpoint {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  enabled: boolean;
  disabled_at: string | null;
  disabled_reason: "failing" | "gone" | null;
  failing_since: string | null;
  consecutive_failures: number;
  last_success_at: string | null;
  created_at: string;
  last_delivery: { status: string; response_status: number | null; at: string; error: string | null } | null;
}

interface Delivery {
  id: string;
  event_id: string;
  type: string | null;
  manual: boolean;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  next_try_at: string | null;
  last_attempt_at: string | null;
  response_status: number | null;
  response_body: string | null;
  error: string | null;
  duration_ms: number | null;
  created_at: string;
}

const keysKey = (company: string) => ["api-keys", company];
const endpointsKey = (company: string) => ["webhook-endpoints", company];
const deliveriesKey = (endpoint: string) => ["webhook-deliveries", endpoint];

export function ApiSettings() {
  const session = useSession();
  const [making, setMaking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const keys = useQuery({ queryKey: keysKey(session.company.id), queryFn: () => api.get<{ keys: ApiKey[] }>("/api-keys").then((r) => r.keys) });
  const endpoints = useQuery({ queryKey: endpointsKey(session.company.id), queryFn: () => api.get<{ endpoints: Endpoint[] }>("/webhooks").then((r) => r.endpoints) });
  const opened = endpoints.data?.find((e) => e.id === open) ?? null;

  return (
    <>
      <Section level={3} title={t("API keys")} count={keys.data?.length || undefined} action={<Button size="sm" icon="plus" onClick={() => setMaking(true)}>{t("New key")}</Button>} className={kit.panel}>
        <p className={kit.note}>
          {t("Let Zapier, Make, n8n or your own tools read your clients, quotes, jobs, visits, invoices and payments, and add the ones you allow. A key works for the whole business until you revoke it. It never sees costs or pay, and can't make client links.")} <a href={API_DOCS} target="_blank" rel="noreferrer">{t("API reference")}</a>
        </p>
        <CodeRow label={t("API address")} value={`${window.location.origin}/api/v1`} />
        <KeyList keys={keys} />
      </Section>

      <Section level={3} title={t("Webhooks")} count={endpoints.data?.length || undefined} action={<Button size="sm" icon="plus" onClick={() => setAdding(true)}>{t("Add webhook")}</Button>} className={kit.panel}>
        <p className={kit.note}>
          {t("Crewtavo tells an address of yours when a client is added, a quote is approved, an invoice is paid and more, within a minute, signed so you can tell it's from here.")} <a href={WEBHOOK_DOCS} target="_blank" rel="noreferrer">{t("Webhook guide")}</a>
        </p>
        {endpoints.isPending ? (
          <RowsSkeleton rows={1} />
        ) : endpoints.error ? (
          <p className={kit.note}>{(endpoints.error as Error).message}</p>
        ) : !endpoints.data.length ? (
          <EmptyState inline title={t("No webhooks yet")} />
        ) : (
          <div className={kit.rows}>
            {endpoints.data.map((e) => <EndpointRow key={e.id} endpoint={e} onOpen={() => setOpen(e.id)} />)}
          </div>
        )}
      </Section>

      <Section level={3} title={t("Works with")} className={kit.panel}>
        <div className={kit.rows}>
          <Tool logo={zapierLogo} name="Zapier" how={t("Webhooks by Zapier: a Catch Hook trigger for events, and Custom Request with your key to add records.")} />
          <Tool logo={makeLogo} name="Make" how={t("The Webhooks module for events, and the HTTP module with your key to add records.")} />
          <Tool logo={n8nLogo} name="n8n" how={t("A Webhook node for events, and an HTTP Request node with your key (Bearer auth) to add records.")} />
        </div>
      </Section>

      {making && <NewKeyDialog onClose={() => setMaking(false)} />}
      {adding && <AddEndpointDialog onClose={() => setAdding(false)} onAdded={(id) => setOpen(id)} />}
      {opened && <EndpointDialog endpoint={opened} onClose={() => setOpen(null)} />}
    </>
  );
}

function Tool({ logo, name, how }: { logo: string; name: string; how: string }) {
  return <Row lead={<span className={kit.logo} aria-hidden="true"><img src={logo} alt="" /></span>} title={name} sub={how} />;
}

// ---------------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------------

function KeyList({ keys }: { keys: UseQueryResult<ApiKey[]> }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const revoke = useMutation({
    meta: { success: t("Key revoked") },
    mutationFn: (key: ApiKey) => api.delete(`/api-keys/${key.id}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keysKey(session.company.id) }),
  });
  const askRevoke = async (key: ApiKey) => {
    const body = t("Anything using it stops reaching Crewtavo at once. Make a new key if you still need one for {name}.", { name: key.name });
    if (await confirm({ title: t("Revoke {name}?", { name: key.name }), body, confirmLabel: t("Revoke"), danger: true })) revoke.mutate(key);
  };
  if (keys.isPending) return <RowsSkeleton rows={1} />;
  if (keys.error) return <p className={kit.note}>{(keys.error as Error).message}</p>;
  if (!keys.data?.length) return <EmptyState inline title={t("No keys yet")} />;
  return (
    <div className={kit.rows}>
      {keys.data.map((k) => (
        <Row
          key={k.id}
          title={<>{k.name}<span className={kit.quiet}> · {describeApiKeyAccess(k.access)}</span></>}
          sub={dotted(`${k.prefix}…`, k.last_used_at ? t("Last used {when}", { when: timeAgo(k.last_used_at) }) : t("Never used"), k.created_by ? t("Made {when} by {person}", { when: timeAgo(k.created_at), person: k.created_by }) : t("Made {when}", { when: timeAgo(k.created_at) }))}
          end={
            <Button size="sm" variant="ghost" loading={revoke.isPending && revoke.variables?.id === k.id} disabled={revoke.isPending} onClick={() => askRevoke(k)} aria-label={t("Revoke {name}", { name: k.name })}>
              {t("Revoke")}
            </Button>
          }
        />
      ))}
    </div>
  );
}

const LEVELS: Array<{ level: ApiKeyLevel; label: string; hint: string }> = [
  { level: "read", label: msg("Read only"), hint: msg("Reads records. Can't add anything.") },
  { level: "areas", label: msg("Choose what it can add"), hint: msg("Reads records, and adds the kinds you tick.") },
  { level: "full", label: msg("Full"), hint: msg("Reads records, and adds clients, requests, quotes, jobs, visits, invoices and payments.") },
];

/** Its name, what it may add and the person's password; then the key, this once. */
function NewKeyDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [level, setLevel] = useState<ApiKeyLevel>("read");
  const [areas, setAreas] = useState<ApiArea[]>([]);
  const [password, setPassword] = useState("");
  const make = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ key: string; api_key: ApiKey }>("/api-keys", { name: name.trim(), level, areas: level === "areas" ? areas : [], current_password: password }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keysKey(session.company.id) }),
    onSettled: () => setPassword(""),
  });
  const toggle = (area: ApiArea, on: boolean) => setAreas(on ? [...areas, area] : areas.filter((a) => a !== area));

  if (make.data) {
    return (
      <Dialog open onClose={onClose} title={t("{name}'s key", { name: make.data.api_key.name })} description={t("Copy it now and paste it into your tool. You won't see it again: Crewtavo keeps only a fingerprint of it.")}>
        <div className="stack-sm">
          <CodeRow label={t("API key")} value={make.data.key} done={t("Key copied")} />
          <CodeRow label={t("API address")} value={`${window.location.origin}/api/v1`} />
          <p className={kit.note}>{t("Send it as a bearer token:")} <code className={kit.code}>
            {/* i18n-ignore: an HTTP header is the same bytes in every language. */}
            {"Authorization: Bearer "}{make.data.api_key.prefix}…</code></p>
          <div className="form-actions">
            <Button variant="primary" onClick={onClose}>{t("Done")}</Button>
          </div>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open onClose={onClose} title={t("New API key")}>
      <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); make.mutate(); }}>
        <Field label={t("Name")} hint={t("The app it's for, so you know which to revoke.")}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder={t("Zapier")} />
        </Field>
        <fieldset className={kit.choices}>
          <legend className={kit.label}>{t("What it can do")}</legend>
          {LEVELS.map((l) => (
            <label key={l.level} className={kit.choice}>
              <input type="radio" name="level" checked={level === l.level} onChange={() => setLevel(l.level)} />
              <span className={kit.rowText}>
                <span className={kit.rowTitle}><span>{t(l.label)}</span></span>
                <span className={kit.rowSub}>{t(l.hint)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {level === "areas" && (
          <fieldset className={kit.areas}>
            <legend className={kit.label}>{t("It can add")}</legend>
            <div className={styles.areas}>
              {API_AREAS.map((a) => (
                <label key={a} className="checkbox">
                  <input type="checkbox" checked={areas.includes(a)} onChange={(e) => toggle(a, e.target.checked)} />
                  <span>{apiAreaLabel(a)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <Field label={t("Your Crewtavo password")} hint={t(PASSWORD_HINT)}>
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" maxLength={200} required />
        </Field>
        <FormError error={make.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={make.isPending} disabled={level === "areas" && !areas.length}>{t("Make key")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------------------------

/** An address without its scheme, for a row: hooks.zapier.com/hooks/catch/… */
const shortUrl = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

function endpointState(e: Endpoint): { label: string; tone: "good" | "danger" | "warning" | "muted" } {
  if (!e.enabled) return e.disabled_reason ? { label: t("Turned off", { context: "endpoint" }), tone: "danger" } : { label: t("Off", { context: "endpoint" }), tone: "muted" };
  if (e.consecutive_failures > 0) return { label: t("Failing"), tone: "warning" };
  return { label: t("On", { context: "endpoint" }), tone: "good" };
}

/** Why Crewtavo turned an endpoint off, or what's going wrong with it. */
function endpointProblem(e: Endpoint): string | null {
  if (!e.enabled && e.disabled_reason === "gone") return t("Turned off{when}: it answered 410 Gone, which Zapier does once a Zap is off. Turn it back on once it's ready.", { when: e.disabled_at ? ` ${timeAgo(e.disabled_at)}` : "" });
  if (!e.enabled && e.disabled_reason === "failing") return t("Turned off{when}: every try failed for a day. Fix the address, send a test event, then turn it back on.", { when: e.disabled_at ? ` ${timeAgo(e.disabled_at)}` : "" });
  if (e.enabled && e.consecutive_failures > 0) {
    const detail = e.last_delivery?.error ? `: ${translateError(t.locale, e.last_delivery.error)}` : "";
    if (e.consecutive_failures === 1) return t("The last try failed{detail}. Crewtavo keeps trying.", { detail });
    return t("The last {count} tries failed{detail}. Crewtavo keeps trying.", { count: e.consecutive_failures, detail });
  }
  return null;
}

function EndpointRow({ endpoint: e, onOpen }: { endpoint: Endpoint; onOpen: () => void }) {
  const state = endpointState(e);
  const events = e.events.length === 1 ? webhookEventLabel(e.events[0]!) : t("{count} events", { count: e.events.length });
  const last = lastDelivery(e.last_delivery);
  return (
    <Row
      title={<span className={styles.url}>{shortUrl(e.url)}</span>}
      badge={<StatusPill label={state.label} tone={state.tone} />}
      sub={dotted(e.description, events, last)}
      problem={endpointProblem(e)}
      off={!e.enabled}
      end={<Button size="sm" onClick={onOpen} aria-label={t("Open {url}", { url: shortUrl(e.url) })}>{t("Open")}</Button>}
    />
  );
}

/** How the latest delivery went, in a few words: a failed try doesn't read as sent. */
function lastDelivery(last: Endpoint["last_delivery"]): string {
  if (!last) return t("Nothing sent yet");
  if (last.status === "failed") return last.response_status ? t("Last try failed {when} ({status})", { when: timeAgo(last.at), status: last.response_status }) : t("Last try failed {when}", { when: timeAgo(last.at) });
  if (last.status === "pending") return t("Waiting to send");
  return t("Last sent {when}", { when: timeAgo(last.at) });
}

/** Events to tick, in their groups. */
function EventChoices({ chosen, onChange }: { chosen: string[]; onChange: (events: string[]) => void }) {
  const groups = [...new Set(WEBHOOK_EVENTS.map((e) => e.group))];
  return (
    <fieldset className={kit.areas}>
      <legend className={kit.label}>{t("Events to send")}</legend>
      {groups.map((group) => (
        <div key={group} className={kit.areaGroup}>
          <span className={kit.groupLabel}>{t(group)}</span>
          {WEBHOOK_EVENTS.filter((e) => e.group === group).map((e) => (
            <label key={e.type} className="checkbox">
              <input type="checkbox" checked={chosen.includes(e.type)} onChange={(x) => onChange(x.target.checked ? [...chosen, e.type] : chosen.filter((t) => t !== e.type))} />
              <span>{t(e.label)} <code className={styles.event}>{e.type}</code></span>
            </label>
          ))}
        </div>
      ))}
    </fieldset>
  );
}

/** Its address, its events and the person's password; then its signing secret, this once. */
function AddEndpointDialog({ onClose, onAdded }: { onClose: () => void; onAdded: (id: string) => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [events, setEvents] = useState<string[]>(["client.created", "request.created"]);
  const [password, setPassword] = useState("");
  const add = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ secret: string; endpoint: Endpoint }>("/webhooks", { url: url.trim(), events, description: description.trim() || undefined, current_password: password }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: endpointsKey(session.company.id) }),
    onSettled: () => setPassword(""),
  });

  if (add.data) {
    const made = add.data;
    return (
      <Dialog open onClose={onClose} title={t("Webhook added")} description={t("This is its signing secret. Copy it now if your tool checks signatures: you won't see it again.")}>
        <div className="stack-sm">
          <CodeRow label={t("Signing secret")} value={made.secret} done={t("Secret copied")} />
          <p className={kit.note}>{t("Next, send a test event so your tool has a sample to set up with.")}</p>
          <div className="form-actions">
            <Button onClick={onClose}>{t("Done")}</Button>
            <Button variant="primary" onClick={() => { onClose(); onAdded(made.endpoint.id); }}>{t("Open it")}</Button>
          </div>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open onClose={onClose} title={t("Add a webhook")}>
      <form className="stack-sm" onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate(); }}>
        <Field label={t("Address")} hint={t("The webhook address your tool gave you, starting with https://.")}>
          <input className="input" type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={2000} required placeholder="https://hooks.zapier.com/hooks/catch/…" />
        </Field>
        <Field label={t("Note")} optional hint={t("What it's for, so the team knows.")}>
          <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} placeholder={t("New clients into our mailing list")} />
        </Field>
        <EventChoices chosen={events} onChange={setEvents} />
        <Field label={t("Your Crewtavo password")} hint={t(PASSWORD_HINT)}>
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" maxLength={200} required />
        </Field>
        <FormError error={add.error} />
        <div className="form-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={add.isPending} disabled={!events.length}>{t("Add webhook")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** One endpoint: on or off, its events, a test, a new secret, and what was sent. */
function EndpointDialog({ endpoint, onClose }: { endpoint: Endpoint; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const [events, setEvents] = useState(endpoint.events);
  const [secret, setSecret] = useState<string | null>(null);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: endpointsKey(session.company.id) });
    queryClient.invalidateQueries({ queryKey: deliveriesKey(endpoint.id) });
  };
  const change = useMutation({
    meta: { inline: true },
    mutationFn: (patch: { enabled?: boolean; events?: string[] }) => api.patch(`/webhooks/${endpoint.id}`, patch),
    onSuccess: (_r, patch) => {
      if (patch.events) toast.success(t("Events saved"));
      refresh();
    },
  });
  const test = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ delivery: Delivery }>(`/webhooks/${endpoint.id}/test`),
    onSuccess: ({ delivery }) => {
      if (delivery.status === "delivered") toast.success(t("Test event delivered ({status})", { status: delivery.response_status }));
      else toast.error(delivery.error ? translateError(t.locale, delivery.error) : t("The test event didn't get through."));
      refresh();
    },
  });
  const newSecret = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ secret: string }>(`/webhooks/${endpoint.id}/secret`),
    onSuccess: (r) => setSecret(r.secret),
  });
  const remove = useMutation({
    meta: { success: t("Webhook deleted") },
    mutationFn: () => api.delete(`/webhooks/${endpoint.id}`),
    onSuccess: () => {
      onClose();
      queryClient.invalidateQueries({ queryKey: endpointsKey(session.company.id) });
    },
  });
  const askSecret = async () => {
    const body = t("The old one stops working at once: whatever checks signatures needs the new one.");
    if (await confirm({ title: t("Make a new signing secret?"), body, confirmLabel: t("Make a new secret") })) newSecret.mutate();
  };
  const askDelete = async () => {
    const body = t("Crewtavo stops sending events there, and its delivery log goes with it.");
    if (await confirm({ title: t("Delete the webhook to {url}?", { url: shortUrl(endpoint.url) }), body, confirmLabel: t("Delete"), danger: true })) remove.mutate();
  };
  const eventsChanged = [...events].sort().join() !== [...endpoint.events].sort().join();
  const problem = endpointProblem(endpoint);

  return (
    <Dialog open onClose={onClose} size="lg" title={t("Webhook")} description={<span className={styles.url}>{endpoint.url}</span>}>
      <div className={cx(kit.form, styles.endpoint)}>
        <div className={kit.rows}>
          <SwitchLine
            label={t("Send events to this address")}
            hint={problem ?? (endpoint.description || undefined)}
            checked={endpoint.enabled}
            disabled={change.isPending}
            onChange={(on) => change.mutate({ enabled: on })}
          />
        </div>
        <div className={kit.actions}>
          <Button icon="send" loading={test.isPending} onClick={() => test.mutate()}>{t("Send test event")}</Button>
          <Button icon="refresh" loading={newSecret.isPending} onClick={askSecret}>{t("New secret")}</Button>
          <Button variant="ghost" icon="trash" loading={remove.isPending} onClick={askDelete}>{t("Delete")}</Button>
        </div>
        {secret && (
          <div className="stack-sm">
            <CodeRow label={t("New signing secret")} value={secret} done={t("Secret copied")} />
            <p className={kit.note}>{t("Copy it now: you won't see it again.")}</p>
          </div>
        )}
        <FormError error={change.error ?? test.error ?? newSecret.error} />
        <Fold summary={t("Events")} note={t.plural(endpoint.events.length, { one: "{count} chosen", other: "{count} chosen" })}>
          <EventChoices chosen={events} onChange={setEvents} />
          {eventsChanged && (
            <div className={kit.actions}>
              <Button variant="primary" size="sm" disabled={!events.length} loading={change.isPending} onClick={() => change.mutate({ events })}>{t("Save events")}</Button>
            </div>
          )}
        </Fold>
        <p className={kit.label}>{t("Deliveries")}</p>
        <DeliveryLog endpoint={endpoint} />
      </div>
    </Dialog>
  );
}

function deliveryStatus(d: Delivery): { label: string; tone: "good" | "danger" | "pending" } {
  if (d.status === "delivered") return { label: t("Delivered", { context: "delivery" }), tone: "good" };
  if (d.status === "failed") return { label: t("Failed", { context: "delivery" }), tone: "danger" };
  return { label: d.attempts ? t("Will try again") : t("Waiting"), tone: "pending" };
}

function DeliveryLog({ endpoint }: { endpoint: Endpoint }) {
  const queryClient = useQueryClient();
  const session = useSession();
  const log = useQuery({
    queryKey: deliveriesKey(endpoint.id),
    queryFn: () => api.get<{ deliveries: Delivery[] }>(`/webhooks/${endpoint.id}/deliveries?limit=50`).then((r) => r.deliveries),
    // While something is waiting, its next try shows up without a reload.
    refetchInterval: (q) => (q.state.data?.some((d) => d.status === "pending") ? 15_000 : false),
  });
  const resend = useMutation({
    meta: { inline: true },
    mutationFn: (d: Delivery) => api.post<{ delivery: Delivery }>(`/webhook-deliveries/${d.id}/resend`),
    onSuccess: ({ delivery }) => {
      if (delivery.status === "delivered") toast.success(t("Sent again"));
      else toast.error(delivery.error ? translateError(t.locale, delivery.error) : t("It didn't get through."));
      queryClient.invalidateQueries({ queryKey: deliveriesKey(endpoint.id) });
      queryClient.invalidateQueries({ queryKey: endpointsKey(session.company.id) });
    },
  });
  if (log.isPending) return <RowsSkeleton rows={2} />;
  if (log.error) return <p className={kit.note}>{(log.error as Error).message}</p>;
  if (!log.data.length) return <EmptyState inline title={t("Nothing sent yet. Send a test event to try it.")} />;
  return (
    <>
      <FormError error={resend.error} />
      <div className={cx(kit.rows, kit.compact)}>
        {log.data.map((d) => {
          const status = deliveryStatus(d);
          const next = d.status === "pending" && d.next_try_at ? t("next try {when}", { when: timeAgo(d.next_try_at) }) : null;
          return (
            <Row
              key={d.id}
              title={<>{d.type ? webhookEventLabel(d.type) : t("Event")}{d.manual && <span className={kit.quiet}> · {t("sent by hand")}</span>}</>}
              badge={<StatusPill label={status.label} tone={status.tone} />}
              sub={dotted(d.response_status ? t("HTTP {status}", { status: d.response_status }) : null, d.duration_ms !== null ? t("{ms} ms", { ms: d.duration_ms }) : null, d.attempts > 1 ? t("{count} tries", { count: d.attempts }) : null, next)}
              problem={d.status !== "delivered" && d.error ? translateError(t.locale, d.error) : null}
              end={
                <>
                  <span className={kit.rowTime}>{timeAgo(d.last_attempt_at ?? d.created_at)}</span>
                  <Button size="sm" loading={resend.isPending && resend.variables?.id === d.id} disabled={resend.isPending} onClick={() => resend.mutate(d)} aria-label={t("Resend {type}", { type: d.type ?? "event" })}>
                    {t("Resend")}
                  </Button>
                </>
              }
            >
              {d.response_body && <Answer body={d.response_body} />}
            </Row>
          );
        })}
      </div>
    </>
  );
}

/** What the endpoint answered, shut until it's asked for. */
function Answer({ body }: { body: string }): ReactNode {
  return (
    <details className={styles.answer}>
      <summary>{t("What it answered")}</summary>
      <pre>{body}</pre>
    </details>
  );
}
