/**
 * What the file cards and the Sheet screen both do with a file Tavo made: read its bytes from the
 * person's own chat folder (signed with their own session), and copy it into Drive where they chose.
 */
import { fileSize } from "@crewtavo/core/chatContent";
import type { ChatFile, ChatPartFile } from "@crewtavo/core/assistantChat";
import type { Deck } from "@crewtavo/core/slides";
import { signedUrls } from "@/lib/files";
import { t } from "@/lib/i18n";
import { uploadPlanFile, recordPlanFile, titleFromFileName } from "@/features/plans/plans";
import { featureOn } from "@/components/shell/nav";
import { seesDrive } from "@/features/drive/data";
import { supabase, unwrap } from "@/lib/api";
import type { Session } from "@/lib/session";

/** A made file as the answer carries it: the stored file plus what its card says and which way it opens. */
export interface MadeFile extends ChatFile {
  kind?: ChatPartFile["kind"];
  sheets?: string[];
  rows?: number;
  /** A picture's size, which keeps its place in the chat while it loads. */
  width?: number;
  height?: number;
  /** What's on a deck's slides, which its preview is drawn from. */
  deck?: Deck;
}

type Described = Pick<MadeFile, "kind" | "size" | "rows" | "sheets"> & Partial<MadeFile>;

/** What kind of file it is, in words. */
export const madeFileKind = (file: Described): string => (file.kind === "spreadsheet" ? t("Spreadsheet") : file.kind === "document" ? t("Document") : file.kind === "picture" ? t("Picture") : file.kind === "slides" ? t("PowerPoint") : t("PDF"));

/** What's in the file and how big it is. */
export function madeFileInside(file: Described): string {
  const bits: string[] = [];
  if (file.kind === "spreadsheet") {
    if (file.sheets?.length) bits.push(t.plural(file.sheets.length, { one: "{count} sheet", other: "{count} sheets" }));
    if (file.rows) bits.push(t.plural(file.rows, { one: "{count} row", other: "{count} rows" }));
  }
  // The first slide is made from the title, over the ones it was given.
  if (file.deck) bits.push(t.plural(file.deck.slides.length + 1, { one: "{count} slide", other: "{count} slides" }));
  // Said on every picture Tavo makes, so none is taken for a photo of real work.
  if (file.kind === "picture") bits.push(t("Made with AI"));
  const size = fileSize(file.size);
  if (size) bits.push(size);
  return bits.join(" · ");
}

/** The card's small line: what it is, then what's in it and how big it is. */
export const madeFileMeta = (file: Described): string => [madeFileKind(file), madeFileInside(file)].filter(Boolean).join(" · ");

/**
 * Whether an answer not read before has written this file over. Each finished answer is read once (into
 * `seen`); one still being written waits until it's done. With `before`, the answers are the ones the chat
 * already had when the screen opened, so they're only noted: the answer that made the file isn't news, and
 * opening it from its card mustn't say Tavo just changed it, or load it twice.
 */
export function writtenOver(
  answers: readonly { id: string; role: string; state: string; files?: unknown }[],
  path: string,
  seen: Set<string>,
  before = false,
): boolean {
  let fresh = false;
  for (const answer of answers) {
    if (answer.role !== "assistant" || answer.state === "working" || seen.has(answer.id)) continue;
    seen.add(answer.id);
    if (!before && (answer.files as MadeFile[] | undefined)?.some((f) => f.path === path)) fresh = true;
  }
  return fresh;
}

/** The bytes of a file in the person's own chat folder, signed with their own session. */
export async function fetchMade(file: MadeFile): Promise<Blob> {
  const urls = await signedUrls([file.path]);
  const url = urls[file.path];
  if (!url) throw new Error(t("That file isn't there any more."));
  const got = await fetch(url);
  if (!got.ok) throw new Error(t("That file couldn't be downloaded. Try again."));
  return got.blob();
}

/** Whether there's a Drive to save to: the company has it installed, and this person's role opens it. */
export const savesToDrive = (session: Session): boolean => seesDrive(session) && featureOn(session.company.settings, "drive");

/** A copy of the file as a Drive file row: on the record the person chose, or with none, in Company files, where only the office sees it. */
export async function copyIntoDrive(companyId: string, file: MadeFile, where: Partial<Record<"property_id" | "request_id" | "quote_id" | "job_id", string>>) {
  const onRecord = Object.keys(where).length > 0;
  // Asked for before anything is uploaded: a file has to be on a record or in a folder.
  const folder = onRecord ? null : unwrap(await supabase().rpc("drive_root", { p_company: companyId }));
  const blob = await fetchMade(file);
  const asFile = new File([blob], file.name, { type: file.type });
  const upload = uploadPlanFile(companyId, asFile, () => undefined);
  const path = await upload.promise;
  return unwrap(
    await recordPlanFile(
      {
        company_id: companyId,
        title: titleFromFileName(file.name),
        path,
        file_name: file.name,
        content_type: file.type,
        size_bytes: blob.size,
        folder_id: folder,
        crew_visible: onRecord,
        property_id: where.property_id ?? null,
        request_id: where.request_id ?? null,
        quote_id: where.quote_id ?? null,
        job_id: where.job_id ?? null,
      } as never,
      null,
    ),
  );
}

/** The file's bytes as a download on this device. */
export async function downloadMade(file: MadeFile) {
  const blob = await fetchMade(file);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.click();
  URL.revokeObjectURL(url);
}
