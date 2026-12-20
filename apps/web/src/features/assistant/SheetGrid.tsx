/**
 * The spreadsheet grid itself, loaded only when the Sheet screen opens (its four megabytes never
 * weigh the rest of the app down). Univer's free sheets do the grid, the formula bar and the sheet
 * tabs; formulas figure on a worker thread of their own (gridWorker.ts) so a heavy sheet never
 * holds the page. Reading the workbook in and out is the server's, as .xlsx — what crosses here is
 * the grid's own workbook JSON.
 *
 * The screen is told which cell or range is picked ("F4", "F4:G9") as it changes, and when an edit
 * lands so it can put it away. `save` hands the grid's whole workbook back, for writing out.
 */
import { useEffect, useRef } from "react";
import { createUniver, LocaleType, mergeLocales, type FUniver } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import sheetsEnglish from "@univerjs/preset-sheets-core/locales/en-US";
import sheetsSpanish from "@univerjs/preset-sheets-core/locales/es-ES";
import { getLocale } from "@/lib/i18n";
import type { IWorkbookData, IRange } from "@univerjs/core";
import "@univerjs/preset-sheets-core/lib/index.css";
import GridWorker from "./gridWorker?worker";

/** A range as people write it: "F4", or "F4:G9" for a block. */
export function rangeA1(range: IRange): string {
  const letter = (col: number) => {
    let out = "";
    let c = col;
    do {
      out = String.fromCharCode(65 + (c % 26)) + out;
      c = Math.floor(c / 26) - 1;
    } while (c >= 0);
    return out;
  };
  const first = `${letter(range.startColumn)}${range.startRow + 1}`;
  if (range.startRow === range.endRow && range.startColumn === range.endColumn) return first;
  return `${first}:${letter(range.endColumn)}${range.endRow + 1}`;
}

export interface GridHandle {
  /** The workbook as the grid has it now, for writing out as .xlsx. */
  save: () => Promise<IWorkbookData | null>;
}

export default function SheetGrid({
  book,
  onSelection,
  onEdit,
  handle,
}: {
  book: IWorkbookData;
  onSelection: (a1: string | null) => void;
  /** An edit landed in the grid: the screen puts it away after a pause. */
  onEdit: () => void;
  handle: React.MutableRefObject<GridHandle | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const univerRef = useRef<{ univerAPI: FUniver; dispose: () => void } | null>(null);
  // The latest of each, for the events the grid registered once.
  const selectionOf = useRef(onSelection);
  const editOf = useRef(onEdit);
  selectionOf.current = onSelection;
  editOf.current = onEdit;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // Each grid draws in an element of its own, and is put away a moment after React lets it go: the grid
    // runs its own React inside, which can't be taken down while React is still busy here. Taken down at
    // once in the same element, it wiped the next grid as it was drawn (as React does in development, which
    // starts each screen twice), and the sheet stayed blank.
    const host = document.createElement("div");
    host.style.cssText = "position:absolute;inset:0";
    el.append(host);
    const worker = new GridWorker();
    // The grid's own words (menus, the formula bar, errors) in the app's language: without a locale
    // the grid doesn't start at all. Changing the app's language reloads the page, so once is enough.
    const spanish = getLocale() === "es";
    const { univer, univerAPI } = createUniver({
      locale: spanish ? LocaleType.ES_ES : LocaleType.EN_US,
      locales: spanish ? { [LocaleType.ES_ES]: mergeLocales(sheetsSpanish) } : { [LocaleType.EN_US]: mergeLocales(sheetsEnglish) },
      presets: [
        UniverSheetsCorePreset({
          container: host,
          workerURL: worker,
          header: false,
          toolbar: false,
          formulaBar: true,
          footer: {},
          contextMenu: false,
        }),
      ],
    });
    univerRef.current = { univerAPI, dispose: () => univer.dispose() };
    univerAPI.createWorkbook(structuredClone(book));
    const fWorkbook = univerAPI.getActiveWorkbook();
    const listeners = [
      fWorkbook?.onSelectionChange((selections) => {
        const range = selections[0];
        selectionOf.current(range ? rangeA1(range) : null);
      }),
      // An edit is any value the sheet writes back: typing, pasting, clearing, filling.
      univerAPI.addEvent(univerAPI.Event.SheetValueChanged, () => editOf.current()),
    ].filter(Boolean);
    handle.current = {
      save: async () => {
        const wb = univerAPI.getActiveWorkbook();
        return wb ? ((await wb.save()) as IWorkbookData) : null;
      },
    };
    return () => {
      handle.current = null;
      for (const listener of listeners) listener?.dispose();
      univerRef.current = null;
      host.style.display = "none";
      setTimeout(() => {
        univer.dispose();
        worker.terminate();
        host.remove();
      });
    };
    // The grid is made once for the book it opened with; a new book is a new grid (the screen re-keys it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book]);

  return <div ref={box} style={{ position: "absolute", inset: 0 }} />;
}
