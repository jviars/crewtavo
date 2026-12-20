/**
 * The thread the spreadsheet grid figures its formulas on (SheetGrid.tsx). Univer's own worker is
 * only a preset factory, so this small entry makes a Univer of it — vite bundles it as a module
 * worker, which is what the main thread's preset is handed.
 */
import { createUniver } from "@univerjs/presets";
import { UniverSheetsCoreWorkerPreset } from "@univerjs/preset-sheets-core/worker";

createUniver({ presets: [UniverSheetsCoreWorkerPreset()] });
