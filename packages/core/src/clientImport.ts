/**
 * Bringing clients and their properties in from somewhere else: a spreadsheet in the browser
 * (Clients → Import; Jobber's Clients and Properties exports and most other tools') or rows an AI
 * assistant read from one (the import_clients tool). Both group rows into clients and match them
 * against the clients already in Crewtavo the same way:
 *   - rows with the same client ID from the old system, email, or name are one client;
 *   - a client already here is found by that old-system ID (kept in custom_fields.source_id), then
 *     by email, then by name when the row has no email; it isn't duplicated, it gets any new
 *     properties, and its status when the row gives one;
 *   - a property already on the client (the same street) isn't added again.
 * So running the same import twice changes nothing the second time. A spreadsheet's other columns
 * fill the business's custom fields whose names they have (customColumns).
 */
import { checkCustomValue, fieldForHeader, mergeCustomValues, type CustomFieldDef, type CustomValue } from "./customFields";
import { isLocale, msg, type Locale } from "./i18n";

export const CLIENT_STATUSES = ["lead", "active", "archived"] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];

/** A spreadsheet's status, in Crewtavo's words: Active, Inactive, Archived, Lead, Prospect... Null when it isn't one. */
export function clientStatus(value: string | null | undefined): ClientStatus | null {
  const v = (value ?? "").trim().toLowerCase();
  if (!v) return null;
  if (/^(active|current|yes|y|true|1|customer|client)$/.test(v)) return "active";
  if (/^(inactive|archived?|former|past|closed|no|n|false|0|lost|cancel(l)?ed|lapsed)$/.test(v)) return "archived";
  if (/^(lead|prospect|new|potential)$/.test(v)) return "lead";
  return null;
}

/**
 * A spreadsheet's language, in Crewtavo's words: "es", "Spanish" or "español" for Spanish, "en" or
 * "English" (or "inglés") for English. Null when it isn't one: the client follows the business's.
 */
export function clientLocale(value: string | null | undefined): Locale | null {
  const v = (value ?? "").trim().toLowerCase();
  if (!v) return null;
  if (/^(es|spa|spanish|espanol|español)$/.test(v)) return "es";
  if (/^(en|eng|english|ingles|inglés)$/.test(v)) return "en";
  return isLocale(v) ? v : null;
}

export const IMPORT_TARGETS = [
  { key: "display_name", label: msg("Name"), match: /^(name|display ?name|full ?name|client|client ?name|customer|customer ?name|contact ?name)$/i, es: /^(nombre completo|nombre y apellidos?|nombre del cliente|cliente|nombre del contacto|contacto)$/ },
  { key: "first_name", label: msg("First name"), match: /^(client )?first ?name$/i, es: /^primer nombre$/ },
  { key: "last_name", label: msg("Last name"), match: /^(client )?(last ?name|surname)$/i, es: /^(apellidos?|apellido del cliente)$/ },
  { key: "company_name", label: msg("Company"), match: /^(company|company ?name|business|business ?name|organization)$/i, es: /^(empresa|nombre de la empresa|compania|negocio|nombre del negocio|razon social)$/ },
  { key: "client_ref", label: msg("Client ID (from your old system)"), match: /^(j-?id|client ?(j-?)?id|customer ?id|client ?number|account ?(id|number))$/i, es: /^(id de cliente|id del cliente|codigo de cliente|numero de cliente|numero de cuenta)$/ },
  { key: "status", label: msg("Status"), match: /^(client |customer |account )?(status|active)$/i, es: /^(estatus|(estatus|estado) del cliente|estado de la cuenta|activo)$/ },
  { key: "email", label: msg("Email"), match: /e-?mails?( ?address(es)?)?$/i, es: /^(correo|correo electronico|direccion de correo( electronico)?|e-?mail)( principal)?$/ },
  { key: "phone", label: msg("Phone"), match: /^(main |mobile |cell |primary )?(phone|mobile|cell)( ?#?s?| ?numbers?)?$/i, es: /^(telefono|tel|celular|movil|telefono (celular|movil|principal)|numero de (telefono|celular))$/ },
  { key: "label", label: msg("Property name"), match: /^(service |job )?property( ?name| ?label)?$/i, es: /^(propiedad|nombre de la propiedad)$/ },
  { key: "line1", label: msg("Street address"), match: /^(service |property |job ?site )?(street( ?1| ?address)?|address( ?1| ?line ?1)?)$/i, es: /^(direccion( 1| linea 1)?|calle( 1)?|domicilio|direccion (de la propiedad|de servicio))$/ },
  { key: "line2", label: msg("Address line 2"), match: /^(service |property )?(street ?2|address ?(line ?)?2|unit|apt|suite)$/i, es: /^(direccion 2|calle 2|linea 2 de la direccion|apto|apartamento|unidad|suite)$/ },
  { key: "city", label: msg("City"), match: /^(service |property )?(city|town)$/i, es: /^(ciudad|municipio)$/ },
  { key: "region", label: msg("State"), match: /^(service |property )?(state|province|region)$/i, es: /^(estado|provincia|region)$/ },
  { key: "postal_code", label: msg("ZIP"), match: /^(service |property )?(zip( ?code)?|postal( ?code)?|postcode)$/i, es: /^(codigo postal|cp|c\.p\.|zip)$/ },
  { key: "billing_line1", label: msg("Billing street"), match: /^billing ?(street( ?1)?|address( ?1)?)$/i, es: /^(direccion de facturacion|calle de facturacion)$/ },
  { key: "billing_city", label: msg("Billing city"), match: /^billing ?city$/i, es: /^ciudad de facturacion$/ },
  { key: "billing_region", label: msg("Billing state"), match: /^billing ?(state|province)$/i, es: /^(estado|provincia) de facturacion$/ },
  { key: "billing_postal_code", label: msg("Billing ZIP"), match: /^billing ?(zip( ?code)?|postal( ?code)?)$/i, es: /^codigo postal de facturacion$/ },
  { key: "tags", label: msg("Tags"), match: /^tags?$/i, es: /^etiquetas?$/ },
  { key: "locale", label: msg("Language"), match: /^(preferred ?)?(language|idioma|lengua)$/i, es: /^(idioma|lengua) (preferido|del cliente)$/ },
  { key: "lead_source", label: msg("Lead source"), match: /^(lead ?)?source|referred by$/i, es: /^(fuente|origen|fuente del cliente|como nos conocio|referido por)$/ },
  { key: "notes", label: msg("Notes"), match: /^(client )?notes?$/i, es: /^(notas?|notas del cliente|comentarios|observaciones)$/ },
] as const;
export type ImportTargetKey = (typeof IMPORT_TARGETS)[number]["key"];
export type ImportMapping = Partial<Record<ImportTargetKey, number>>;

/** A header as Spanish sheets write it, compared without capitals, accents or extra spaces ("Teléfono " is "telefono"). */
const spanishHeader = (header: string) => header.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Guess which column is which. Each column is used once, and the first good match wins. */
export function guessMapping(headers: string[]): ImportMapping {
  const guess: ImportMapping = {};
  const used = new Set<number>();
  const spanish = headers.map(spanishHeader);
  const hasLast = headers.some((h, i) => IMPORT_TARGETS[2].match.test(h.trim()) || IMPORT_TARGETS[2].es.test(spanish[i]!));
  for (const t of IMPORT_TARGETS) {
    // A Spanish sheet's "Nombre" is the whole name, unless there's an "Apellido" beside it: then it's the first name.
    const bare = t.key === "display_name" ? !hasLast : t.key === "first_name" && hasLast;
    const i = headers.findIndex((h, idx) => !used.has(idx) && (t.match.test(h.trim()) || t.es.test(spanish[idx]!) || (bare && /^nombres?$/.test(spanish[idx]!))));
    if (i >= 0) {
      guess[t.key] = i;
      used.add(i);
    }
  }
  return guess;
}

export interface ImportAddress { label: string | null; line1: string; line2: string | null; city: string | null; region: string | null; postal_code: string | null; notes?: string | null; custom_fields?: Record<string, CustomValue> }
export interface ImportClient {
  key: string;
  /** The client's ID in the old system, kept so a second import finds it. */
  source_id: string | null;
  display_name: string;
  company_name: string | null;
  email: string | null;
  phone: string | null;
  lead_source: string | null;
  tags: string[];
  notes: string | null;
  /** Null: active for a new client, unchanged for one already here. */
  status: ClientStatus | null;
  /** Their language from the file, null when there isn't one (they follow the business's). */
  locale: Locale | null;
  billing: Omit<ImportAddress, "label" | "line2" | "notes" | "custom_fields"> | null;
  properties: ImportAddress[];
  /** Its custom fields' values from the file, by key. */
  custom_fields?: Record<string, CustomValue>;
}

/** A spreadsheet column that fills a client's or property's custom field. */
export interface ImportCustomColumn { column: number; record: "client" | "property"; field: CustomFieldDef }

/**
 * The columns not matched to anything else, against the business's custom fields: each whose header
 * is a field's name (a client's first, then a property's) fills it; `others` are the rest with a name.
 */
export function customColumns(headers: readonly string[], mapping: ImportMapping, fields: { client: readonly CustomFieldDef[]; property: readonly CustomFieldDef[] }): { matched: ImportCustomColumn[]; others: number[] } {
  const used = new Set(Object.values(mapping));
  const matched: ImportCustomColumn[] = [];
  const others: number[] = [];
  headers.forEach((header, column) => {
    if (used.has(column) || !header.trim()) return;
    const client = fieldForHeader(fields.client, header);
    const property = client ? undefined : fieldForHeader(fields.property, header);
    if (client) matched.push({ column, record: "client", field: client });
    else if (property) matched.push({ column, record: "property", field: property });
    else others.push(column);
  });
  return { matched, others };
}

/**
 * Whether a column's dates are written day first ("16/10/2026"), going by the column itself: day
 * first when a date in it can only be read that way, month first when one can only be read the other
 * way ("10/16/2026"), and `fallback` (the business's country's way) when every date in it could be
 * either, or it says both. A file made in another country is read the way it's written.
 */
export function columnDayFirst(cells: readonly string[], fallback: boolean): boolean {
  let day = false;
  let month = false;
  for (const cell of cells) {
    const m = /^\s*(\d{1,2})\/(\d{1,2})\/\d{4}\s*$/.exec(cell ?? "");
    if (!m) continue;
    if (Number(m[1]) > 12) day = true;
    if (Number(m[2]) > 12) month = true;
  }
  return day !== month ? day : fallback;
}

/** A row's values for one kind of record's custom fields; a cell that doesn't fit its field is left out. */
function customCells(row: readonly string[], columns: readonly ImportCustomColumn[], record: ImportCustomColumn["record"], dayFirst: (column: number) => boolean): Record<string, CustomValue> {
  const values: Record<string, CustomValue> = {};
  for (const c of columns) {
    if (c.record !== record) continue;
    const checked = checkCustomValue(c.field, row[c.column] ?? "", { dayFirst: dayFirst(c.column) });
    if ("value" in checked && checked.value !== null) values[c.field.key] = checked.value;
  }
  return values;
}

/** "a@x.com, b@y.com" or "(540) 555-0100, (540) 555-0199": the first one. */
const first = (value: string) => value.split(/[,;\n]| {2,}/).map((s) => s.trim()).find(Boolean) ?? "";
export const normalizeKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Street words written either way: "Street" and "St", "North" and "N". */
const STREET_WORDS: Record<string, string> = {
  street: "st", avenue: "ave", av: "ave", road: "rd", drive: "dr", lane: "ln", court: "ct", boulevard: "blvd", place: "pl", circle: "cir",
  parkway: "pkwy", highway: "hwy", terrace: "ter", trail: "trl", square: "sq", route: "rte", north: "n", south: "s", east: "e", west: "w",
};
/** A street address as a key: lowercase, the usual words abbreviated, no punctuation or spaces. */
export const streetKey = (value: string) =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => STREET_WORDS[w] ?? w)
    .join("");
export const sameStreet = (a: string, b: string) => streetKey(a) === streetKey(b);
const tagList = (value: string | readonly string[]) => (typeof value === "string" ? value.split(/[;,|]/) : [...value]).map((t) => t.trim()).filter(Boolean).slice(0, 20);

function groupKey(sourceId: string | null, email: string | null, name: string) {
  return sourceId ? `ref:${sourceId}` : email ? `email:${email}` : `name:${normalizeKey(name)}`;
}

function addProperty(client: ImportClient, address: ImportAddress) {
  if (!address.line1.trim()) return;
  if (client.properties.some((p) => sameStreet(p.line1, address.line1) && normalizeKey(p.city ?? "") === normalizeKey(address.city ?? ""))) return;
  client.properties.push(address);
}

/** A client with only a billing address gets it as their property too (that's where the work usually is). */
function billingAsProperty(clients: Iterable<ImportClient>) {
  for (const c of clients) if (!c.properties.length && c.billing) c.properties.push({ label: null, line2: null, ...c.billing });
}

/**
 * Spreadsheet rows (without the header) as clients, with the columns mapped, and `custom` columns
 * filling custom fields. A date column is read the way it's written (columnDayFirst); one that could
 * be either way is read day first with `dayFirst` ("3/4/2026" is 3 April), for a business where the
 * day comes first.
 */
export function toClients(rows: string[][], mapping: ImportMapping, custom: readonly ImportCustomColumn[] = [], { dayFirst = false }: { dayFirst?: boolean } = {}): ImportClient[] {
  const get = (row: string[], key: ImportTargetKey) => (mapping[key] === undefined ? "" : (row[mapping[key]!] ?? "").trim());
  const orders = new Map(custom.filter((c) => c.field.type === "date").map((c) => [c.column, columnDayFirst(rows.map((r) => r[c.column] ?? ""), dayFirst)]));
  const dayFirstOf = (column: number) => orders.get(column) ?? dayFirst;
  const clients = new Map<string, ImportClient>();
  for (const row of rows) {
    const display = get(row, "display_name") || [get(row, "first_name"), get(row, "last_name")].filter(Boolean).join(" ") || get(row, "company_name");
    if (!display) continue;
    const email = first(get(row, "email")).toLowerCase() || null;
    const sourceId = get(row, "client_ref") || null;
    const key = groupKey(sourceId, email, display);
    let client = clients.get(key);
    if (!client) {
      const billingLine = get(row, "billing_line1");
      client = {
        key,
        source_id: sourceId,
        display_name: display.slice(0, 200),
        company_name: get(row, "company_name") || null,
        email,
        phone: first(get(row, "phone")) || null,
        lead_source: get(row, "lead_source") || null,
        tags: tagList(get(row, "tags")),
        notes: get(row, "notes") || null,
        status: clientStatus(get(row, "status")),
        locale: clientLocale(get(row, "locale")),
        billing: billingLine ? { line1: billingLine, city: get(row, "billing_city") || null, region: get(row, "billing_region") || null, postal_code: get(row, "billing_postal_code") || null } : null,
        properties: [],
        custom_fields: {},
      };
      clients.set(key, client);
    }
    // The first row with a value for a field gives it.
    client.custom_fields = { ...customCells(row, custom, "client", dayFirstOf), ...client.custom_fields };
    addProperty(client, { label: get(row, "label") || null, line1: get(row, "line1"), line2: get(row, "line2") || null, city: get(row, "city") || null, region: get(row, "region") || null, postal_code: get(row, "postal_code") || null, custom_fields: customCells(row, custom, "property", dayFirstOf) });
  }
  billingAsProperty(clients.values());
  return [...clients.values()];
}

/** A client as an AI assistant hands it over (the import_clients tool). */
export interface ImportRecord {
  source_id?: string | null;
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  company_name?: string | null;
  email?: string | null;
  phone?: string | null;
  status?: string | null;
  tags?: readonly string[] | null;
  lead_source?: string | null;
  notes?: string | null;
  billing_address?: { line1: string; city?: string | null; region?: string | null; postal_code?: string | null } | null;
  properties?: ReadonlyArray<{ label?: string | null; line1: string; line2?: string | null; city?: string | null; region?: string | null; postal_code?: string | null; notes?: string | null }> | null;
  /** Its custom fields' values, by key, checked against the business's client `fields`. */
  custom_fields?: Readonly<Record<string, unknown>> | null;
}

/**
 * Records as clients, grouped like spreadsheet rows; records without a name, or with a status or
 * custom field value (checked against the business's client `fields`) that doesn't fit, are skipped
 * (with their place in the list).
 */
export function recordsToClients(records: readonly ImportRecord[], fields: readonly CustomFieldDef[] = []): { clients: ImportClient[]; skipped: Array<{ row: number; reason: string }> } {
  const clients = new Map<string, ImportClient>();
  const skipped: Array<{ row: number; reason: string }> = [];
  records.forEach((r, i) => {
    const display = (r.name?.trim() || [r.first_name?.trim(), r.last_name?.trim()].filter(Boolean).join(" ") || r.company_name?.trim() || "").slice(0, 200);
    if (!display) return skipped.push({ row: i, reason: "No name, first and last name, or company." });
    if (r.status && !clientStatus(r.status)) return skipped.push({ row: i, reason: `Status "${r.status}" isn't one of active, inactive (archived) or lead.` });
    const custom = mergeCustomValues(fields, {}, r.custom_fields ?? {});
    if (custom.errors.length) return skipped.push({ row: i, reason: custom.errors.join(" ") });
    const email = first(r.email ?? "").toLowerCase() || null;
    const sourceId = r.source_id?.trim() || null;
    const key = groupKey(sourceId, email, display);
    let client = clients.get(key);
    if (!client) {
      client = {
        key,
        source_id: sourceId,
        display_name: display,
        company_name: r.company_name?.trim() || null,
        email,
        phone: first(r.phone ?? "") || null,
        lead_source: r.lead_source?.trim() || null,
        tags: tagList(r.tags ?? []),
        notes: r.notes?.trim() || null,
        status: clientStatus(r.status),
        // Records don't carry a language yet (the spreadsheet's Language / Idioma column does).
        locale: null,
        billing: r.billing_address?.line1?.trim()
          ? { line1: r.billing_address.line1.trim(), city: r.billing_address.city?.trim() || null, region: r.billing_address.region?.trim() || null, postal_code: r.billing_address.postal_code?.trim() || null }
          : null,
        properties: [],
        custom_fields: {},
      };
      clients.set(key, client);
    } else if (!client.status && r.status) {
      client.status = clientStatus(r.status);
    }
    // The first record with a value for a field gives it.
    client.custom_fields = { ...custom.values, ...client.custom_fields };
    for (const p of r.properties ?? []) {
      addProperty(client, { label: p.label?.trim() || null, line1: p.line1.trim(), line2: p.line2?.trim() || null, city: p.city?.trim() || null, region: p.region?.trim() || null, postal_code: p.postal_code?.trim() || null, notes: p.notes?.trim() || null });
    }
  });
  billingAsProperty(clients.values());
  return { clients: [...clients.values()], skipped };
}

export interface ExistingClient { id: string; display_name: string; email: string | null; status: string; source_id: string | null }

export interface ImportDecision {
  key: string;
  display_name: string;
  /** New, or found by the old-system ID, email or name. */
  action: "create" | "match";
  matched_by: "source_id" | "email" | "name" | null;
  client_id: string | null;
  /** The status it gets: a new client's, or a found one's when the row gives a different one. */
  status: ClientStatus | null;
  status_change: { from: string; to: ClientStatus } | null;
  add_properties: ImportAddress[];
  /** Properties it already has at those streets. */
  kept_properties: number;
}

export interface ImportPlan {
  decisions: ImportDecision[];
  totals: { clients: number; create: number; match: number; status_changes: number; properties: number; kept_properties: number };
}

/**
 * What an import would do: which clients are new and which are already here (and how they were
 * found), each client's status, and which properties get added. `streets` is the streets each
 * existing client already has, by client id.
 */
export function planImport(clients: readonly ImportClient[], existing: readonly ExistingClient[], streets: ReadonlyMap<string, readonly string[]>): ImportPlan {
  const bySource = new Map(existing.filter((c) => c.source_id).map((c) => [c.source_id!, c]));
  const byEmail = new Map(existing.filter((c) => c.email).map((c) => [c.email!.toLowerCase(), c]));
  const byName = new Map(existing.map((c) => [normalizeKey(c.display_name), c]));
  const decisions = clients.map((c): ImportDecision => {
    const [found, matchedBy] = ((c.source_id && bySource.get(c.source_id)) ? [bySource.get(c.source_id)!, "source_id" as const]
      : c.email && byEmail.get(c.email) ? [byEmail.get(c.email)!, "email" as const]
      : !c.email && byName.get(normalizeKey(c.display_name)) ? [byName.get(normalizeKey(c.display_name))!, "name" as const]
      : [null, null]);
    const have = found ? (streets.get(found.id) ?? []) : [];
    const add = c.properties.filter((p) => !have.some((line) => sameStreet(line, p.line1)));
    const statusChange = found && c.status && c.status !== found.status ? { from: found.status, to: c.status } : null;
    return {
      key: c.key,
      display_name: c.display_name,
      action: found ? "match" : "create",
      matched_by: matchedBy,
      client_id: found?.id ?? null,
      status: found ? (statusChange ? c.status : null) : (c.status ?? "active"),
      status_change: statusChange,
      add_properties: add,
      kept_properties: c.properties.length - add.length,
    };
  });
  return {
    decisions,
    totals: {
      clients: decisions.length,
      create: decisions.filter((d) => d.action === "create").length,
      match: decisions.filter((d) => d.action === "match").length,
      status_changes: decisions.filter((d) => d.status_change).length,
      properties: decisions.reduce((n, d) => n + d.add_properties.length, 0),
      kept_properties: decisions.reduce((n, d) => n + d.kept_properties, 0),
    },
  };
}
