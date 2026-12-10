/**
 * Settings → Zones and skills: where each crew works (zones drawn on the map or listed by zip code),
 * and what people and crews can do (skills), for the schedule's warnings and its suggested crews
 * (core dispatch.ts). What a service or a job needs is set on the service (Price list) and the job.
 * A zone's zip codes can also send its new requests to a salesperson (Sales areas). Office screen:
 * English, as Settings is.
 */
import { businessCountry } from "@crewtavo/core/countries";
import type { ZoneArea } from "@crewtavo/core/dispatch";
import { SALES } from "@crewtavo/core/roles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { Dialog } from "@/components/ui/Dialog";
import { Field, FormChecks, FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { Skeleton, SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { api, supabase, unwrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useDispatchOptions } from "../schedule/VisitDialog";
import { areaWords, parseZips } from "../settings/salesAreas";
import type { Member } from "../settings/TeamSettings";
import { refreshDispatch, useDispatchSetup, type Skill, type ZoneRow } from "./dispatchData";
import styles from "./dispatch.module.css";

const ZoneMap = lazy(() => import("./ZoneMap"));
const PALETTE = ["#3474d4", "#3b7d23", "#c9852a", "#d2445c", "#8b5cf6", "#0e7490", "#b45309", "#57534e"];

/** "46217, 46227 and 4 more". */
const someZips = (zips: readonly string[]) => (zips.length <= 3 ? zips.join(", ") : `${zips.slice(0, 3).join(", ")} and ${zips.length - 3} more`);
const listNames = (names: string[]) => (names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export function ZoneSettings() {
  const session = useSession();
  const queryClient = useQueryClient();
  const setup = useDispatchSetup(session.company.id);
  const options = useDispatchOptions();
  const [zone, setZone] = useState<ZoneRow | "new" | null>(null);
  const [skill, setSkill] = useState<Skill | "new" | null>(null);
  const [leads, setLeads] = useState<ZoneRow | null>(null);
  const [newSkill, setNewSkill] = useState("");
  const refresh = () => refreshDispatch(queryClient, session.company.id);

  const removeZone = useMutation({
    meta: { success: "Zone deleted" },
    mutationFn: async (id: string) => unwrap(await supabase().from("zones").delete().eq("id", id)),
    onSuccess: refresh,
  });
  const removeSkill = useMutation({
    meta: { success: "Skill deleted" },
    mutationFn: async (id: string) => unwrap(await supabase().from("skills").delete().eq("id", id)),
    onSuccess: refresh,
  });
  const addSkill = useMutation({
    meta: { inline: true },
    mutationFn: async () => unwrap(await supabase().from("skills").insert({ company_id: session.company.id, name: newSkill.trim() })),
    onSuccess: () => {
      setNewSkill("");
      refresh();
    },
  });

  if (setup.isPending || options.isPending) return <SectionSkeleton rows={4} />;
  if (setup.error) return <ErrorState error={setup.error} onRetry={() => setup.refetch()} />;
  const s = setup.data;
  const crews = options.data?.crews ?? [];
  const team = options.data?.team ?? [];
  const crewName = (id: string) => crews.find((c) => c.id === id)?.name;
  const personName = (id: string) => team.find((m) => m.user_id === id)?.profile?.full_name || null;
  const crewsIn = (zoneId: string) => [...s.crewZones].filter(([, zones]) => zones.includes(zoneId)).map(([crew]) => crewName(crew)).filter((n): n is string => Boolean(n));
  const whoHas = (skillId: string) => [
    ...[...s.memberSkills].filter(([, ids]) => ids.includes(skillId)).map(([user]) => personName(user)),
    ...[...s.crewSkills].filter(([, ids]) => ids.includes(skillId)).map(([crew]) => crewName(crew)),
  ].filter((n): n is string => Boolean(n));

  return (
    <>
      <Section level={3} title="Zones" count={s.zones.length || undefined} action={<button type="button" onClick={() => setZone("new")}><Icon name="plus" size={14} />Add zone</button>}>
        <p className="set-note">Draw where a crew works on the map, or list its zip codes. The schedule warns when a visit is outside its crew's zones, and suggests the crews whose zones it's in. A crew with no zone works anywhere.</p>
        {s.zones.length === 0 ? (
          <EmptyState inline title="No zones yet" action={<Button icon="plus" onClick={() => setZone("new")}>Add zone</Button>} />
        ) : (
          <ul className={styles.rows} role="list">
            {s.zones.map((z) => {
              const names = crewsIn(z.id);
              return (
                <li key={z.id} className={styles.row}>
                  <span className={styles.dot} style={{ background: z.color ?? undefined }} aria-hidden="true" />
                  <button type="button" className={`${styles.rowMain} ${styles.rowButton}`} onClick={() => setZone(z)}>
                    <span className={styles.rowTitle}>{z.name}</span>
                    <span className={styles.rowSub}>
                      {z.area && <span>Drawn on the map</span>}
                      {z.zips.length > 0 && <span>{someZips(z.zips)}</span>}
                      <span>{names.length ? listNames(names) : "No crew yet"}</span>
                    </span>
                  </button>
                  <Menu
                    title={z.name}
                    triggerClassName="btn btn-sm btn-ghost btn-icon"
                    items={[
                      { label: "Edit", icon: "edit", onSelect: () => setZone(z) },
                      { label: "Send its requests to a salesperson", icon: "user", hidden: !z.zips.length, onSelect: () => setLeads(z) },
                      { separator: true },
                      { label: "Delete zone", icon: "trash", danger: true, onSelect: async () => (await confirm({ title: `Delete ${z.name}?`, body: "Its crews stay as they are, with one zone fewer.", confirmLabel: "Delete", danger: true })) && removeZone.mutate(z.id) },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section level={3} title="Skills" count={s.skills.length || undefined}>
        <p className="set-note">What the work can need, like Irrigation, Tree climbing or a pesticide license. Say who has each here, and what a service needs on the Price list (or a job, on the job). The schedule warns when nobody on a visit has what it needs.</p>
        {s.skills.length > 0 && (
          <ul className={styles.rows} role="list">
            {s.skills.map((k) => {
              const names = whoHas(k.id);
              return (
                <li key={k.id} className={`${styles.row} ${styles.noDot}`}>
                  <button type="button" className={`${styles.rowMain} ${styles.rowButton}`} onClick={() => setSkill(k)}>
                    <span className={styles.rowTitle}>{k.name}</span>
                    <span className={styles.rowSub}><span>{names.length ? listNames(names) : "Nobody yet"}</span></span>
                  </button>
                  <Menu
                    title={k.name}
                    triggerClassName="btn btn-sm btn-ghost btn-icon"
                    items={[
                      { label: "Who has it", icon: "users", onSelect: () => setSkill(k) },
                      { separator: true },
                      { label: "Delete skill", icon: "trash", danger: true, onSelect: async () => (await confirm({ title: `Delete ${k.name}?`, body: "It comes off the people, crews, services and jobs that have it.", confirmLabel: "Delete", danger: true })) && removeSkill.mutate(k.id) },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        )}
        <form className={styles.addRow} onSubmit={(e: FormEvent) => { e.preventDefault(); if (newSkill.trim()) addSkill.mutate(); }}>
          <input className="input" value={newSkill} onChange={(e) => setNewSkill(e.target.value)} maxLength={60} placeholder="New skill, e.g. Irrigation" aria-label="New skill" />
          <Button type="submit" icon="plus" loading={addSkill.isPending} disabled={!newSkill.trim()}>Add skill</Button>
        </form>
        <FormError error={addSkill.error} />
      </Section>

      {zone && <ZoneDialog zone={zone === "new" ? null : zone} zones={s.zones} crews={crews} crewZones={s.crewZones} count={s.zones.length} onClose={() => setZone(null)} onSaved={refresh} />}
      {skill && <SkillDialog skill={skill === "new" ? null : skill} team={team} crews={crews} memberSkills={s.memberSkills} crewSkills={s.crewSkills} onClose={() => setSkill(null)} onSaved={refresh} />}
      {leads && <LeadsDialog zone={leads} onClose={() => setLeads(null)} />}
    </>
  );
}

/** A zone: its name and color, the crews that work it, its zip codes, and what's drawn. */
function ZoneDialog({ zone, zones, crews, crewZones, count, onClose, onSaved }: {
  zone: ZoneRow | null;
  zones: ZoneRow[];
  crews: Array<{ id: string; name: string }>;
  crewZones: Map<string, string[]>;
  count: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const session = useSession();
  const words = areaWords(businessCountry(session.company));
  const [name, setName] = useState(zone?.name ?? "");
  const [color, setColor] = useState(zone?.color ?? PALETTE[count % PALETTE.length]!);
  const [zips, setZips] = useState(zone?.zips.join(", ") ?? "");
  const [area, setArea] = useState<ZoneArea | null>(zone?.area ?? null);
  const [showMap, setShowMap] = useState(Boolean(zone?.area) || !zone);
  const had = zone ? [...crewZones].filter(([, ids]) => ids.includes(zone.id)).map(([crew]) => crew) : [];
  const [picked, setPicked] = useState<string[]>(had);
  const typed = parseZips(zips);
  const depot = (session.company.settings as { depot?: { lat?: number; lng?: number } | null } | null)?.depot;
  const save = useMutation({
    meta: { inline: true, success: zone ? "Zone saved" : "Zone added" },
    mutationFn: async () => {
      if (!name.trim()) throw new Error("Give the zone a name.");
      if (typed.bad.length) throw new Error(`${typed.bad.join(", ")} ${typed.bad.length === 1 ? `isn't a ${words.code}` : `aren't ${words.codes}`}.`);
      if (!area && !typed.zips.length) throw new Error(`Draw the zone on the map, or list its ${words.codes}.`);
      const row = { name: name.trim(), color, zips: typed.zips, area: area as never };
      const id = zone ? (unwrap(await supabase().from("zones").update(row).eq("id", zone.id)), zone.id) : unwrap(await supabase().from("zones").insert({ ...row, company_id: session.company.id }).select("id").single()).id;
      const add = picked.filter((c) => !had.includes(c));
      const drop = had.filter((c) => !picked.includes(c));
      if (drop.length) unwrap(await supabase().from("crew_zones").delete().eq("zone_id", id).in("crew_id", drop));
      if (add.length) unwrap(await supabase().from("crew_zones").insert(add.map((crew_id) => ({ company_id: session.company.id, crew_id, zone_id: id }))));
    },
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Dialog open onClose={onClose} title={zone ? `Edit ${zone.name}` : "Add zone"} size="lg">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <div className="form-grid">
          <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder="North side" /></Field>
          <Field label="Color"><input type="color" className="set-swatch" value={color} onChange={(e) => setColor(e.target.value)} style={{ background: color }} aria-label="Zone color" /></Field>
        </div>
        <div className="field">
          <span id="zone-crews">Crews that work it</span>
          {crews.length ? (
            <div className={styles.chips} role="group" aria-labelledby="zone-crews">
              {crews.map((c) => {
                const on = picked.includes(c.id);
                return <button key={c.id} type="button" className="tab" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((x) => x !== c.id) : [...picked, c.id])}>{c.name}{on && <Icon name="check" size={12} bold />}</button>;
              })}
            </div>
          ) : <span className="muted small">Add crews in Settings → Crews first.</span>}
        </div>
        <Field label={words.codes[0]!.toUpperCase() + words.codes.slice(1)} optional hint={`Whole ${words.codes}, or the start of one for a wider area, ${words.serviceExample}.`}>
          <textarea className="input" rows={2} value={zips} onChange={(e) => setZips(e.target.value)} placeholder={words.placeholder} />
        </Field>
        <div className="field">
          <div className="row-between wrap">
            <span>On the map</span>
            {!showMap && <Button size="sm" variant="ghost" icon="pen" onClick={() => setShowMap(true)}>Draw it on the map</Button>}
          </div>
          {showMap && (
            <Suspense fallback={<Skeleton height={340} radius={10} />}>
              <ZoneMap
                area={area}
                color={color}
                others={zones.filter((z) => z.id !== zone?.id)}
                center={depot?.lat != null && depot.lng != null ? { lat: depot.lat, lng: depot.lng } : null}
                onChange={setArea}
              />
            </Suspense>
          )}
          {!showMap && !area && <span className="muted small">Nothing drawn. A visit is in the zone when its {words.code} is listed above.</span>}
        </div>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{zone ? "Save zone" : "Add zone"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A skill: its name, and the people and crews who have it. */
function SkillDialog({ skill, team, crews, memberSkills, crewSkills, onClose, onSaved }: {
  skill: Skill | null;
  team: Array<{ user_id: string; profile?: { full_name?: string | null } | null }>;
  crews: Array<{ id: string; name: string }>;
  memberSkills: Map<string, string[]>;
  crewSkills: Map<string, string[]>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const session = useSession();
  const [name, setName] = useState(skill?.name ?? "");
  const hadPeople = skill ? [...memberSkills].filter(([, ids]) => ids.includes(skill.id)).map(([user]) => user) : [];
  const hadCrews = skill ? [...crewSkills].filter(([, ids]) => ids.includes(skill.id)).map(([crew]) => crew) : [];
  const [people, setPeople] = useState(hadPeople);
  const [crewIds, setCrewIds] = useState(hadCrews);
  const save = useMutation({
    meta: { inline: true, success: "Skill saved" },
    mutationFn: async () => {
      if (!name.trim()) throw new Error("Give the skill a name.");
      const db = supabase();
      const company_id = session.company.id;
      const id = skill ? (name.trim() !== skill.name && unwrap(await db.from("skills").update({ name: name.trim() }).eq("id", skill.id)), skill.id) : unwrap(await db.from("skills").insert({ company_id, name: name.trim() }).select("id").single()).id;
      const gone = hadPeople.filter((u) => !people.includes(u));
      const added = people.filter((u) => !hadPeople.includes(u));
      if (gone.length) unwrap(await db.from("member_skills").delete().eq("company_id", company_id).eq("skill_id", id).in("user_id", gone));
      if (added.length) unwrap(await db.from("member_skills").insert(added.map((user_id) => ({ company_id, user_id, skill_id: id }))));
      const goneCrews = hadCrews.filter((c) => !crewIds.includes(c));
      const addedCrews = crewIds.filter((c) => !hadCrews.includes(c));
      if (goneCrews.length) unwrap(await db.from("crew_skills").delete().eq("skill_id", id).in("crew_id", goneCrews));
      if (addedCrews.length) unwrap(await db.from("crew_skills").insert(addedCrews.map((crew_id) => ({ company_id, crew_id, skill_id: id }))));
    },
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  const chip = (on: boolean, label: string, flip: () => void, key: string) => (
    <button key={key} type="button" className="tab" aria-pressed={on} onClick={flip}>{label}{on && <Icon name="check" size={12} bold />}</button>
  );
  return (
    <Dialog open onClose={onClose} title={skill ? skill.name : "Add skill"}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required /></Field>
        <div className="field">
          <span id="skill-people">People who have it</span>
          <div className={styles.chips} role="group" aria-labelledby="skill-people">
            {team.map((m) => chip(people.includes(m.user_id), m.profile?.full_name || "Team member", () => setPeople(people.includes(m.user_id) ? people.filter((x) => x !== m.user_id) : [...people, m.user_id]), m.user_id))}
          </div>
        </div>
        <div className="field">
          <span id="skill-crews">Crews that have it as a whole</span>
          <span className="hint">For what comes with the crew rather than a person, like a bucket truck.</span>
          <div className={styles.chips} role="group" aria-labelledby="skill-crews">
            {crews.map((c) => chip(crewIds.includes(c.id), c.name, () => setCrewIds(crewIds.includes(c.id) ? crewIds.filter((x) => x !== c.id) : [...crewIds, c.id]), c.id))}
          </div>
        </div>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Sales areas from a zone: its zip codes go to a salesperson, so new requests there go to them (the
 * database's sales areas, 20261110000200_sales_areas.sql). A code someone else has stays theirs.
 */
function LeadsDialog({ zone, onClose }: { zone: ZoneRow; onClose: () => void }) {
  const session = useSession();
  const queryClient = useQueryClient();
  const data = useQuery({
    queryKey: ["sales-areas", session.company.id, "for-zone"],
    queryFn: async () => {
      const [areas, team] = await Promise.all([supabase().from("sales_areas").select("zip, user_id").eq("company_id", session.company.id), api.get<Member[]>("/team")]);
      return { areas: unwrap(areas), team: team.filter((m) => m.active && SALES.includes(m.role)) };
    },
  });
  const [userId, setUserId] = useState("");
  const taken = (data.data?.areas ?? []).filter((a) => zone.zips.includes(a.zip) && a.user_id !== userId);
  const save = useMutation({
    meta: { inline: true, success: "Sales area saved" },
    mutationFn: async () => {
      if (!userId) throw new Error("Pick who gets its requests.");
      const theirs = new Set((data.data?.areas ?? []).filter((a) => a.user_id === userId).map((a) => a.zip));
      const add = zone.zips.filter((z) => !theirs.has(z) && !taken.some((a) => a.zip === z));
      if (add.length) unwrap(await supabase().from("sales_areas").insert(add.map((zip) => ({ company_id: session.company.id, user_id: userId, zip }))));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sales-areas", session.company.id] });
      onClose();
    },
  });
  const nameOf = (id: string) => data.data?.team.find((m) => m.user_id === id)?.profile?.full_name || "someone else";
  return (
    <Dialog open onClose={onClose} title={`Requests in ${zone.name}`} description={`New requests from ${someZips(zone.zips)} go to the salesperson you pick, as in Settings → Sales areas.`}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {data.isPending ? <Skeleton height={38} radius={8} /> : (
          <Field label="Salesperson">
            <Select className="select" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">Pick someone</option>
              {(data.data?.team ?? []).map((m) => <option key={m.user_id} value={m.user_id}>{m.profile?.full_name || "Team member"}</option>)}
            </Select>
          </Field>
        )}
        {userId && taken.length > 0 && <p className="muted small">{taken.map((a) => `${a.zip} stays ${nameOf(a.user_id)}'s`).join("; ")}. Change it in Settings → Sales areas.</p>}
        <FormError error={save.error ?? data.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!userId}>Send them there</Button>
        </div>
      </form>
    </Dialog>
  );
}
