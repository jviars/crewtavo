/**
 * The files Tavo made in an answer, as cards under it: the kind's icon, the name, what it holds
 * ("Spreadsheet · 3 sheets · 64 clients"), Open and Download, and a menu for Save to Drive and
 * Attach to a record. A spreadsheet opens beside the chat in the Sheet screen, a Word document or
 * PDF in the app's own file viewer, and slides one under another (SlidesDialog.tsx). A picture made
 * with AI shows whole, says what it is, and has no Attach to a record.
 *
 * The file is in the person's own chat folder, which only they read: Download and the copy into
 * Drive fetch its bytes with a signed URL of their own.
 */
import { lazy, Suspense, useState } from "react";
import { useOpenScreen } from "./boardLinks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Menu } from "@/components/ui/Menu";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { FileViewer } from "@/features/files/FileViewer";
import { viewerFile } from "@/features/chat/ChatFiles";
import { refreshFiles } from "@/features/drive/data";
import { t } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { supabase, unwrap } from "@/lib/api";
import { useFileLinks } from "./data";
import { copyIntoDrive, fetchMade, madeFileInside, madeFileKind, savesToDrive, type MadeFile } from "./madeFile";
import styles from "./assistant.module.css";

const SlidesDialog = lazy(() => import("./SlidesDialog"));

export type { MadeFile };

const KIND_ICON: Record<string, IconName> = { spreadsheet: "fileXls", document: "fileDoc", pdf: "filePdf", picture: "image", slides: "filePpt" };

/** A record a made file can attach to, as the search finds it. */
type Found = { kind: "property" | "request" | "quote" | "job"; id: string; title: string; subtitle: string };
const ATTACH_KINDS = new Set(["property", "request", "quote", "job"]);
const RECORD_SLOT: Record<Found["kind"], "property_id" | "request_id" | "quote_id" | "job_id"> = { property: "property_id", request: "request_id", quote: "quote_id", job: "job_id" };

export function MadeFiles({ answer, chatId }: { answer: { files?: MadeFile[]; state: string }; chatId?: string | null }) {
  const files = (answer.files ?? []).filter((f) => f.kind);
  if (!files.length || answer.state === "working") return null;
  return (
    <ul className={styles.madeFiles}>
      {files.map((file) => (
        <MadeCard key={file.path} file={file} chatId={chatId} />
      ))}
    </ul>
  );
}

function MadeCard({ file, chatId }: { file: MadeFile; chatId?: string | null }) {
  const session = useSession();
  const { company } = session;
  const queryClient = useQueryClient();
  const openScreen = useOpenScreen();
  const [viewing, setViewing] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = file.name;

  const open = () => {
    if (file.kind === "spreadsheet") {
      openScreen(`/assistant/sheet?path=${encodeURIComponent(file.path)}&name=${encodeURIComponent(name)}${chatId ? `&chat=${chatId}` : ""}`);
      return;
    }
    setViewing(true);
  };

  const download = async () => {
    try {
      setBusy(true);
      const blob = await fetchMade(file);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("That file couldn't be downloaded. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const saveToDrive = async () => {
    try {
      setBusy(true);
      await copyIntoDrive(company.id, file, {});
      refreshFiles(queryClient);
      toast.success(t("Saved to Drive"), { description: t("It's in Company files.") });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("That didn't work. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const inside = madeFileInside(file);
  return (
    <li className={styles.madeFile} data-kind={file.kind}>
      {file.kind === "picture" && <MadePicture file={file} onOpen={open} />}
      <button type="button" className={styles.madeFileMain} onClick={open} aria-label={t("Open {name}", { name })}>
        <span className={styles.madeFileIcon} aria-hidden="true">
          <Icon name={KIND_ICON[file.kind ?? "pdf"] ?? "filePdf"} size={22} />
        </span>
        <span className={styles.madeFileText}>
          <span className={styles.madeFileName}>{name}</span>
          <span className={styles.madeFileMeta}>
            <span className={styles.madeFileKind}>{madeFileKind(file)}{inside && " · "}</span>
            {inside}
          </span>
        </span>
      </button>
      <span className={styles.madeFileActs}>
        <button type="button" className={styles.madeFileOpen} data-opens onClick={open}>
          {t("Open")}
        </button>
        <button type="button" className={styles.iconButton} onClick={download} disabled={busy} aria-label={t("Download {name}", { name })} title={t("Download")}>
          <Icon name="download" size={16} />
        </button>
        <Menu
          label={t("More for {name}", { name })}
          triggerClassName={styles.iconButton}
          items={[
            ...(savesToDrive(session) ? [{ label: t("Save to Drive"), icon: "folderMove" as const, onSelect: saveToDrive, disabled: busy }] : []),
            // Not a picture: on a job or a quote it would pass for a photo of the work.
            ...(file.kind === "picture" ? [] : [{ label: t("Attach to a record"), icon: "paperclip" as const, onSelect: () => setAttaching(true), disabled: busy }]),
          ]}
        />
      </span>
      {viewing && file.deck && (
        <Suspense fallback={null}>
          <SlidesDialog deck={file.deck} name={name} onClose={() => setViewing(false)} onDownload={download} />
        </Suspense>
      )}
      {viewing && !file.deck && <FileViewer file={viewerFile(file, company.id)} canEdit={false} onClose={() => setViewing(false)} />}
      {attaching && <AttachDialog file={file} onClose={() => setAttaching(false)} />}
    </li>
  );
}

/** The picture itself over its card's line, in the shape it was made in; pressing it opens it whole. */
function MadePicture({ file, onOpen }: { file: MadeFile; onOpen: () => void }) {
  const url = useFileLinks([file])[file.path];
  return (
    <button type="button" className={styles.madePicture} style={{ aspectRatio: `${file.width || 1} / ${file.height || 1}` }} onClick={onOpen} tabIndex={-1} aria-hidden="true">
      {url && <img src={url} alt="" loading="lazy" />}
    </button>
  );
}

/** Where the file goes: a property, request, quote or job found by name, and it's copied there in Drive. */
function AttachDialog({ file, onClose }: { file: MadeFile; onClose: () => void }) {
  const { company } = useSession();
  const queryClient = useQueryClient();
  const [term, setTerm] = useState("");
  const [busy, setBusy] = useState(false);
  const results = useQuery({
    queryKey: ["assistant", company.id, "attach-search", term],
    enabled: term.trim().length >= 2,
    meta: { silent: true },
    queryFn: async () => {
      const rows = unwrap(await supabase().rpc("global_search", { p_company_id: company.id, p_query: term.trim(), p_limit: 6 }));
      return rows
        .filter((r) => ATTACH_KINDS.has(r.kind))
        .map((r): Found => ({ kind: r.kind as Found["kind"], id: r.id, title: r.title, subtitle: r.subtitle ?? "" }));
    },
  });

  const attach = async (found: Found) => {
    try {
      setBusy(true);
      await copyIntoDrive(company.id, file, { [RECORD_SLOT[found.kind]]: found.id });
      refreshFiles(queryClient);
      toast.success(t("Attached to {label}", { label: found.title }));
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("That didn't work. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={t("Attach {name} to a record", { name: file.name })} description={t("A copy goes into Drive on the record you pick.")}>
      <div className="dialog-body">
        <input className="input" type="search" value={term} onChange={(e) => setTerm(e.target.value)} placeholder={t("Search requests, quotes, jobs and properties")} aria-label={t("Search records")} autoFocus />
        {term.trim().length >= 2 && (
          <ul className={styles.attachResults}>
            {(results.data ?? []).map((found) => (
              <li key={`${found.kind}-${found.id}`}>
                <Button variant="ghost" disabled={busy} onClick={() => attach(found)}>
                  {[found.title, found.subtitle].filter(Boolean).join(" · ")}
                </Button>
              </li>
            ))}
            {results.data && !results.data.length && <li className={styles.attachEmpty}>{t("Nothing by that name.")}</li>}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
