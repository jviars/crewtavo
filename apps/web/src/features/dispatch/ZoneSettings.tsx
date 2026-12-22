/**
 * Settings → Zones and skills: where each crew works (zones drawn on the map or listed by zip code),
 * and what people and crews can do (skills), for the schedule's warnings and its suggested crews
 * (core dispatch.ts). What a service or a job needs is set on the service (Price list) and the job.
 * A zone's zip codes can also send its new requests to a salesperson (Sales areas).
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
import { andList } from "@crewtavo/core/andList";
import { areaWords, parseZips } from "../settings/salesAreas";
import type { Member } from "../settings/TeamSettings";
import { refreshDispatch, useDispatchSetup, type Skill, type ZoneRow } from "./dispatchData";
import styles from "./dispatch.module.css";
import { t } from "@/lib/i18n";

const ZoneMap = lazy(() => import("./ZoneMap"));
const PALETTE = ["#3474d4", "#3b7d23", "#c9852a", "#d2445c", "#8b5cf6", "#0e7490", "#b45309", "#57534e"];

/** "46217, 46227 and 4 more". */
const someZips = (zips: readonly string[]) => (zips.length <= 3 ? zips.join(", ") : t("{first} and {count} more", { first: zips.slice(0, 3).join(", "), count: zips.length - 3 }));
const listNames = (names: string[]) => andList(names, t);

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
    meta: { success: t("Zone deleted") },
    mutationFn: async (id: string) => unwrap(await supabase().from("zones").delete().eq("id", id)),
    onSuccess: refresh,
  });
  const removeSkill = useMutation({
    meta: { success: t("Skill deleted") },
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
      <Section level={3} title={t("Zones")} count={s.zones.length || undefined} action={<button type="button" onClick={() => setZone("new")}><Icon name="plus" size={14} />{t("Add zone")}</button>}>
        <p className="set-note">{t("Draw where a crew works on the map, or list its zip codes. The schedule warns when a visit is outside its crew's zones, and suggests the crews whose zones it's in. A crew with no zone works anywhere.")}</p>
        {s.zones.length === 0 ? (
          <EmptyState inline title={t("No zones yet")} action={<Button icon="plus" onClick={() => setZone("new")}>{t("Add zone")}</Button>} />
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
                      {z.area && <span>{t("Drawn on the map")}</span>}
                      {z.zips.length > 0 && <span>{someZips(z.zips)}</span>}
                      <span>{names.length ? listNames(names) : t("No crew yet")}</span>
                    </span>
                  </button>
                  <Menu
                    title={z.name}
                    triggerClassName="btn btn-sm btn-ghost btn-icon"
                    items={[
                      { label: t("Edit"), icon: "edit", onSelect: () => setZone(z) },
                      { label: t("Send its requests to a salesperson"), icon: "user", hidden: !z.zips.length, onSelect: () => setLeads(z) },
                      { separator: true },
                      { label: t("Delete zone"), icon: "trash", danger: true, onSelect: async () => (await confirm({ title: t("Delete {name}?", { name: z.name }), body: t("Its crews stay as they are, with one zone fewer."), confirmLabel: t("Delete"), danger: true })) && removeZone.mutate(z.id) },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section level={3} title={t("Skills")} count={s.skills.length || undefined}>
        <p className="set-note">{t("What the work can need, like Irrigation, Tree climbing or a pesticide license. Say who has each here, and what a service needs on the Price list (or a job, on the job). The schedule warns when nobody on a visit has what it needs.")}</p>
        {s.skills.length > 0 && (
          <ul className={styles.rows} role="list">
            {s.skills.map((k) => {
              const names = whoHas(k.id);
              return (
                <li key={k.id} className={`${styles.row} ${styles.noDot}`}>
                  <button type="button" className={`${styles.rowMain} ${styles.rowButton}`} onClick={() => setSkill(k)}>
                    <span className={styles.rowTitle}>{k.name}</span>
                    <span className={styles.rowSub}><span>{names.length ? listNames(names) : t("Nobody yet")}</span></span>
                  </button>
                  <Menu
                    title={k.name}
                    triggerClassName="btn btn-sm btn-ghost btn-icon"
                    items={[
                      { label: t("Who has it"), icon: "users", onSelect: () => setSkill(k) },
                      { separator: true },
                      { label: t("Delete skill"), icon: "trash", danger: true, onSelect: async () => (await confirm({ title: t("Delete {name}?", { name: k.name }), body: t("It comes off the people, crews, services and jobs that have it."), confirmLabel: t("Delete"), danger: true })) && removeSkill.mutate(k.id) },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        )}
        <form className={styles.addRow} onSubmit={(e: FormEvent) => { e.preventDefault(); if (newSkill.trim()) addSkill.mutate(); }}>
          <input className="input" value={newSkill} onChange={(e) => setNewSkill(e.target.value)} maxLength={60} placeholder={t("New skill, e.g. Irrigation")} aria-label={t("New skill")} />
          <Button type="submit" icon="plus" loading={addSkill.isPending} disabled={!newSkill.trim()}>{t("Add skill")}</Button>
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
    meta: { inline: true, success: zone ? t("Zone saved") : t("Zone added") },
    mutationFn: async () => {
      if (!name.trim()) throw new Error(t("Give the zone a name."));
      if (typed.bad.length) throw new Error(typed.bad.length === 1 ? t("{bad} isn't a {code}.", { bad: typed.bad.join(", "), code: t(words.code) }) : t("{bad} aren't {codes}.", { bad: typed.bad.join(", "), codes: t(words.codes) }));
      if (!area && !typed.zips.length) throw new Error(t("Draw the zone on the map, or list its {codes}.", { codes: t(words.codes) }));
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
    <Dialog open onClose={onClose} title={zone ? t("Edit {name}", { name: zone.name }) : t("Add zone")} size="lg">
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <div className="form-grid">
          <Field label={t("Name")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder={t("North side")} /></Field>
          <Field label={t("Color")}><input type="color" className="set-swatch" value={color} onChange={(e) => setColor(e.target.value)} style={{ background: color }} aria-label={t("Zone color")} /></Field>
        </div>
        <div className="field">
          <span id="zone-crews">{t("Crews that work it")}</span>
          {crews.length ? (
            <div className={styles.chips} role="group" aria-labelledby="zone-crews">
              {crews.map((c) => {
                const on = picked.includes(c.id);
                return <button key={c.id} type="button" className="tab" aria-pressed={on} onClick={() => setPicked(on ? picked.filter((x) => x !== c.id) : [...picked, c.id])}>{c.name}{on && <Icon name="check" size={12} bold />}</button>;
              })}
            </div>
          ) : <span className="muted small">{t("Add crews in Settings → Crews first.")}</span>}
        </div>
        <Field label={t(words.codesLabel)} optional hint={t("Whole {codes}, or the start of one for a wider area, {example}.", { codes: t(words.codes), example: t(words.serviceExample) })}>
          <textarea className="textarea" rows={2} value={zips} onChange={(e) => setZips(e.target.value)} placeholder={t(words.placeholder)} />
        </Field>
        <div className="field">
          <div className="row-between wrap">
            <span>{t("On the map")}</span>
            {!showMap && <Button size="sm" variant="ghost" icon="pen" onClick={() => setShowMap(true)}>{t("Draw it on the map")}</Button>}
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
          {!showMap && !area && <span className="muted small">{t("Nothing drawn. A visit is in the zone when its {code} is listed above.", { code: t(words.code) })}</span>}
        </div>
        <FormError error={save.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending}>{zone ? t("Save zone") : t("Add zone")}</Button>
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
    meta: { inline: true, success: t("Skill saved") },
    mutationFn: async () => {
      if (!name.trim()) throw new Error(t("Give the skill a name."));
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
    <Dialog open onClose={onClose} title={skill ? skill.name : t("Add skill")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t("Name")}><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required /></Field>
        <div className="field">
          <span id="skill-people">{t("People who have it")}</span>
          <div className={styles.chips} role="group" aria-labelledby="skill-people">
            {team.map((m) => chip(people.includes(m.user_id), m.profile?.full_name || t("Team member"), () => setPeople(people.includes(m.user_id) ? people.filter((x) => x !== m.user_id) : [...people, m.user_id]), m.user_id))}
          </div>
        </div>
        <div className="field">
          <span id="skill-crews">{t("Crews that have it as a whole")}</span>
          <span className="hint">{t("For what comes with the crew rather than a person, like a bucket truck.")}</span>
          <div className={styles.chips} role="group" aria-labelledby="skill-crews">
            {crews.map((c) => chip(crewIds.includes(c.id), c.name, () => setCrewIds(crewIds.includes(c.id) ? crewIds.filter((x) => x !== c.id) : [...crewIds, c.id]), c.id))}
          </div>
        </div>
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
    meta: { inline: true, success: t("Sales area saved") },
    mutationFn: async () => {
      if (!userId) throw new Error(t("Pick who gets its requests."));
      const theirs = new Set((data.data?.areas ?? []).filter((a) => a.user_id === userId).map((a) => a.zip));
      const add = zone.zips.filter((z) => !theirs.has(z) && !taken.some((a) => a.zip === z));
      if (add.length) unwrap(await supabase().from("sales_areas").insert(add.map((zip) => ({ company_id: session.company.id, user_id: userId, zip }))));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sales-areas", session.company.id] });
      onClose();
    },
  });
  const nameOf = (id: string) => data.data?.team.find((m) => m.user_id === id)?.profile?.full_name || t("someone else");
  return (
    <Dialog open onClose={onClose} title={t("Requests in {zone}", { zone: zone.name })} description={t("New requests from {zips} go to the salesperson you pick, as in Settings → Sales areas.", { zips: someZips(zone.zips) })}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
        {data.isPending ? <Skeleton height={38} radius={8} /> : (
          <Field label={t("Salesperson")}>
            <Select className="select" value={userId} onChange={(e) => setUserId(e.target.value)}>
              <option value="">{t("Pick someone")}</option>
              {(data.data?.team ?? []).map((m) => <option key={m.user_id} value={m.user_id}>{m.profile?.full_name || t("Team member")}</option>)}
            </Select>
          </Field>
        )}
        {userId && taken.length > 0 && <p className="muted small">{t("{taken}. Change it in Settings → Sales areas.", { taken: taken.map((a) => t("{zip} stays {name}'s", { zip: a.zip, name: nameOf(a.user_id) })).join("; ") })}</p>}
        <FormError error={save.error ?? data.error} />
        <div className="form-actions">
          <FormChecks />
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!userId}>{t("Send them there")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
