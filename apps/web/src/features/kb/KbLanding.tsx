/**
 * The knowledge base's landing, under its search (KB-Landing, KB-Phone.dc.html). Pinned guides as
 * chips; then what the signed-in person still has to read (why each is on their list, who it's for,
 * how long it takes and its quiz) and their job's training; the categories as columns, each with its
 * first three guides; and what changed lately, with how many of the people a guide is for have read
 * the version it's on now. For the people who manage guides, a column beside it: how much required
 * reading the team has done, reviews coming due, and searches that found nothing. On a phone it's
 * one column of grouped lists: to read and training first, then pinned, categories and what changed.
 */
import { starterWords } from "@crewtavo/core/starterWords";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Face } from "@/components/ui/Avatar";
import { cx } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { personHue } from "@/components/ui/InboxList";
import { Menu, type MenuEntry } from "@/components/ui/Menu";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { supabase, unwrap } from "@/lib/api";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { useCompanyRoles } from "../settings/roles";
import { GuideTile, type CategoryLook } from "./GuideCover";
import { NewGuideButton } from "./NewGuide";
import { loadSearchMisses, quizQuery, ROLE_LABELS, useCategories, useGuideWords, useSharedGuides, useSopIndex, useTeam, useTeamReads, useTraining, type SopIndexRow, type TeamMember } from "./kbData";
import { firstName, groupSearches, readingMinutes, readSet, readShare, readsOf, reviewsComing, shortDate, teamReads, topGuides, whyToRead, type GuideReads } from "./landing";
import s from "./kb.module.css";

/** What changed lately, for the office: everything, or only drafts or guides shared outside the team. */
type Recent = "all" | "drafts" | "shared";

/** Where the page is one column of grouped lists (the phone kit). */
const PHONE = "(max-width: 900px)";
/** How far back the side's searches that found nothing go. */
const MISS_DAYS = 30;
/** How many of a list the side shows before it points to Insights. */
const SIDE_ROWS = 5;
const NO_ACKS: Array<{ user_id: string; page_id: string; revision: number }> = [];

/** Whether the page is the phone kit's one column, following the window as it turns or resizes. */
export function usePhone() {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const change = () => setPhone(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return phone;
}

export function KbLanding({ editor, lookOf, nameOf, badge, menu, onArrange, categoryHref, find }: {
  /** Can manage guides (useIsEditor): the side column, the filters and the row menus. */
  editor: boolean;
  lookOf: (categoryId: string | null) => CategoryLook | null;
  nameOf: (categoryId: string | null) => string | null;
  badge: (p: SopIndexRow) => ReactNode;
  menu: (p: SopIndexRow) => MenuEntry[];
  onArrange: () => void;
  categoryHref: (categoryId: string) => string;
  /** Guide ids for some words (guideFinder): a search that finds something now isn't listed as finding nothing. */
  find: (term: string) => string[];
}) {
  const session = useSession();
  const { company } = session;
  const phone = usePhone();
  const queryClient = useQueryClient();
  const categories = useCategories();
  const index = useSopIndex();
  const training = useTraining();
  const shared = useSharedGuides();
  const roles = useCompanyRoles();
  const team = useTeam();
  const [recent, setRecent] = useState<Recent>("all");

  const pages = useMemo(() => index.data?.pages ?? [], [index.data]);
  const isRead = index.data?.isRead ?? (() => false);
  const lastRead = index.data?.lastRead ?? (() => null);
  // What's yours: required guides not read in the version they're on now, and your job's training.
  const mine = index.data?.toRead ?? [];
  const myTraining = (training?.get(session.roleId ?? "") ?? []).flatMap((id) => pages.filter((p) => p.id === id));
  const required = new Set(mine.map((p) => p.id));
  const toReadAll = [...mine, ...myTraining.filter((p) => !isRead(p) && !required.has(p.id))];
  const pinned = pages.filter((p) => p.pinned_at).sort((a, b) => a.pinned_at!.localeCompare(b.pinned_at!));

  // How long each of yours takes, and its quiz.
  const words = useGuideWords(mine.map((p) => p.id));
  const quizzes = useQueries({ queries: mine.map((p) => quizQuery<unknown>(company.id, p.id)) });
  const minutes = (p: SopIndexRow) => (words.data ? readingMinutes(words.data.get(p.id) ?? "") : null);
  const quizSize = (i: number) => quizzes[i]?.data?.length ?? 0;
  const totalMinutes = words.data ? mine.reduce((n, p) => n + (minutes(p) ?? 0), 0) : null;

  // Who has read what: every guide someone has to read (required, or in a job's training).
  const trained = useMemo(() => new Set([...(training?.values() ?? [])].flat()), [training]);
  const mustIds = pages.filter((p) => p.status === "published" && (p.required || trained.has(p.id))).map((p) => p.id);
  const acks = useTeamReads(mustIds, training !== undefined);
  // Nothing anyone has to read: no reads to wait for.
  const ackRows = mustIds.length === 0 ? NO_ACKS : acks.data;
  const acksPending = training === undefined || (mustIds.length > 0 && acks.isPending);
  const members = team.data;
  const done = useMemo(() => readSet(ackRows ?? NO_ACKS), [ackRows]);
  const readsReady = Boolean(members && ackRows && training);
  const readsFor = (p: SopIndexRow): GuideReads | null => (readsReady && p.status === "published" && (p.required || trained.has(p.id)) ? readsOf(p, members!, done, training) : null);
  const teamTotals = useMemo(() => (readsReady ? teamReads(pages, members!, ackRows!, training) : null), [readsReady, pages, members, ackRows, training]);

  const person = (id: string | null): TeamMember | undefined => members?.find((m) => m.user_id === id);
  const forWhom = (p: SopIndexRow) => {
    const names = [...(roles.data ?? []).filter((r) => p.audience_roles?.includes(r.id)).map((r) => r.name), ...(p.audience ?? []).map((r) => ROLE_LABELS[r] ?? r)];
    if (!p.audience?.length && !p.audience_roles?.length) return t("Required for everyone");
    return names.length ? t("Required for {roles}", { roles: names.join(", ") }) : t("Required for your role");
  };
  // Why it's on your list: new, or changed since the version you read.
  const why = (p: SopIndexRow, short = false) => {
    const w = whyToRead(p, lastRead(p));
    const date = shortDate(p.revised_at);
    if (w.kind === "new") return t("New {date}", { date });
    if (short || w.read === null) return t("Changed {date}", { date });
    return w.last ? t("Changed {date}, you read the last version", { date }) : t("Changed {date}, you read version {number}", { date, number: w.read });
  };

  // For the office: reviews coming due, and searches that found nothing lately.
  const now = new Date();
  const reviews = reviewsComing(pages, now);
  const misses = useQuery({
    queryKey: ["kb", company.id, "landing", "misses"],
    enabled: editor,
    queryFn: () => loadSearchMisses(company.id, new Date(Date.now() - MISS_DAYS * 86_400_000).toISOString()),
  });
  const searches = useMemo(() => groupSearches(misses.data ?? []).filter((x) => find(x.said).length === 0), [misses.data, find]);
  const reviewed = useMutation({
    meta: { success: t("Marked as reviewed") },
    mutationFn: async (id: string) => unwrap(await supabase().from("sop_pages").update({ reviewed_at: new Date().toISOString() }).eq("id", id)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["kb", company.id] }),
  });

  const sideLoading = team.isPending || acksPending || index.isPending || misses.isPending;
  const showRequired = Boolean(team.error || acks.error || (teamTotals && teamTotals.guides.length > 0));
  const side = editor && (sideLoading || showRequired || reviews.length > 0 || searches.length > 0 || Boolean(misses.error));

  const countFor = (id: string | null) => pages.filter((p) => p.category_id === id).length;
  const uncategorized = countFor(null);
  const todoIn = (id: string | null) => toReadAll.filter((p) => p.category_id === id).length;
  const columns = [
    ...(categories.data ?? []).map((c) => ({ id: c.id, name: c.name, cover: c.cover_path, look: lookOf(c.id) })),
    ...(uncategorized > 0 ? [{ id: "none", name: t("Uncategorized"), cover: null, look: null }] : []),
  ];
  const guideCount = (n: number) => t.plural(n, { one: "{count} guide", other: "{count} guides" });
  const counts = (id: string | null) => (
    <>
      {index.data ? guideCount(countFor(id)) : <Skeleton width={50} height={10} />}
      {todoIn(id) > 0 && <> · <em className={s.todo}>{t("{count} to read", { count: todoIn(id) })}</em></>}
    </>
  );

  // What changed lately: the five newest versions, or for the office every draft or guide shared outside the team.
  const drafts = pages.filter((p) => p.status === "draft");
  const outside = pages.filter((p) => shared.has(p.id));
  const changed = (recent === "drafts" ? drafts : recent === "shared" ? outside : pages).slice().sort((a, b) => b.revised_at.localeCompare(a.revised_at)).slice(0, recent === "all" ? 5 : 30);

  const toRead = mine.length > 0 && (
    <Part title={t("To read")} count={mine.length} aside={!phone && totalMinutes !== null && <span className={s.quietNote}>{t.plural(totalMinutes, { one: "about {count} minute", other: "about {count} minutes" })}</span>}>
      <ul className={phone ? s.plist : s.list} role="list">
        {mine.map((p, i) => {
          const min = minutes(p);
          const quiz = quizSize(i);
          return (
            <li key={p.id}>
              <Link to={`/kb/${p.id}`} className={phone ? s.prow : s.readRow}>
                <GuideTile path={p.cover_path} look={lookOf(p.category_id)} className={s.tileLg} />
                {phone ? (
                  <>
                    <span className={s.rowText}>
                      <b>{p.title}</b>
                      <span>{[why(p, true), min !== null && t("{count} min", { count: min }), quiz > 0 && t("quiz")].filter(Boolean).join(" · ")}</span>
                    </span>
                    <Icon name="chevronRight" size={18} />
                  </>
                ) : (
                  <>
                    <span className={s.rowText}><b>{p.title}</b><span>{why(p)} · {forWhom(p)}</span></span>
                    <span className={s.readMeta}>
                      {min !== null && t("{count} min", { count: min })}
                      {quiz > 0 && <> · <span className={s.quizSize}><Icon name="checklist" size={14} />{t.plural(quiz, { one: "{count} question", other: "{count} questions" })}</span></>}
                    </span>
                    <span className="btn btn-sm" aria-hidden="true">{t("Read", { context: "verb" })}</span>
                  </>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </Part>
  );

  // Your job's training: how far you are, and the guides still to read.
  const jobGuide = myTraining[0];
  const trainingRead = myTraining.filter(isRead).length;
  const left = myTraining.filter((p) => !isRead(p));
  const trainingPart = jobGuide && (
    <Part title={t("Your training")} count={starterWords(session.roleName, t)} countIsWords>
      <div className={s.train}>
        <div className={s.trainFigure}><b>{t("{done} of {count}", { done: trainingRead, count: myTraining.length })}</b><span>{t.plural(myTraining.length, { one: "guide read", other: "guides read" })}</span></div>
        {myTraining.length <= 16 ? (
          <span className={s.segments} aria-hidden="true">{myTraining.map((p, i) => <i key={p.id} data-on={i < trainingRead || undefined} />)}</span>
        ) : (
          <span className={s.readLine} aria-hidden="true"><b style={{ width: `${(trainingRead / myTraining.length) * 100}%` }} /></span>
        )}
        <ul className={s.trainLeft} role="list">
          {(left.length ? left.slice(0, SIDE_ROWS) : [jobGuide]).map((p) => (
            <li key={p.id}><Link to={`/kb/${p.id}`}>{p.id === jobGuide.id ? t("Your job description") : p.title}<Icon name="chevronRight" size={16} /></Link></li>
          ))}
          {left.length > SIDE_ROWS && <li><Link to={`/kb/${jobGuide.id}`} className={s.quietLink}>{t("{count} more", { count: left.length - SIDE_ROWS })}<Icon name="chevronRight" size={16} /></Link></li>}
        </ul>
      </div>
    </Part>
  );

  const pins = (where: "top" | "list") =>
    pinned.length > 0 && (
      <nav className={where === "top" ? s.pins : s.pinList} aria-label={t("Pinned")}>
        {where === "top" && <span className={s.pinsLabel}><Icon name="pushpin" size={15} />{t("Pinned")}</span>}
        {pinned.map((p) => <Link key={p.id} to={`/kb/${p.id}`} className={s.pin}>{where === "list" && <Icon name="pushpin" size={15} />}{p.title}</Link>)}
      </nav>
    );

  const categoryPart = (
    <Part title={t("Categories")} count={categories.data?.length || undefined} aside={editor && !phone && (categories.data?.length ?? 0) > 1 && <button type="button" className={s.headLink} onClick={onArrange}>{t("Arrange")}</button>}>
      {categories.error ? (
        <ErrorState compact error={categories.error} onRetry={() => categories.refetch()} />
      ) : categories.isPending ? (
        <Loading label={t("Loading categories")}><div className={s.cats}>{[0, 1, 2].map((i) => <span key={i} className={s.cat}><Skeleton width="60%" height={14} /><Skeleton width="80%" /><Skeleton width="70%" /><Skeleton width="75%" /></span>)}</div></Loading>
      ) : columns.length === 0 ? (
        <EmptyState icon="book" title={t("Your knowledge base is empty")} action={editor && <NewGuideButton label={t("Write a guide")} primary={false} />} />
      ) : phone ? (
        <ul className={s.plist} role="list">
          {columns.map((c) => (
            <li key={c.id}>
              <Link to={categoryHref(c.id)} className={s.prow}>
                <GuideTile path={c.cover} look={c.look} className={s.tileLg} />
                <span className={s.rowText}><b>{c.name}</b><span>{counts(c.id === "none" ? null : c.id)}</span></span>
                <Icon name="chevronRight" size={18} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className={s.cats}>
          {columns.map((c) => {
            const id = c.id === "none" ? null : c.id;
            const top = topGuides(pages, id);
            const all = countFor(id);
            return (
              <div key={c.id} className={s.cat}>
                <Link to={categoryHref(c.id)} className={s.catHead}>
                  <GuideTile path={c.cover} look={c.look} className={s.tileMd} />
                  <span className={s.catName}><b>{c.name}</b><span>{counts(id)}</span></span>
                </Link>
                {top.length > 0 ? (
                  <ul className={s.catTop} role="list">{top.map((p) => <li key={p.id}><Link to={`/kb/${p.id}`}>{p.title}</Link></li>)}</ul>
                ) : (
                  <p className={s.catNone}>{index.isPending ? <Skeleton width="70%" /> : t("No guides here yet")}</p>
                )}
                {all > 0 && <Link to={categoryHref(c.id)} className={s.catAll} aria-label={t("All guides in {category}", { category: c.name })}>{t("All {count}", { count: all, context: "guides" })}<Icon name="chevronRight" size={14} /></Link>}
              </div>
            );
          })}
        </div>
      )}
    </Part>
  );

  const filter = editor && !phone && (drafts.length > 0 || outside.length > 0) && (
    <div className={s.chips} role="group" aria-label={t("Show")}>
      {([["all", t("All"), null], ["drafts", t("Drafts"), drafts.length], ["shared", t("Shared"), outside.length]] as const).map(([value, label, count]) =>
        count === 0 ? null : (
          <button key={value} type="button" className={s.chip} aria-pressed={recent === value} onClick={() => setRecent(value)}>
            {label}{count !== null && <span>{count}</span>}
          </button>
        ),
      )}
    </div>
  );
  const readCell = (p: SopIndexRow) => {
    if (p.status !== "published") return null;
    if (!p.required && !trained.has(p.id)) return <span className={s.quiet}>{t("Not required")}</span>;
    if (acks.error || team.error) return null;
    const r = readsFor(p);
    if (!r) return <Skeleton width={90} height={10} />;
    if (r.of === 0) return <span className={s.quiet}>{t("No one has to read it")}</span>;
    return (
      <span className={s.readOf}>
        <span className={s.readLine} data-done={r.read === r.of || undefined} aria-hidden="true"><b style={{ width: `${(r.read / r.of) * 100}%` }} /></span>
        <b>{t("{done} of {count}", { done: r.read, count: r.of })}</b>
      </span>
    );
  };
  const changeWords = (p: SopIndexRow) => {
    const name = firstName(person(p.updated_by)?.profile?.full_name);
    if (p.revision <= 1) return name ? t("Written by {name}", { name }) : t("First version");
    return name ? t("Version {number} by {name}", { number: p.revision, name }) : t("Version {number}", { number: p.revision });
  };
  const changedPart = pages.length > 0 && (
    <Part title={t("Recently changed")} aside={filter}>
      {phone ? (
        <ul className={s.plist} role="list">
          {changed.map((p) => (
            <li key={p.id}>
              <Link to={`/kb/${p.id}`} className={s.prow}>
                <GuideTile path={p.cover_path} look={lookOf(p.category_id)} className={s.tileLg} />
                <span className={s.rowText}><b>{p.title}</b><span>{p.status === "draft" ? `${t("Draft")} · ` : ""}{p.revision <= 1 ? t("New {date}", { date: shortDate(p.revised_at) }) : t("Changed {date}", { date: shortDate(p.revised_at) })}</span></span>
                <Icon name="chevronRight" size={18} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <table className={s.changed}>
          <thead>
            <tr>
              <th scope="col">{t("Guide")}</th>
              <th scope="col">{t("Change", { context: "noun" })}</th>
              <th scope="col">{t("Read it", { context: "people" })}</th>
              <th scope="col" className={s.end}>{t("When")}</th>
              {editor && <th scope="col" className={s.menuCol}><span className="sr-only">{t("Actions")}</span></th>}
            </tr>
          </thead>
          <tbody>
            {changed.map((p) => {
              const who = person(p.updated_by);
              const name = who?.profile?.full_name;
              return (
                <tr key={p.id}>
                  <td>
                    <span className={s.guideCell}>
                      <GuideTile path={p.cover_path} look={lookOf(p.category_id)} className={s.tileMd} />
                      <span className={s.guideWords}>
                        <span className={s.changedTitle}><Link to={`/kb/${p.id}`}>{p.title}</Link>{badge(p)}</span>
                        <small>{nameOf(p.category_id) ?? t("Uncategorized")}</small>
                      </span>
                    </span>
                  </td>
                  <td>
                    <span className={s.by}>
                      {name && <span className={cx("avatar", s.byFace)} style={{ background: personHue(name) }}><Face name={name} photo={who?.profile?.avatar_url} /></span>}
                      {changeWords(p)}
                    </span>
                  </td>
                  <td>{readCell(p)}</td>
                  <td className={cx(s.end, s.quiet)}>{shortDate(p.revised_at)}</td>
                  {editor && <td className={s.menuCol}><Menu items={menu(p)} label={t("More actions for {title}", { title: p.title })} title={p.title} triggerClassName={cx("btn btn-sm btn-icon", s.rowMenu)} /></td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {changed.length === 0 && <p className={s.quiet}>{recent === "drafts" ? t("No drafts") : t("Nothing shared outside the team")}</p>}
    </Part>
  );

  const sideParts = editor && (
    <>
      {sideLoading ? (
        <Part title={t("Required reading")}><Loading label={t("Loading")}><div className="stack-sm"><Skeleton width={90} height={30} /><Skeleton width="90%" /><Skeleton width="80%" /><Skeleton width="85%" /></div></Loading></Part>
      ) : team.error || acks.error ? (
        <Part title={t("Required reading")}><ErrorState compact error={team.error ?? acks.error} onRetry={() => { void team.refetch(); void acks.refetch(); }} /></Part>
      ) : teamTotals && teamTotals.guides.length > 0 && (
        <Part title={t("Required reading")}>
          <div className={s.big}>
            <span className={s.bigValue}>{readShare(teamTotals.read, teamTotals.of)}%</span>
            <span className={s.bigNote}>
              {t("of the team has read the current version of each required guide.")}
              {teamTotals.of > teamTotals.read && <> {t.plural(teamTotals.of - teamTotals.read, { one: "{count} read to go.", other: "{count} reads to go." })}</>}
            </span>
          </div>
          <ul className={s.reqList} role="list">
            {teamTotals.guides.map((g) => (
              <li key={g.page.id}>
                <div className={s.reqTop}>
                  <Link to={`/kb/${g.page.id}`}>{g.page.title}</Link>
                  {g.read < g.of && <Link to={`/kb/${g.page.id}#rail-still`} className={s.whoLink} aria-label={t("Who hasn't read {title}", { title: g.page.title })}>{t("Who hasn't")}</Link>}
                  <b>{t("{done} of {count}", { done: g.read, count: g.of })}</b>
                </div>
                <span className={s.readLine} data-done={g.read === g.of || undefined} aria-hidden="true"><b style={{ width: `${(g.read / g.of) * 100}%` }} /></span>
              </li>
            ))}
          </ul>
        </Part>
      )}

      {reviews.length > 0 && (
        <Part title={t("Due for review")} count={reviews.length}>
          <ul className={s.mini} role="list">
            {reviews.slice(0, SIDE_ROWS).map(({ page: p, at, due }) => {
              const owner = person(p.owner_id)?.profile?.full_name;
              return (
                <li key={p.id}>
                  <span className={s.miniText}>
                    <Link to={`/kb/${p.id}`}>{p.title}</Link>
                    <span><em data-due={due || undefined}>{t("Due {date}", { date: shortDate(at) })}</em>{owner && <> · {owner}</>}</span>
                  </span>
                  <button type="button" className={s.miniAction} disabled={reviewed.isPending && reviewed.variables === p.id} aria-label={t("Mark {title} reviewed", { title: p.title })} onClick={() => reviewed.mutate(p.id)}>{t("Reviewed")}</button>
                </li>
              );
            })}
          </ul>
          {reviews.length > SIDE_ROWS && <Link to="/kb/insights" className={s.moreLink}>{t("{count} more in Insights", { count: reviews.length - SIDE_ROWS })}</Link>}
        </Part>
      )}

      {misses.error ? (
        <Part title={t("Searched for, not found")}><ErrorState compact error={misses.error} onRetry={() => misses.refetch()} /></Part>
      ) : searches.length > 0 && (
        <Part title={t("Searched for, not found")} aside={<span className={s.quietNote}>{t("Last 30 days")}</span>}>
          <ul className={s.mini} role="list">
            {searches.slice(0, SIDE_ROWS).map((x) => {
              const title = x.said[0]!.toUpperCase() + x.said.slice(1);
              return (
                <li key={x.said.toLowerCase()}>
                  <span className={s.miniText}>
                    <b>“{x.said}”</b>
                    <span>{t.plural(x.times, { one: "Once", other: "{count} times" })}</span>
                  </span>
                  <Link to={`/kb/new?${new URLSearchParams({ title })}`} className={s.miniAction} aria-label={t("Write a guide titled “{title}”", { title })}>{t("Write it")}</Link>
                </li>
              );
            })}
          </ul>
          {searches.length > SIDE_ROWS && <Link to="/kb/insights" className={s.moreLink}>{t("{count} more in Insights", { count: searches.length - SIDE_ROWS })}</Link>}
        </Part>
      )}
    </>
  );

  if (index.error) return <ErrorState error={index.error} onRetry={() => index.refetch()} />;
  if (phone) {
    return (
      <div className={s.landing}>
        {toRead}
        {trainingPart}
        {pinned.length > 0 && <Part title={t("Pinned")}>{pins("list")}</Part>}
        {categoryPart}
        {changedPart}
        {sideParts}
      </div>
    );
  }
  return (
    <div className={s.landing}>
      {pins("top")}
      <div className={cx(s.cols, side && s.colsSide)}>
        <div className={s.main}>
          {toRead}
          {trainingPart}
          {categoryPart}
          {changedPart}
        </div>
        {side && <aside className={s.side} aria-label={t("For the people who manage guides")}>{sideParts}</aside>}
      </div>
    </div>
  );
}

/** A part of the landing: its heading with a quiet count (or words) after it, something quiet on the right, then what's in it. */
function Part({ title, count, countIsWords, aside, children }: { title: ReactNode; count?: number | string | null; countIsWords?: boolean; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className={s.part} aria-labelledby={id}>
      <div className={s.head}>
        <h2 className={s.h2} id={id}>{title}</h2>
        {count !== undefined && count !== null && count !== "" && <span className={cx(s.count, countIsWords && s.countWords)}>{count}</span>}
        {aside && <div className={s.headAside}>{aside}</div>}
      </div>
      {children}
    </section>
  );
}
