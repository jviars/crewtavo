/**
 * Chat settings (/chat/settings), for owners and admins.
 *   Channels: add, rename, sort and archive channels.
 *   Roles: how each role looks in chat (name color, its own group in the member list, whether
 *   anyone can @mention it, crew channels for its own crew only) and what it can do in each channel.
 * Roles themselves (who has which) are in Settings → Roles; this page only decides chat.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CHANNEL_PRESETS, CHAT_COLORS, channelSlug, type ChannelPreset, type ChatColor } from "@crewtavo/core/chat";
import { starterWords } from "@crewtavo/core/starterWords";
import { Button, useJustDone } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { BackLink, PageHeader } from "@/components/ui/PageHeader";
import { RelatedList, RelatedRow, Section } from "@/components/ui/Section";
import { Loading, SectionSkeleton } from "@/components/ui/Skeleton";
import { FilterTabs } from "@/components/ui/Toolbar";
import { EmptyState, ErrorState, NoAccess } from "@/components/ui/States";
import { api } from "@/lib/api";
import { hasRole, useSession } from "@/lib/session";
import { chatKeys, chatOn } from "./data";
import { Avatar, badgeStyle, ChannelIcon, channelLabel, channelName, roleColor } from "./ui";
import { DirectMessagesSwitch } from "./DirectSwitch";
import s from "./chat.module.css";
import { Select } from "@/components/ui/Select";
import { VoiceWordsSetting } from "./VoiceWordsSetting";
import { T, t } from "@/lib/i18n";

interface SettingsChannel {
  id: string;
  kind: "text" | "announcement";
  name: string;
  category: string;
  topic: string | null;
  crew_id: string | null;
  position: number;
  archived: boolean;
}
interface Rule {
  channel_id: string;
  role: string | null;
  role_id: string | null;
  can_see: boolean;
  can_post: boolean;
  can_manage: boolean;
}
interface RoleSetting {
  role: string | null;
  role_id: string | null;
  color: ChatColor;
  show_separately: boolean;
  mentionable: boolean;
  own_crew_only: boolean;
}
interface SettingsRole {
  key: string;
  label: string;
  custom: boolean;
  base_role: string;
  description: string | null;
  people: Array<{ id: string; name: string; color: string | null; photo: string | null }>;
}
interface SettingsData {
  channels: SettingsChannel[];
  rules: Rule[];
  settings: RoleSetting[];
  roles: SettingsRole[];
  crews: Array<{ id: string; name: string }>;
}

/** A role as chat settings names it: a built-in one (from the server, in English) in the screen's language, a custom one as it was typed. */
const roleName = (r: Pick<SettingsRole, "custom" | "label">) => (r.custom ? r.label : t(r.label));
const keyOf = (r: { role: string | null; role_id: string | null }) => r.role_id ?? r.role ?? "";
const DEFAULT_SETTING = { color: "default" as ChatColor, show_separately: true, mentionable: true, own_crew_only: false };

export function ChatSettingsPage() {
  const session = useSession();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "channels" ? "channels" : "roles";
  // Add a channel is the Channels tab's one green button, in the header (on a phone, the floating one).
  const [adding, setAdding] = useState(false);
  const allowed = hasRole(session, "admin");
  const data = useQuery({
    queryKey: chatKeys.settings(session.company.id),
    enabled: allowed && chatOn(session),
    queryFn: () => api.get<SettingsData>("/chat/settings"),
  });
  if (!allowed) return <NoAccess title={t("Chat settings")} />;
  if (!chatOn(session)) {
    return (
      <>
        <BackLink to="/chat">{t("Team chat")}</BackLink>
        <PageHeader title={t("Chat settings")} />
        <EmptyState icon="chat" title={t("Team chat is off")} action={<Link className="btn btn-primary" to="/apps/team_chat">{t("Install it from Apps")}</Link>}>{t("Install it to set up its channels and roles.")}</EmptyState>
      </>
    );
  }
  return (
    <>
      <BackLink to="/chat">{t("Team chat")}</BackLink>
      <PageHeader
        title={t("Chat settings")}
        lede={<T text="Who sees each channel goes by role, the same roles as <link>Settings → Roles</link>. Give someone a different role there." link={(inner) => <Link to="/settings?tab=roles">{inner}</Link>} />}
        actions={tab === "channels" && data.data ? <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>{t("Add a channel")}</Button> : undefined}
      />
      <div className={s.settingsTabs}>
        <FilterTabs
          label={t("Chat settings", { context: "tabs" })}
          value={tab}
          onChange={(next) => setParams(next === "channels" ? { tab: "channels" } : {}, { replace: true })}
          options={[{ value: "roles", label: t("Roles") }, { value: "channels", label: t("Channels") }]}
        />
      </div>
      {data.error && <ErrorState error={data.error} onRetry={() => data.refetch()} />}
      {data.isPending && (
        <Loading label={t("Loading chat settings")} className="stack">
          <SectionSkeleton rows={3} /><SectionSkeleton rows={5} />
        </Loading>
      )}
      {data.data && (tab === "roles" ? <RolesTab data={data.data} /> : <ChannelsTab data={data.data} adding={adding} onAdding={setAdding} />)}
      {data.data && tab === "channels" && <VoiceWordsSetting />}
    </>
  );
}

// ---------------------------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------------------------

type Access = { can_see: boolean; can_post: boolean; can_manage: boolean };
const NONE: Access = { can_see: false, can_post: false, can_manage: false };

function RolesTab({ data }: { data: SettingsData }) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const initial = useMemo(() => snapshot(data), [data]);
  const [draft, setDraft] = useState(initial);
  const [selected, setSelected] = useState(() => data.roles.find((r) => r.key === "crew_lead")?.key ?? data.roles[0]?.key ?? "owner");
  useEffect(() => setDraft(initial), [initial]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  // On a phone the roles are a row of chips that scrolls sideways: keep the picked one in sight (Crew lead starts off screen).
  const roleNav = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = roleNav.current;
    const on = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!nav || !on || nav.scrollWidth <= nav.clientWidth) return;
    const box = on.getBoundingClientRect();
    const view = nav.getBoundingClientRect();
    if (box.left < view.left || box.right > view.right) nav.scrollLeft += box.left - view.left - 16;
  }, [selected]);

  // The bar stays a moment after saving, its button saying so, then leaves. A failure is a toast.
  const save = useMutation({
    mutationFn: () =>
      api.put("/chat/settings/roles", {
        settings: Object.entries(draft.settings).map(([key, v]) => ({ ...refFor(key, data.roles), ...v })),
        rules: Object.entries(draft.rules).map(([k, v]) => {
          const [channel_id, key] = k.split("|");
          return { channel_id, ...refFor(key, data.roles), ...v };
        }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: chatKeys.all(company.id) }),
  });

  const saved = useJustDone(save);
  const role = data.roles.find((r) => r.key === selected) ?? data.roles[0];
  const owner = role.key === "owner";
  const base = role.custom ? role.base_role : null;
  const baseRole = base ? data.roles.find((r) => r.key === base) : undefined;
  const baseLabel = base ? (baseRole ? roleName(baseRole) : base) : null;
  const setting = draft.settings[role.key] ?? (base ? draft.settings[base] : undefined) ?? DEFAULT_SETTING;
  const ownSetting = Boolean(draft.settings[role.key]);
  const access = (channel: string): { value: Access; inherited: boolean } => {
    if (owner) return { value: { can_see: true, can_post: true, can_manage: true }, inherited: false };
    const own = draft.rules[`${channel}|${role.key}`];
    if (own) return { value: own, inherited: false };
    if (base) return { value: draft.rules[`${channel}|${base}`] ?? NONE, inherited: true };
    return { value: NONE, inherited: false };
  };
  const setSetting = (patch: Partial<typeof DEFAULT_SETTING>) => setDraft((d) => ({ ...d, settings: { ...d.settings, [role.key]: { ...setting, ...patch } } }));
  const setAccess = (channel: string, what: keyof Access, on: boolean) => {
    const current = access(channel).value;
    let next = { ...current, [what]: on };
    if (what === "can_see" && !on) next = NONE;
    if (what !== "can_see" && on) next.can_see = true;
    setDraft((d) => ({ ...d, rules: { ...d.rules, [`${channel}|${role.key}`]: next } }));
  };
  const followBase = () =>
    setDraft((d) => ({
      settings: Object.fromEntries(Object.entries(d.settings).filter(([k]) => k !== role.key)),
      rules: Object.fromEntries(Object.entries(d.rules).filter(([k]) => !k.endsWith(`|${role.key}`))),
    }));
  const customised = role.custom && (ownSetting || Object.keys(draft.rules).some((k) => k.endsWith(`|${role.key}`)));
  const channels = data.channels.filter((c) => !c.archived);
  const sample = role.people[0]?.name ?? t("New teammate");
  const builtIn = data.roles.filter((r) => !r.custom);
  const custom = data.roles.filter((r) => r.custom);

  return (
    <div className={s.rolesLayout}>
      <nav ref={roleNav} aria-label={t("Roles")} className={s.roleNav}>
        <span className={s.roleNavLabel}>{t("Built-in roles")}</span>
        {builtIn.map((r) => <RoleButton key={r.key} role={r} color={(draft.settings[r.key] ?? DEFAULT_SETTING).color} on={r.key === role.key} onClick={() => setSelected(r.key)} />)}
        {custom.length > 0 && <span className={s.roleNavLabel}>{t("Custom roles")}</span>}
        {custom.map((r) => <RoleButton key={r.key} role={r} color={(draft.settings[r.key] ?? draft.settings[r.base_role] ?? DEFAULT_SETTING).color} on={r.key === role.key} onClick={() => setSelected(r.key)} />)}
        <Link to="/settings?tab=roles" className={s.roleNavLink}>{t("Add or change roles in Settings")}</Link>
      </nav>

      <div className={s.roleMain}>
        <div className={s.roleHead}>
          <span className={s.roleHeadDot} style={{ background: roleColor(setting.color) }} aria-hidden="true" />
          <div className="grow" style={{ minWidth: 200 }}>
            <h2 className={s.roleTitle}>{roleName(role)}</h2>
            <span className="muted small">{role.custom ? t("Custom role, at the {level} level", { level: baseLabel }) : owner ? t("Can see and do everything in chat") : t("Built-in role")}{role.description ? ` · ${role.description}` : ""}</span>
          </div>
          <span className="row" style={{ gap: 0 }}>
            {role.people.slice(0, 5).map((p, i) => (
              <span key={p.id} style={{ marginLeft: i ? -8 : 0, borderRadius: "50%", boxShadow: "0 0 0 2px var(--page)" }}><Avatar name={p.name} color={p.color} photo={p.photo} size={30} /></span>
            ))}
            <span className="muted small" style={{ marginLeft: 10 }}>{role.people.length ? t.plural(role.people.length, { one: "{count} person", other: "{count} people" }) : t("Nobody has this role yet")}</span>
          </span>
        </div>

        {customised && (
          <div className="callout callout-info">
            <Icon name="info" size={16} />
            <div className="grow"><span>{t("This role has its own chat rules.")}</span><span style={{ display: "block", fontWeight: 400 }}>{t("Without them it follows {name}.", { name: baseLabel })}</span></div>
            <Button size="sm" onClick={followBase}>{t("Follow {name}", { name: baseLabel })}</Button>
          </div>
        )}

        <Section title={t("How it looks in chat")} flush>
          <div className="stack-sm">
            <strong className={s.fieldLabel}>{t("Name color")}</strong>
            <span className="muted small">{t("Names and @mentions for this role use this color.")}</span>
            <div className={s.swatches}>
              {CHAT_COLORS.map((c) => (
                <button key={c.key} type="button" className="icon-btn" style={{ borderRadius: "50%" }} aria-label={t(c.label)} aria-pressed={setting.color === c.key} title={t(c.label)} onClick={() => setSetting({ color: c.key })}>
                  <span style={{ width: 28, height: 28, borderRadius: "50%", display: "grid", placeItems: "center", background: roleColor(c.key), color: "var(--page)", boxShadow: setting.color === c.key ? "0 0 0 2px var(--surface), 0 0 0 4px var(--ink)" : "inset 0 0 0 1px rgba(0,0,0,.08)" }}>
                    {setting.color === c.key && <Icon name="check" size={14} bold />}
                  </span>
                </button>
              ))}
            </div>
            <div className={`${s.msg} ${s.preview}`} data-head="">
              <span className={s.avatar} style={{ background: role.people[0]?.color || "var(--avatar)", cursor: "default" }} aria-hidden="true">{sample.split(/\s+/).map((w) => w[0]).slice(0, 2).join("")}</span>
              <div className={s.msgMain}>
                <div className={s.msgHead}>
                  <span className={s.name} style={{ color: roleColor(setting.color), cursor: "default" }}>{sample}</span>
                  <span className={s.role}>{roleName(role)}</span>
                  <span className={s.time}>{t("Today at 6:52 AM")}</span>
                </div>
                <p className={s.body}><T text="Truck 3 is loaded. <mention>@{role}</mention> bring water, it's a hot one." mention={(inner) => <span className={s.mention} data-role="" style={badgeStyle(setting.color)}>{inner}</span>} role={roleName(role)} /></p>
              </div>
            </div>
          </div>
          <div className={s.switches}>
          <SwitchRow label={t("Show separately in the member list")} hint={t("People with this role get their own group, like \"{role} · {count}\".", { role: roleName(role), count: role.people.length })} checked={setting.show_separately} onChange={(v) => setSetting({ show_separately: v })} />
          <SwitchRow label={t("Anyone can @mention this role")} hint={t("Typing @{role} notifies everyone who has it. When this is off, only owners, admins, the office and a channel's managers can.", { role: roleName(role) })} checked={setting.mentionable} onChange={(v) => setSetting({ mentionable: v })} />
          {!owner && <SwitchRow label={t("Crew channels: their own crew only")} hint={t("Someone on North crew sees North's channel but not the other crews'. Crews are set in Settings → Crews.")} checked={setting.own_crew_only} onChange={(v) => setSetting({ own_crew_only: v })} />}
          </div>
        </Section>

        <Section title={t("Channel access")} flush>
          <p className="muted small" style={{ margin: "0 0 4px" }}>{t("Manage lets someone pin messages, change the topic and remove other people's messages.")}</p>
          {owner && <div className="callout callout-info" style={{ margin: "8px 0 0" }}><Icon name="lock" size={16} /><div className="grow"><span>{t("Owners can see and do everything. This can't be changed.")}</span></div></div>}
          <div className="card table-scroll" style={{ overflowX: "auto" }}>
            <table className="table" style={{ minWidth: 520 }}>
              <thead>
                <tr><th scope="col">{t("Channel")}</th><th scope="col" style={{ textAlign: "center" }}>{t("Can see")}</th><th scope="col" style={{ textAlign: "center" }}>{t("Can post")}</th><th scope="col" style={{ textAlign: "center" }}>{t("Can manage")}</th></tr>
              </thead>
              <tbody>
                {channels.map((c) => {
                  const a = access(c.id);
                  const crew = c.crew_id ? data.crews.find((x) => x.id === c.crew_id)?.name : null;
                  return (
                    <tr key={c.id}>
                      <th scope="row" style={{ fontWeight: 600 }}>
                        <span className="row" style={{ gap: 8 }}>
                          <span className={s.hash}><ChannelIcon channel={c} size={14} /></span>
                          <span>
                            {channelName(c)}
                            {(crew && setting.own_crew_only) || a.inherited ? (
                              <span className="muted small" style={{ display: "block", fontWeight: 400 }}>
                                {[crew && setting.own_crew_only ? t("Only people on {crew}", { crew }) : null, a.inherited ? t("Same as {role}", { role: baseLabel }) : null].filter(Boolean).join(" · ")}
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </th>
                      {(["can_see", "can_post", "can_manage"] as const).map((what) => (
                        <td key={what} style={{ textAlign: "center" }}>
                          <input
                            type="checkbox"
                            checked={a.value[what]}
                            disabled={owner}
                            onChange={(e) => setAccess(c.id, what, e.target.checked)}
                            aria-label={what === "can_see" ? t("{role} can see {channel}", { role: roleName(role), channel: channelLabel(c) }) : what === "can_post" ? t("{role} can post in {channel}", { role: roleName(role), channel: channelLabel(c) }) : t("{role} can manage {channel}", { role: roleName(role), channel: channelLabel(c) })}
                            style={{ cursor: owner ? "not-allowed" : "pointer" }}
                          />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Section>

        {(dirty || saved) && (
          <div className={s.saveBar} role="status">
            <strong className="grow" style={{ minWidth: 180 }}>{dirty ? t("You have unsaved changes.") : t("Your changes are saved.")}</strong>
            {dirty && <Button variant="ghost" style={{ color: "var(--on-solid)" }} onClick={() => setDraft(initial)}>{t("Reset")}</Button>}
            <Button variant="primary" loading={save.isPending} done={saved} onClick={() => dirty && save.mutate()}>{t("Save changes")}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

function RoleButton({ role, color, on, onClick }: { role: SettingsRole; color: ChatColor; on: boolean; onClick: () => void }) {
  return (
    <button type="button" className={s.roleButton} aria-current={on || undefined} onClick={onClick}>
      <span className={s.roleDot} style={{ background: roleColor(color) }} aria-hidden="true" />
      <span className="grow">{roleName(role)}</span>
      <span className={s.roleCount}>{role.people.length}</span>
    </button>
  );
}

function SwitchRow({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={s.switchRow}>
      <span className="grow">
        <span className={s.fieldLabel}>{label}</span>
        <span className="muted small" style={{ display: "block" }}>{hint}</span>
      </span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** Settings and rules by key, so the page can compare what's changed and send it all back. */
function snapshot(data: SettingsData) {
  const settings: Record<string, typeof DEFAULT_SETTING> = {};
  for (const st of data.settings) settings[keyOf(st)] = { color: st.color, show_separately: st.show_separately, mentionable: st.mentionable, own_crew_only: st.own_crew_only };
  for (const r of data.roles) if (!r.custom && !settings[r.key]) settings[r.key] = { ...DEFAULT_SETTING };
  const rules: Record<string, Access> = {};
  for (const r of data.rules) rules[`${r.channel_id}|${keyOf(r)}`] = { can_see: r.can_see, can_post: r.can_post, can_manage: r.can_manage };
  return { settings, rules };
}

function refFor(key: string, roles: SettingsRole[]) {
  const role = roles.find((r) => r.key === key);
  return role?.custom ? { role: null, role_id: key } : { role: key, role_id: null };
}

// ---------------------------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------------------------

function ChannelsTab({ data, adding, onAdding: setAdding }: { data: SettingsData; adding: boolean; onAdding: (on: boolean) => void }) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<SettingsChannel | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: chatKeys.all(company.id) });
  const update = useMutation({
    mutationFn: ({ id, ...patch }: { id: string; name?: string; category?: string; topic?: string | null; position?: number; archived?: boolean }) => api.patch(`/chat/settings/channels/${id}`, patch),
    onSettled: refresh,
  });
  const active = data.channels.filter((c) => !c.archived);
  const archived = data.channels.filter((c) => c.archived);
  const categories = [...new Map(active.map((c) => [c.category, c])).keys()];

  // The channels in their new order, every changed place saved: a failure is a toast, as update's is,
  // and the list is read again however it went.
  const reorder = useMutation({
    mutationFn: (ordered: SettingsChannel[]) => Promise.all(ordered.map((c, n) => (c.position !== n * 10 ? api.patch(`/chat/settings/channels/${c.id}`, { position: n * 10 }) : null))),
    onSettled: refresh,
  });
  /** Move a channel one place up or down within its category. */
  const move = (channel: SettingsChannel, step: -1 | 1) => {
    const ordered = [...active].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    const i = ordered.findIndex((c) => c.id === channel.id);
    const j = i + step;
    if (j < 0 || j >= ordered.length) return;
    [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
    reorder.mutate(ordered);
  };

  return (
    <div className="stack">
      <p className={s.channelsNote}>{t("Who can see each channel is on the Roles tab.")}</p>
      <Section title={t("Direct messages")}>
        <DirectMessagesSwitch />
      </Section>
      {categories.map((cat) => {
        const list = active.filter((c) => c.category === cat).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
        return (
          <Section key={cat} title={starterWords(cat, t)} count={list.length}>
            <RelatedList>
              {list.map((c) => (
                <RelatedRow
                  key={c.id}
                  lead={<span className="rel-icon"><ChannelIcon channel={c} size={15} /></span>}
                  title={channelName(c)}
                  sub={[c.topic ? starterWords(c.topic, t) : t("No topic"), c.crew_id ? (data.crews.find((x) => x.id === c.crew_id)?.name ? t("{crew}'s channel", { crew: data.crews.find((x) => x.id === c.crew_id)!.name }) : t("a crew's channel")) : null]}
                  actions={
                    <Menu
                      label={t("Actions for {name}", { name: channelName(c) })}
                      title={channelName(c)}
                      align="end"
                      items={[
                        { label: t("Edit"), icon: "edit", kbd: "E", onSelect: () => setEditing(c) },
                        { label: t("Move", { context: "channel" }), icon: "sort", items: [
                          { label: t("Move up"), icon: "chevronUp", onSelect: () => move(c, -1) },
                          { label: t("Move down"), icon: "chevronDown", onSelect: () => move(c, 1) },
                        ] },
                        { separator: true },
                        { label: t("Archive"), icon: "archive", onSelect: () => update.mutate({ id: c.id, archived: true }) },
                      ]}
                    />
                  }
                />
              ))}
            </RelatedList>
          </Section>
        );
      })}
      {archived.length > 0 && (
        <Section title={t("Archived")} count={archived.length}>
          <p className="muted small" style={{ margin: "0 0 4px" }}>{t("Read-only, and only owners, admins and the channel's managers see them.")}</p>
          <RelatedList>
            {archived.map((c) => (
              <RelatedRow
                key={c.id}
                lead={<span className="rel-icon"><ChannelIcon channel={c} size={15} /></span>}
                title={channelName(c)}
                actions={<Button size="sm" icon="restore" loading={update.isPending && update.variables?.id === c.id} onClick={() => update.mutate({ id: c.id, archived: false })}>{t("Restore")}</Button>}
              />
            ))}
          </RelatedList>
        </Section>
      )}
      {data.channels.length === 0 && <EmptyState inline title={t("No channels yet")} action={<Button onClick={() => setAdding(true)}>{t("Add a channel")}</Button>} />}
      <AddChannel open={adding} onClose={() => setAdding(false)} crews={data.crews} categories={categories} onAdded={refresh} />
      <EditChannel channel={editing} onClose={() => setEditing(null)} categories={categories} onSaved={refresh} />
    </div>
  );
}

function AddChannel({ open, onClose, crews, categories, onAdded }: { open: boolean; onClose: () => void; crews: SettingsData["crews"]; categories: string[]; onAdded: () => void }) {
  const [name, setName] = useState("");
  const [preset, setPreset] = useState<ChannelPreset>("everyone");
  const [crew, setCrew] = useState("");
  const [category, setCategory] = useState("");
  const [topic, setTopic] = useState("");
  useEffect(() => {
    if (open) {
      setName("");
      setPreset("everyone");
      setCrew(crews[0]?.id ?? "");
      setCategory("");
      setTopic("");
    }
  }, [open, crews]);
  const add = useMutation({
    meta: { inline: true, success: t("Channel added") },
    mutationFn: () => api.post("/chat/settings/channels", { name, preset, category: category || undefined, topic: topic || undefined, crew_id: preset === "crew" ? crew || null : null }),
    onSuccess: () => {
      onAdded();
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) add.mutate();
  };
  return (
    <Dialog open={open} onClose={onClose} title={t("Add a channel")}>
      <form className="dialog-body stack" onSubmit={submit}>
        <Field label={t("Name")} hint={preset !== "announcement" && name.trim() ? t("It'll be #{slug}", { slug: channelSlug(name) }) : undefined}>
          <input className="input" value={name} maxLength={50} onChange={(e) => setName(e.target.value)} placeholder={preset === "announcement" ? t("Announcements") : t("equipment")} required autoFocus />
        </Field>
        <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="strong" style={{ marginBottom: 6 }}>{t("Who it's for")}</legend>
          {CHANNEL_PRESETS.map((p) => (
            <label key={p.key} className={`card-row choice-row${preset === p.key ? " picked" : ""}`} style={{ cursor: "pointer" }}>
              <input type="radio" name="preset" checked={preset === p.key} onChange={() => setPreset(p.key)} />
              <span className="grow"><strong style={{ display: "block" }}>{t(p.label)}</strong><span className="muted small">{t(p.hint)}</span></span>
            </label>
          ))}
        </fieldset>
        {preset === "crew" && (
          <Field label={t("Crew")}>
            {crews.length ? (
              <Select className="select" value={crew} onChange={(e) => setCrew(e.target.value)}>
                {crews.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            ) : (
              <span className="muted small"><T text="No crews yet. Add them in <link>Settings → Crews</link>; each new crew gets its own channel." link={(inner) => <Link to="/settings?tab=crews">{inner}</Link>} /></span>
            )}
          </Field>
        )}
        <Field label={t("Category")} optional hint={t("Channels are grouped by category in the list.")}>
          <input className="input" list="chat-categories" value={category} maxLength={40} onChange={(e) => setCategory(e.target.value)} placeholder={preset === "crew" ? t("Crews") : preset === "office" ? t("Office") : t("Company")} />
          <datalist id="chat-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
        </Field>
        <Field label={t("Topic")} optional>
          <input className="input" value={topic} maxLength={300} onChange={(e) => setTopic(e.target.value)} placeholder={t("What it's for")} />
        </Field>
        <FormError error={add.error} />
        <div className="form-actions">
          <FormChecks />
          <Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={add.isPending} disabled={preset === "crew" && !crew}>{t("Add channel")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function EditChannel({ channel, onClose, categories, onSaved }: { channel: SettingsChannel | null; onClose: () => void; categories: string[]; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [topic, setTopic] = useState("");
  useEffect(() => {
    if (channel) {
      setName(channel.name);
      setCategory(channel.category);
      setTopic(channel.topic ?? "");
    }
  }, [channel]);
  const save = useMutation({
    meta: { inline: true, success: t("Channel saved") },
    mutationFn: () => api.patch(`/chat/settings/channels/${channel!.id}`, { name, category: category.trim() || channel!.category, topic: topic.trim() || null }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  if (!channel) return null;
  const text = channel.kind !== "announcement";
  return (
    <Dialog open onClose={onClose} title={t("Edit {name}", { name: channelLabel(channel) })} size="sm">
      <form className="dialog-body stack" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("Name")} hint={text && name.trim() && channelSlug(name) !== name ? t("It'll be #{slug}", { slug: channelSlug(name) }) : undefined}>
          <input className="input" value={name} maxLength={50} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("Category")}>
          <input className="input" list="chat-categories-edit" value={category} maxLength={40} onChange={(e) => setCategory(e.target.value)} />
          <datalist id="chat-categories-edit">{categories.map((c) => <option key={c} value={c} />)}</datalist>
        </Field>
        <Field label={t("Topic")} optional>
          <textarea className="textarea" rows={3} value={topic} maxLength={300} onChange={(e) => setTopic(e.target.value)} />
        </Field>
        <FormError error={save.error} />
        <div className="form-actions">
          <Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{t("Save")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
