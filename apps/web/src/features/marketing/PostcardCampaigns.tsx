/**
 * Marketing → Campaigns' postcards (PostcardPage): New postcard, and each campaign as a row on the
 * section's hairline with where it's at, test campaigns tagged as such (App-Marketing.dc.html).
 */
import { POSTCARD_SIZE_INFO, type PostcardSize } from "@crewtavo/core/postcards";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/Field";
import { InboxGroup, InboxList, InboxRow } from "@/components/ui/InboxList";
import { Section } from "@/components/ui/Section";
import { InboxSkeleton } from "@/components/ui/Skeleton";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { EntityStatus } from "@/components/ui/StatusPill";
import { supabase, unwrap } from "@/lib/api";
import { dateLocale, formatDate, timeAgo } from "@/lib/format";
import { useSession } from "@/lib/session";
import { PostcardsUsOnly } from "../apps/LobPanel";
import styles from "./Marketing.module.css";
import { Thumb, useThumbs } from "./Thumbs";
import { msg, t } from "@/lib/i18n";

/** A new postcard's message, to change. */
export const POSTCARD_STARTER = msg("Hi {{client.first_name}},\n\nOur schedule fills up fast this time of year. Book your visit today and we'll get you on the calendar.\n\n{{link}}\n\n{{company.name}}\n{{company.phone}}");

export function PostcardCampaigns() {
  const session = useSession();
  const navigate = useNavigate();
  const list = useQuery({
    queryKey: ["postcard-campaigns", session.company.id],
    refetchInterval: (q) => ((q.state.data as Array<{ status: string }> | undefined)?.some((c) => c.status === "sending") ? 5000 : false),
    queryFn: async () =>
      unwrap(
        await supabase()
          .from("postcard_campaigns")
          .select("id, name, size, status, mode, recipients_count, made_count, failed_count, finished_at, created_at, front_attachment_id, front_marked, front_path")
          .eq("company_id", session.company.id)
          .order("created_at", { ascending: false })
          .limit(200),
      ),
  });
  const create = useMutation({
    meta: { inline: true },
    mutationFn: async () =>
      unwrap(
        await supabase()
          .from("postcard_campaigns")
          .insert({ company_id: session.company.id, name: t("Postcard {date}", { date: new Date().toLocaleDateString(dateLocale(), { month: "short", day: "numeric" }) }), message: POSTCARD_STARTER, audience: { statuses: ["active"] } })
          .select("id")
          .single(),
      ),
    onSuccess: (row) => navigate(`/marketing/postcards/${row.id}`),
  });
  type Row = NonNullable<typeof list.data>[number];
  // Each row leads with its front picture, as a social post leads with its photo.
  const thumbs = useThumbs((list.data ?? []).map((c) => ({ key: c.id, attachmentId: c.front_attachment_id, marked: c.front_marked, path: c.front_path }))).data ?? {};
  const when = (c: Row) => {
    const live = c.mode === "live";
    // Its status says Draft beside it: the line says what size, and when it was started.
    if (c.status === "draft") {
      const size = POSTCARD_SIZE_INFO[c.size as PostcardSize]?.label;
      return t("{size} · Edited {when}", { size: size ? t(size) : c.size, when: timeAgo(c.created_at) });
    }
    if (c.status === "sending") {
      return live
        ? t("{made} of {total} mailed…", { made: c.made_count.toLocaleString("en-US"), total: c.recipients_count.toLocaleString("en-US") })
        : t("{made} of {total} made in test mode…", { made: c.made_count.toLocaleString("en-US"), total: c.recipients_count.toLocaleString("en-US") });
    }
    const count = c.made_count.toLocaleString("en-US");
    const mailed = t.plural(c.made_count, { one: "{count} mailed", other: "{count} mailed" }, { count, context: "postcards" });
    const made = t.plural(c.made_count, { one: "{count} made in test mode", other: "{count} made in test mode" }, { count });
    const failed = t.plural(c.failed_count, { one: "{count} failed", other: "{count} failed" }, { count: c.failed_count.toLocaleString("en-US"), context: "postcards" });
    const base = live
      ? c.failed_count ? t("{mailed}, {failed}", { mailed, failed }) : mailed
      : c.failed_count ? t("{made}, {failed}", { made, failed }) : made;
    return c.finished_at ? t("{base} · {when}", { base, when: formatDate(c.finished_at) }) : base;
  };
  return (
    <Section title={t("Postcards")} count={list.data?.length || undefined} flush action={<Button loading={create.isPending} onClick={() => create.mutate()}>{t("New postcard")}</Button>}>
      <PostcardsUsOnly />
      <FormError error={create.error} />
      {list.isPending ? (
        <InboxSkeleton rows={1} />
      ) : list.error ? (
        <ErrorState compact error={list.error} onRetry={() => list.refetch()} />
      ) : !list.data.length ? (
        <EmptyState inline title={t("No postcards yet")}>{t("Mail a postcard with one of your job photos to the clients you pick, printed and mailed by Lob")}</EmptyState>
      ) : (
        <InboxList label={t("Postcards")} inset className={styles.flat}>
          <InboxGroup>
            {list.data.map((c) => (
              <InboxRow
                key={c.id}
                to={`/marketing/postcards/${c.id}`}
                title={c.name}
                avatar={<Thumb url={thumbs[c.id]} icon="mailbox" />}
                badge={c.mode === "test" && c.status !== "draft" ? <span className="tag">{t("Test")}</span> : null}
                // Quiet under the name, as a one-off campaign's when is.
                meta={when(c)}
                aside={<EntityStatus kind="campaign" status={c.status} />}
              />
            ))}
          </InboxGroup>
        </InboxList>
      )}
    </Section>
  );
}
