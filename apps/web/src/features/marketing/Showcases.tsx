/**
 * Marketing → Showcases: every job showcase, published first, with its link to copy or open, Post
 * to Facebook or Instagram (Marketing → Social's composer, with its photos and a caption carrying
 * the link), and Edit, Publish or Unpublish (ShowcaseDialog). Showcases are made from a finished
 * job's page, or a finished visit's (?job=…&visit=… opens a new one here).
 *
 * Laid out as the design canvas's Marketing-Showcases.dc.html: each showcase a card with its before
 * and after side by side (the photos marked so in its dialog; else its first two), one that came
 * down by itself first, then published, then drafts; under them recent finished jobs with photos and
 * no showcase yet, each a click from being one. A card opens its showcase; its buttons share it.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, cx } from "@/components/ui/Button";
import { confirm } from "@/components/ui/Confirm";
import { DetailColumns } from "@/components/ui/DetailPage";
import { Icon } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Section } from "@/components/ui/Section";
import { SectionSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { StatusPill } from "@/components/ui/StatusPill";
import { api, supabase, unwrap } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { formatDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import { t } from "@/lib/i18n";
import styles from "./Presence.module.css";
import tabs from "./Tabs.module.css";
import { ShowcaseDialog, showcaseLink, socialPostPath } from "./ShowcaseDialog";
import { takenDownWords } from "./showcaseWords";
import { useThumbs } from "./Thumbs";

type Open = { jobId: string; visitId?: string | null; showcaseId?: string | null };

/** How many recent finished jobs are looked at for photos, and how many of those are suggested. */
const READY_LOOKED_AT = 10;
const READY_SHOWN = 5;

export function Showcases() {
  const session = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<Open | null>(null);
  // Opened from a finished visit: a new showcase of its job, its photos first.
  useEffect(() => {
    const job = params.get("job");
    if (!job) return;
    setOpen({ jobId: job, visitId: params.get("visit") });
    setParams({ tab: "showcases" }, { replace: true });
  }, [params, setParams]);

  const list = useQuery({
    queryKey: ["showcases", session.company.id],
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("showcases")
          .select("id, job_id, visit_id, title, description, status, token, published_at, unpublished_reason, created_at, job:jobs(number, title), photos:showcase_photos(attachment_id, sort, use_marked, role)")
          .eq("company_id", session.company.id)
          .order("created_at", { ascending: false })
          .limit(200),
      ),
  });
  // Finished jobs with photos that could be shared, newest first, so making a showcase is a click from
  // here: the same photos the dialog offers (record_photos), for the few most recent jobs.
  const ready = useQuery({
    queryKey: ["showcase-ready", session.company.id],
    queryFn: async () => {
      const jobs = unwrap(
        await supabase()
          .from("jobs")
          .select("id, number, title, client:clients(display_name)")
          .eq("company_id", session.company.id)
          .in("status", ["requires_invoicing", "completed"])
          .order("updated_at", { ascending: false })
          .limit(READY_LOOKED_AT),
      );
      const counted = await Promise.all(
        jobs.map(async (j) => {
          const photos = ((unwrap(await supabase().rpc("record_photos", { p_company: session.company.id, p_job: j.id })) ?? []) as Array<{ id: string; can_share: boolean }>).filter((p) => p.can_share);
          return { ...j, photos: photos.length, first: photos[0]?.id ?? null };
        }),
      );
      return counted.filter((j) => j.photos > 0);
    },
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["showcases", session.company.id] });
    void queryClient.invalidateQueries({ queryKey: ["showcase-ready", session.company.id] });
  };
  const unpublish = useMutation({ meta: { success: t("Unpublished") }, mutationFn: (id: string) => api.post(`/showcases/${id}/unpublish`), onSuccess: refresh });
  const remove = useMutation({
    meta: { success: t("Showcase deleted") },
    mutationFn: async (s: { id: string; status: string }) => {
      if (s.status === "published") await api.post(`/showcases/${s.id}/unpublish`);
      unwrap(await supabase().from("showcases").delete().eq("id", s.id));
    },
    onSuccess: refresh,
  });

  type Row = NonNullable<typeof list.data>[number];
  const rows = list.data ?? [];
  // What needs a look first: one that came down by itself, then the live ones, then the rest.
  const takenDown = rows.filter((s) => takenDownWords(s));
  const published = rows.filter((s) => s.status === "published");
  const drafts = rows.filter((s) => s.status !== "published" && !takenDownWords(s));
  const made = new Set(rows.map((s) => s.job_id));
  const suggestions = (ready.data ?? []).filter((j) => !made.has(j.id)).slice(0, READY_SHOWN);
  const sorted = (s: Row) => [...(s.photos ?? [])].sort((a, b) => a.sort - b.sort);
  // Its before and after, as the dialog marked them; else its first two photos.
  const pair = (s: Row) => {
    const photos = sorted(s);
    const before = photos.find((p) => p.role === "before");
    const after = photos.find((p) => p.role === "after");
    return before && after ? [{ ...before, label: t("Before", { context: "photo" }) }, { ...after, label: t("After", { context: "photo" }) }] : photos.slice(0, 2).map((p) => ({ ...p, label: p.role === "before" ? t("Before", { context: "photo" }) : p.role === "after" ? t("After", { context: "photo" }) : null }));
  };
  const thumbs = useThumbs([
    ...rows.flatMap((s) => pair(s).map((p, i) => ({ key: `${s.id}:${i}`, attachmentId: p.attachment_id, marked: p.use_marked }))),
    ...suggestions.map((j) => ({ key: j.id, attachmentId: j.first })),
  ]).data ?? {};

  const card = (s: Row) => {
    const job = s.job as { number: number; title: string } | null;
    const photoIds = sorted(s).map((p) => p.attachment_id);
    const live = s.status === "published";
    const down = takenDownWords(s);
    const shown = pair(s);
    const view = () => setOpen({ jobId: s.job_id, showcaseId: s.id });
    return (
      <article key={s.id} className={tabs.show}>
        <button type="button" className={tabs.cover} aria-label={`${live ? t("View") : t("Edit")} ${s.title}`} onClick={view} />
        <div className={tabs.pair} data-one={shown.length < 2 || undefined}>
          {shown.length ? shown.map((p, i) => (
            <div key={p.attachment_id}>
              {thumbs[`${s.id}:${i}`] ? <img src={thumbs[`${s.id}:${i}`]} alt="" loading="lazy" /> : <Icon name="image" size={22} />}
              {p.label && <span className={tabs.photoLabel} data-side={i ? "after" : "before"}>{p.label}</span>}
            </div>
          )) : <div><Icon name="image" size={22} /></div>}
        </div>
        <div className={tabs.row}>
          <h3 className={cx(tabs.showTitle, tabs.grow)}>{s.title}</h3>
          {down ? <StatusPill label={t("Taken down")} tone="warning" /> : live ? <StatusPill label={t("Published")} tone="good" /> : <StatusPill label={s.status === "unpublished" ? t("Unpublished") : t("Draft")} tone="muted" />}
        </div>
        {/* It came down by itself: why, in place of what it's about, as on the bell, so nobody wonders where the page went. */}
        {down ? <p className={styles.downLine}>{down}</p> : (s.description.trim() || job?.title) && <p className={tabs.showWords}>{s.description.trim() || job?.title}</p>}
        <div className={tabs.showFoot}>
          <span className={tabs.grow}>
            {job && <Link className={cx(styles.metaLink, tabs.above)} to={`/jobs/${s.job_id}`}>{t("Job #{number}", { number: job.number })}</Link>}
            {job && " · "}
            {live && s.published_at
              ? t("published {when}", { when: formatDate(s.published_at) })
              : live
                ? t.plural(photoIds.length, { one: "{count} photo", other: "{count} photos" })
                : t("{photos} · only you can see it", { photos: t.plural(photoIds.length, { one: "{count} photo", other: "{count} photos" }) })}
          </span>
          <span className={cx(tabs.row, tabs.above)} style={{ gap: 8 }}>
            {live ? (
              <>
                <Button size="sm" icon="link" onClick={() => copyText(showcaseLink(s.token), t("Link copied"))}>{t("Copy link")}</Button>
                {photoIds.length > 0 && <Button size="sm" icon="share" onClick={() => navigate(socialPostPath(s, photoIds))}>{t("Post it")}</Button>}
              </>
            ) : (
              // Publishing checks its photos and asks about any not marked OK to share, so it happens in the dialog.
              <Button size="sm" variant="primary" onClick={view}>{s.status === "unpublished" ? t("Publish again") : t("Publish")}</Button>
            )}
            <Menu
              triggerClassName="btn btn-sm btn-ghost btn-icon"
              label={t("Actions for {title}", { title: s.title })}
              title={s.title}
              items={[
                { label: live ? t("View") : t("Edit"), icon: live ? "eye" : "edit", kbd: "E", onSelect: view },
                { label: t("Open page"), icon: "external", hidden: !live, onSelect: () => window.open(showcaseLink(s.token), "_blank", "noopener") },
                { separator: true },
                { label: t("Unpublish"), icon: "x", hidden: !live, onSelect: () => unpublish.mutate(s.id) },
                { label: t("Delete"), icon: "trash", danger: true, onSelect: async () => (await confirm({ title: t("Delete this showcase?"), body: live ? t("Its link stops working. The job's photos aren't touched.") : t("The job's photos aren't touched."), confirmLabel: t("Delete"), danger: true })) && remove.mutate(s) },
              ]}
            />
          </span>
        </div>
      </article>
    );
  };

  const suggestion = (j: (typeof suggestions)[number]) => (
    <div key={j.id} className={tabs.ready}>
      <button type="button" className={tabs.cover} aria-label={t("Make a showcase of {title}", { title: j.title })} onClick={() => setOpen({ jobId: j.id })} />
      <div className={tabs.readyPhoto}>{thumbs[j.id] ? <img src={thumbs[j.id]} alt="" loading="lazy" /> : <Icon name="image" size={20} />}</div>
      <b>{j.title}</b>
      <span>{[(j.client as { display_name: string } | null)?.display_name, j.number != null && t("Job #{number}", { number: j.number }), t.plural(j.photos, { one: "{count} photo", other: "{count} photos" })].filter(Boolean).join(" · ")}</span>
      <Button size="sm" className={tabs.above} onClick={() => setOpen({ jobId: j.id })}>{t("Make a showcase")}</Button>
    </div>
  );

  return (
    <div className={cx("m-grouped", styles.tab)}>
      <DetailColumns>
        <p className={tabs.lead}>
          {t("A finished job's before and after, with a few lines about the work, on a page you can share. Make one from a job below, a finished job's menu or a finished visit. Clients' names and addresses never show on it.")}
        </p>
        {list.isPending ? <SectionSkeleton rows={3} /> : list.error ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !rows.length && !suggestions.length ? (
          <EmptyState icon="image" title={t("No showcases yet")} action={<Link className="btn" to="/jobs">{t("Go to jobs")}</Link>}>{t("Finished jobs with photos show up here, ready to make into one.")}</EmptyState>
        ) : (
          <>
            {takenDown.length > 0 && <Section title={t("Taken down")} count={takenDown.length}><div className={tabs.shows}>{takenDown.map(card)}</div></Section>}
            {published.length + drafts.length > 0 && <Section title={t("Your showcases")} count={published.length + drafts.length}><div className={tabs.shows}>{[...published, ...drafts].map(card)}</div></Section>}
            {suggestions.length > 0 && (
              <Section title={t("Finished jobs with photos")} count={suggestions.length}>
                <div className={tabs.readies}>{suggestions.map(suggestion)}</div>
              </Section>
            )}
            <p className={tabs.note}>{t("Posting one to Facebook or Instagram shares the photos as taken, without the lines drawn on them.")}</p>
          </>
        )}
      </DetailColumns>
      {open && <ShowcaseDialog key={open.showcaseId ?? open.jobId} jobId={open.jobId} visitId={open.visitId} showcaseId={open.showcaseId} onClose={() => { setOpen(null); refresh(); }} />}
    </div>
  );
}
