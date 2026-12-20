/**
 * Import clients and properties from a spreadsheet, including Jobber's Clients and Properties
 * exports. See importClients.ts for how columns are matched and rows grouped. Columns named like a
 * custom field fill it, and the office can keep the rest as new ones. A big file keeps importing if
 * the dialog closes: the task island shows how far along it is.
 */
import { monthFirst } from "@crewtavo/core/regional";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { parseCsv } from "@/lib/csv";
import { errorMessage } from "@/lib/errors";
import { languageChoice, T, t } from "@/lib/i18n";
import { companyCountry } from "@/lib/format";
import { can, hasRole, useSession } from "@/lib/session";
import { cancelTask, taskFraction, useTasks } from "@/lib/tasks";
import { toast } from "@/lib/toast";
import { customFieldsKey, useCustomFields } from "../customFields/CustomFields";
import { addColumnFields, customColumns, guessMapping, importClients, TARGETS, toClients, type ImportResult, type Mapping } from "./importClients";

export function ImportClientsDialog({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const { company } = session;
  const queryClient = useQueryClient();
  // New fields are the office's with Settings, as in Settings → Custom fields.
  const addsFields = hasRole(session, "admin", "office") && can(session, "settings");
  const [keepOthers, setKeepOthers] = useState(false);
  const clientFields = useCustomFields("client");
  const propertyFields = useCustomFields("property");
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Mapping>({});
  const [over, setOver] = useState(false);
  const [taskId, setTaskId] = useState<number | null>(null);
  const task = useTasks().find((t) => t.id === taskId);
  const [parseError, setParseError] = useState<string | null>(null);
  // Closed while it imports, the import says how it went on the task island instead of here.
  const stillOpen = useRef(true);
  useEffect(() => {
    stillOpen.current = true;
    return () => {
      stillOpen.current = false;
    };
  }, []);
  const [showAll, setShowAll] = useState(false);
  const headers = rows[0] ?? [];
  const body = rows.slice(1);

  const load = async (file: File) => {
    setParseError(null);
    if (file.size > 10_000_000) return setParseError(t("That file is over 10 MB. Split it into smaller files."));
    const parsed = parseCsv(await file.text());
    if (parsed.length < 2) return setParseError(t("That file has no rows to import. The first row should be column names."));
    setFileName(file.name);
    setRows(parsed);
    const guessed = guessMapping(parsed[0]!);
    if (!languageChoice()) delete guessed.locale;
    setMapping(guessed);
  };
  /** The file couldn't be read (moved, say, or a cloud file not on this computer): said where its other problems are. */
  const couldntRead = (error: unknown) => setParseError(errorMessage(error));

  const columns = useMemo(() => customColumns(headers, mapping, { client: clientFields, property: propertyFields }), [headers, mapping, clientFields, propertyFields]);
  // A date like "3/4/2026" is 3 April in a spreadsheet from where the day comes first.
  const dayFirst = !monthFirst(companyCountry());
  const clients = useMemo(() => toClients(body, mapping, columns.matched, { dayFirst }), [body, mapping, columns, dayFirst]);
  const propertyCount = clients.reduce((n, c) => n + c.properties.length, 0);

  const run = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      let rows = clients;
      if (addsFields && keepOthers && columns.others.length) {
        const made = await addColumnFields(company.id, headers, columns.others, body, clientFields);
        void queryClient.invalidateQueries({ queryKey: customFieldsKey(company.id) });
        rows = toClients(body, mapping, [...columns.matched, ...made], { dayFirst });
      }
      return importClients(company.id, rows, { fileName, onTask: setTaskId });
    },
    onSuccess: (r: ImportResult) => {
      if (!stillOpen.current) return;
      if (r.stopped) toast.info(t.plural(r.created, { one: "Import stopped after {count} new client", other: "Import stopped after {count} new clients" }), { description: t("Import the file again to add the rest. Clients already in aren't added twice.") });
      else {
        toast.success(t("Imported {clients} and {properties}", { clients: t.plural(r.created, { one: "{count} new client", other: "{count} new clients" }), properties: t.plural(r.properties, { one: "{count} property", other: "{count} properties" }) }), {
          description: r.matched ? (r.statuses
            ? t.plural(r.matched, { one: "{count} was already in Crewtavo; new properties were added to them, and {statuses} got the file's status.", other: "{count} were already in Crewtavo; new properties were added to them, and {statuses} got the file's status." }, { statuses: r.statuses })
            : t.plural(r.matched, { one: "{count} was already in Crewtavo; new properties were added to them.", other: "{count} were already in Crewtavo; new properties were added to them." })) : undefined,
        });
      }
      onClose();
    },
  });
  const progress = run.isPending ? Math.round((task ? (taskFraction(task) ?? 0) : 0) * 100) : 0;

  // A client's language is only read while anyone may choose one; before that the import is exactly as it was.
  const targets = languageChoice() ? TARGETS : TARGETS.filter((t) => t.key !== "locale");
  const shown = showAll ? targets : targets.filter((t) => mapping[t.key] !== undefined || ["display_name", "status", "email", "phone", "line1"].includes(t.key));

  return (
    <Dialog open onClose={onClose} title={t("Import clients and properties")} size="lg">
      <div className="dialog-body">
        {!rows.length ? (
          <>
            <label
              className="dropzone"
              data-over={over || undefined}
              onDragOver={(e) => { e.preventDefault(); setOver(true); }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) load(f).catch(couldntRead); }}
            >
              <Icon name="upload" size={24} />
              <strong>{t("Drop your spreadsheet here, or click to choose")}</strong>
              <span className="small">{t("A .csv file with column names in the first row.")}</span>
              <input ref={fileInput} type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) load(f).catch(couldntRead); }} />
            </label>
            <div className="callout">
              <Icon name="info" size={16} />
              <div className="grow">
                <div style={{ fontWeight: 600 }}>{t("Coming from Jobber?")}</div>
                {t("In Jobber, open Clients, choose Export and download the CSV; import it here. Then export Properties the same way and import that file too: each property is added to its client. Clients already here aren't duplicated.")}
                {session.role === "owner" && <> <T text="Open quotes, unpaid invoices and active jobs come over in <link>Settings → Your data</link>." link={(s) => <Link to="/settings?tab=data">{s}</Link>} /></>}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="row-between">
              <span><strong>{fileName}</strong> <span className="muted">· {t.plural(body.length, { one: "{count} row", other: "{count} rows" })}</span></span>
              <Button size="sm" variant="ghost" onClick={() => { setRows([]); setMapping({}); }}>{t("Choose another file")}</Button>
            </div>
            <div className="form-grid">
              {shown.map((target) => (
                <label key={target.key} className="field">
                  <span>{t(target.label)}</span>
                  <Select className="select" value={mapping[target.key] ?? ""} onChange={(e) => setMapping({ ...mapping, [target.key]: e.target.value === "" ? undefined : Number(e.target.value) })}>
                    <option value="">{t("Don't import")}</option>
                    {headers.map((h, i) => <option key={i} value={i}>{h || t("Column {number}", { number: i + 1 })}</option>)}
                  </Select>
                </label>
              ))}
            </div>
            {!showAll && <Button size="sm" variant="ghost" style={{ justifySelf: "start" }} onClick={() => setShowAll(true)}>{t("Match more columns")}</Button>}
            {columns.matched.length > 0 && <p className="muted small" style={{ margin: 0 }}>{t("Fills your custom fields {fields}.", { fields: columns.matched.map((c) => c.field.label).join(", ") })}</p>}
            {addsFields && columns.others.length > 0 && (
              <div className="stack-sm" style={{ gap: 2 }}>
                <label className="checkbox small">
                  <input type="checkbox" checked={keepOthers} onChange={(e) => setKeepOthers(e.target.checked)} />
                  {t("Keep the other columns as custom fields")}
                </label>
                <span className="muted small">{t("Text fields on clients, for the ones with something in them: {columns}", { columns: columns.others.map((i) => headers[i]).join(", ") })}</span>
              </div>
            )}
            <div className="table-scroll">
              <table className="table" style={{ fontSize: 13 }}>
                <thead><tr><th>{t("Name")}</th><th>{t("Email")}</th><th>{t("Phone")}</th><th>{t("Properties")}</th></tr></thead>
                <tbody>
                  {clients.slice(0, 5).map((c) => (
                    <tr key={c.key}>
                      <td>{c.display_name}</td>
                      <td>{c.email}</td>
                      <td>{c.phone}</td>
                      <td>{c.properties.map((p) => [p.line1, p.city].filter(Boolean).join(", ")).join("; ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              {t("{clients} with {properties}. Rows without a name are skipped; clients already in Crewtavo get any new properties, and the file's status, instead of a duplicate. A status column says who's active: Inactive or Former clients come in archived.", { clients: t.plural(clients.length, { one: "{count} client", other: "{count} clients" }), properties: t.plural(propertyCount, { one: "{count} property", other: "{count} properties" }) })}
            </p>
            {run.isPending && (
              <>
                <div className="progress"><span style={{ width: `${progress}%` }} /></div>
                <p className="muted small" style={{ margin: 0 }}>{t("It keeps going if you close this.")}</p>
              </>
            )}
          </>
        )}
        <FormError error={parseError ?? run.error} />
        <div className="form-actions">
          {run.isPending && taskId !== null ? (
            <Button onClick={() => cancelTask(taskId)} disabled={task?.stopping}>{task?.stopping ? t("Stopping…") : t("Stop import")}</Button>
          ) : (
            <Button onClick={onClose}>{t("Cancel")}</Button>
          )}
          <Button variant="primary" icon="upload" loading={run.isPending} slowHint={false} disabled={!clients.length} onClick={() => run.mutate()}>
            {clients.length ? t.plural(clients.length, { one: "Import {count} client", other: "Import {count} clients" }) : t("Import clients")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
