/**
 * The Publish sheet for a website project. It always asks first, says in plain terms what publishing
 * means (pages, automatic data refreshes, versions kept, where it is hosted), then stays open through
 * queued → live/failed. Versions and the site's own domain live here too, because they are part of the
 * same decision rather than another settings screen.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { andList } from "@crewtavo/core/andList";
import { Button, Spinner } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Icon } from "@/components/ui/Icon";
import { api } from "@/lib/api";
import { downloadBlob } from "@/lib/csv";
import { inMyLanguage } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { toast } from "@/lib/toast";
import styles from "./board.module.css";
import { activePublish, livePublish, type WebsitePublish, type WebsiteState } from "./websiteData";
import { ConnectRailway, RailwayTokenForm } from "../settings/WebAddressSettings";

function publishFor(state: WebsiteState | undefined, versionId: string): WebsitePublish | null {
  return state?.publishes.find((publish) => publish.version_id === versionId) ?? null;
}

function stateWords(publish: WebsitePublish | null) {
  if (!publish) return t("Not published");
  if (publish.state === "live") return t("Live");
  if (publish.state === "queued" || publish.state === "going") return t("Going out");
  if (publish.state === "failed") return t("Failed");
  return t("Replaced");
}

async function saveBlob(blob: Blob | null, fallback: string) {
  if (!blob) throw new Error(t("The zip couldn't be made. Try again."));
  downloadBlob(fallback, blob);
}

export function PublishWebsiteDialog({ projectId, state, pageNames, open, onClose }: { projectId: string; state: WebsiteState | undefined; pageNames: string[]; open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [domainDraft, setDomainDraft] = useState("");
  const [domainOpen, setDomainOpen] = useState(false);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["assistant-website", projectId] });
  const publish = useMutation({
    mutationFn: () => api.post<{ publish: WebsitePublish }>(`/assistant/websites/${projectId}/publish`, {}),
    onSuccess: refresh,
    onError: (error) => toast.error(error instanceof Error ? error.message : t("The publish couldn't start. Try again.")),
  });
  const rollback = useMutation({
    mutationFn: (versionId: string) => api.post(`/assistant/websites/${projectId}/versions/${versionId}/publish`, {}),
    onSuccess: refresh,
    onError: (error) => toast.error(error instanceof Error ? error.message : t("That version couldn't be published. Try again.")),
  });
  const zipCurrent = useMutation({
    mutationFn: async () => {
      const blob = await api.download(`/assistant/websites/${projectId}/zip`, {});
      downloadBlob(`${state?.project.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "website"}.zip`, blob);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : t("The zip couldn't be made. Try again.")),
  });
  const zipVersion = useMutation({
    mutationFn: async (version: { id: string; version: number }) => {
      const blob = await api.blob(`/assistant/websites/${projectId}/versions/${version.id}/download`);
      await saveBlob(blob, `${state?.project.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "website"}-v${version.version}.zip`);
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : t("The zip couldn't be made. Try again.")),
  });
  const domainSave = useMutation({
    mutationFn: (domain: string) => api.post(`/assistant/websites/${projectId}/domain`, { domain }),
    onSuccess: () => {
      setDomainDraft("");
      refresh();
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : t("That address couldn't be set up. Try again.")),
  });

  const active = activePublish(state);
  const live = livePublish(state);
  const newestFailed = state?.publishes.find((row) => row.state === "failed") ?? null;
  const failedNewest = newestFailed && (!live || Date.parse(newestFailed.created_at) >= Date.parse(live.created_at)) ? newestFailed : null;
  const domain = state?.site?.custom_domain_status === "done" && state.site.custom_domain ? state.site.custom_domain : state?.site?.railway_domain;
  const publishName = domain ?? state?.project.title ?? t("this website");
  const versions = state?.versions ?? [];
  const pageCount = pageNames.length;
  const working = publish.isPending || rollback.isPending || Boolean(active);
  const canRailway = state?.railway.connected === true;
  const pageList = andList(pageNames.slice(0, 4), t);

  const facts = (
    <div className={styles.publishFacts}>
      <div><Icon name="fileText" size={17} /><span>{pageCount ? t.plural(pageCount, { one: "{count} page: {names}", other: "{count} pages: {names}" }, { count: pageCount, names: pageList }) : t("No pages yet")}</span></div>
      <div><Icon name="refresh" size={17} /><span>{t("Updates itself when you change prices, reviews or service areas")}</span></div>
      <div><Icon name="tag" size={17} /><span>{t("Prices show only for price list items marked Book online")}</span></div>
      <div><Icon name="office" size={17} /><span>{t("Search engines are told your business name, phone and service areas, never your street address or email")}</span></div>
      <div><Icon name="undo" size={17} /><span>{t("This version is kept, so you can go back to it")}</span></div>
      <div><Icon name="cloud" size={17} /><span>{canRailway ? t("Hosted free on your Railway account") : t("Without Railway, download the files as a zip for any host")}</span></div>
      <div>
        <Icon name="globe" size={17} />
        <span>{domain ? <>{domain} <em className={styles.connectedPill}>{state?.site?.custom_domain_status === "done" || state?.site?.railway_domain ? t("Connected") : t("Waiting")}</em></> : canRailway ? t("It starts on its own Railway address") : t("No web address yet")}</span>
      </div>
    </div>
  );

  return (
    <Dialog open={open} onClose={onClose} title={active ? t("Publishing {name}", { name: publishName }) : t("Publish {name}?", { name: publishName })} size="md">
      <div className={styles.publishSheet}>
        <div className={styles.needsOk}><Icon name="alertCircle" size={14} />{t("Needs your OK")}</div>

        {active ? (
          <div className={styles.publishProgress}>
            <Spinner size={26} />
            <div>
              <h3>{t("Going out")}</h3>
              <p>{t("A publish is a build, so it isn't instant. This sheet can stay open or be closed; the bell will still be there.")}</p>
            </div>
          </div>
        ) : failedNewest ? (
          <div className={styles.publishFailed}>
            <Icon name="alert" size={20} />
            <div>
              <h3>{failedNewest.automatic ? t("The website couldn't update itself") : t("The publish didn't go out")}</h3>
              <p>{failedNewest.error ? inMyLanguage(failedNewest.error) : t("Railway didn't say why.")}{live ? ` ${t("The live website is still up.")}` : ""}</p>
              {failedNewest.logs_url && <p><a href={failedNewest.logs_url} target="_blank" rel="noreferrer">{t("Open Railway's logs")}</a></p>}
            </div>
          </div>
        ) : live && !publish.isSuccess ? (
          <div className={styles.publishLive}>
            <Icon name="check" size={19} bold />
            <div>
              <h3>{t("The website is live")}</h3>
              <p>{live.url ? <a href={live.url} target="_blank" rel="noreferrer">{live.url.replace(/^https:\/\//, "")}</a> : domain}</p>
            </div>
          </div>
        ) : null}

        {publish.isSuccess && live?.id === publish.data.publish.id ? (
          <div className={styles.publishLive}>
            <Icon name="check" size={19} bold />
            <div>
              <h3>{t("The website is live")}</h3>
              <p>{live.url ? <a href={live.url} target="_blank" rel="noreferrer">{live.url.replace(/^https:\/\//, "")}</a> : domain}</p>
            </div>
          </div>
        ) : null}

        {facts}

        {!canRailway && state?.railway.on_railway && !state.railway.can_connect && (
          <section className={styles.connectRailway}>
            <h3>{t("Railway isn't connected yet")}</h3>
            <p>{t("An owner or admin connects Railway once, in Settings → Hosting. Ask one to, and the website can be published here after that. Until then, the download below works on any host.")}</p>
          </section>
        )}

        {!canRailway && state?.railway.on_railway && state.railway.can_connect && (
          <section className={styles.connectRailway}>
            <h3>{t("Connect Railway to publish")}</h3>
            <p>{t("The website goes out free on your own Railway project, beside Crewtavo. Connect once; publishing and its automatic updates use that access after this.")}</p>
            {state.railway.oauth ? (
              <>
                <ConnectRailway returnTo="settings" returnPath={`/assistant/boards/${projectId}`} projectName={state.railway.projectName} label={t("Log in with Railway")} />
                <details className={styles.tokenDetails}>
                  <summary>{t("Can't log in with Railway?")}</summary>
                  <RailwayTokenForm tokensUrl={state.railway.tokensUrl} intro={t("With a project token, Crewtavo publishes the website on your Railway project and keeps it updated.")} />
                </details>
              </>
            ) : (
              <RailwayTokenForm tokensUrl={state.railway.tokensUrl} intro={t("With a project token, Crewtavo publishes the website on your Railway project and keeps it updated.")} />
            )}
          </section>
        )}

        <div className={styles.publishActions}>
          {canRailway ? (
            <Button variant="primary" block loading={publish.isPending || Boolean(active)} disabled={working || !pageCount} onClick={() => publish.mutate()}>{live ? t("Publish the current files") : t("Publish")}</Button>
          ) : (
            <Button variant="primary" block icon="download" loading={zipCurrent.isPending} disabled={!pageCount} onClick={() => zipCurrent.mutate()}>{t("Download the website as a zip")}</Button>
          )}
          {!canRailway && !state?.railway.on_railway && <p className={styles.publishHint}>{t("This Crewtavo isn't on Railway, so the zip is how the website goes out. Put those files on any static host.")}</p>}
          {!pageCount && <p className={styles.publishHint}>{t("The website needs at least one page before it can go out.")}</p>}
          <Button block onClick={onClose}>{active ? t("Close") : t("Not now")}</Button>
        </div>

        {state?.site?.railway_service_id && (
          <section className={styles.domainSection}>
            <button type="button" className={styles.versionsToggle} onClick={() => setDomainOpen((openNow) => !openNow)}>
              <Icon name="globe" size={15} />
              <span>{t("Website address")}</span>
              <Icon name={domainOpen ? "chevronUp" : "chevronDown"} size={14} />
            </button>
            {domainOpen && (
              <div className={styles.domainBox}>
                <p>{state.site.custom_domain ? t("The website answers at {domain}.", { domain: state.site.custom_domain }) : t("Add your own address, or keep the Railway one.")}</p>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    const domainToSave = domainDraft.trim() || state.site?.custom_domain || "";
                    if (domainToSave) domainSave.mutate(domainToSave);
                  }}
                >
                  <input value={domainDraft} onChange={(event) => setDomainDraft(event.target.value)} placeholder={state.site?.custom_domain ?? "www.example.com"} />
                  <Button variant="primary" type="submit" loading={domainSave.isPending}>{state.site?.custom_domain ? t("Check it") : t("Add it")}</Button>
                </form>
                {state.site.custom_domain_status && state.site.custom_domain_status !== "done" && <p className={styles.publishHint}>{t("Waiting for DNS or its certificate. Add these records at your domain name provider, then check again.")}</p>}
                {state.site.domain_records?.length ? (
                  <div className={styles.dnsTable}>
                    {state.site.domain_records.map((record, index) => (
                      <div key={`${record.type}-${record.host}-${index}`} data-ok={record.ok || undefined}>
                        <strong>{record.type}</strong><span>{record.host}</span><code>{record.value}</code><em>{record.ok ? t("Done") : t("Needed")}</em>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            )}
          </section>
        )}

        {versions.length > 0 && (
          <section className={styles.versionsSection}>
            <h3>{t("Published versions")}</h3>
            <div className={styles.versionList}>
              {versions.map((version) => {
                const row = publishFor(state, version.id);
                const isLive = row?.state === "live" && state?.site?.live_publish_id === row.id;
                return (
                  <div key={version.id} className={styles.versionRow}>
                    <div>
                      <strong>{t("Version {version}", { version: version.version })}</strong>
                      <span>{formatDateTime(version.created_at)} · {stateWords(row)}{row?.automatic ? ` · ${t("records refresh")}` : ""}{isLive ? ` · ${t("current")}` : ""}</span>
                    </div>
                    <div>
                      <button type="button" onClick={() => zipVersion.mutate({ id: version.id, version: version.version })} disabled={zipVersion.isPending}>{t("Zip")}</button>
                      {canRailway && <button type="button" onClick={() => rollback.mutate(version.id)} disabled={working || isLive}>{t("Go back")}</button>}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}
