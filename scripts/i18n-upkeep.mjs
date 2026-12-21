/**
 * Quality checks for the Spanish catalog, beyond having a line for every key: tone (tú/usted),
 * glossary drift, Spanish style, and labels whose Spanish is long enough to need a look at 375px.
 *
 * The checks read the catalog as data. They are deliberately high-precision: an entry in an allow
 * list means "a person read this line in its screen and this wording is right there", not "this
 * kind of line is never checked".
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { CATALOG_DIR, listFiles, parse, readCatalog, ROOT } from "./i18n.mjs";
import { LENGTH_REVIEWED } from "./i18n-length-reviewed.mjs";

export const norm = (text) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (words) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${words.map(escapeRe).join("|")})(?![\\p{L}\\p{M}])`, "iu");

/** Placeholders and tags don't change who a sentence speaks to, and aren't visible text to compare. */
export const visibleText = (text) =>
  text
    .replace(/\{\{[^}]+\}\}|\{[\w.]+\}|<\/?\w+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Every Spanish string in the catalog, plural forms included, with where it was written. */
export function catalogEntries() {
  const { lines } = readCatalog();
  const out = [];
  for (const [key, line] of lines) {
    const contextAt = key.indexOf("::");
    const english = contextAt >= 0 ? key.slice(contextAt + 2) : key;
    const context = contextAt >= 0 ? key.slice(0, contextAt) : null;
    const file = line.file.split("/").pop();
    const push = (form, spanish) => out.push({ key, english, context, spanish, form, file, filePath: line.file, line: line.line });
    if (typeof line.value === "string") push("other", line.value);
    else for (const [form, spanish] of Object.entries(line.value ?? {})) if (spanish) push(form, spanish);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Tone: usted toward clients, tú toward the team
// ---------------------------------------------------------------------------------------------

/** Catalog files whose lines are written to clients (or whoever a public link is for), not the team. */
const CLIENT_FILES = new Set(["hub.ts", "booking.ts", "documents.ts", "print.ts", "publicPages.ts", "clientErrors.ts", "messages.ts"]);

/** Lines in those files that are actually the office's own preview or a team member's report-stop page. */
const TEAM_LINES_IN_CLIENT_FILES = new Set([
  "Move the lines to take in your letterhead's top, its bottom, or both.",
  "Preview: your client sets up autopay here.",
  "Preview: this is what your client sees.",
  "This is a preview, so nothing was sent. Your client's own link sends it.",
  "Preview: your client signs here.",
  "Report emails",
  "You won't get this report anymore",
  "{report} won't be emailed to you. You can still open it in Crewtavo, in Metrics → Saved.",
  "Email it to me again",
  "You get this report",
  "{report} is emailed to you.",
  "Stop these emails",
]);

/** Client lines in catalog files that otherwise speak to the team or hold both sides of a template editor. */
const CLIENT_LINES_IN_MIXED_FILES = new Set([
  // The signed estimate and the homeowner's signing steps in visit.ts.
  "Hi {name},",
  "Here's your signed estimate from {company}. You can view, print or save it any time:",
  "{company}: Here's your signed estimate. You can view, print or save it any time: {link}",
  "Your signed estimate from {company}",
  "Sign above to finish",
  "Type your name to finish",
  "Add initials to {count} more sections",
  "Sign for {amount}",
  "Sign here with your finger",
]);

/** Whether an automation key is one of the client message templates rather than the office's template editor. */
const automationClientTemplate = (key) => key.includes("{{") || key.startsWith("review::");

export const clientLine = (entry) =>
  entry.key.startsWith("client::") ||
  CLIENT_LINES_IN_MIXED_FILES.has(entry.key) ||
  (entry.file === "automations.ts" && automationClientTemplate(entry.key)) ||
  (CLIENT_FILES.has(entry.file) && !TEAM_LINES_IN_CLIENT_FILES.has(entry.key));

/** Strong signs of tú: pronouns and unmistakably informal verb forms. Ambiguous forms such as "firmas" are left out. */
const TU_WORDS = wordRe([
  "tú", "tu", "tus", "te", "contigo", "tienes", "puedes", "quieres", "necesitas", "debes", "estás", "eres", "vas", "dices", "haces", "sigues", "recibes",
  "usas", "cambias", "pagas", "envías", "guardas", "cancelas", "agregas", "añades", "eliges", "seleccionas", "revisas", "escribes", "intentas", "compartes",
  "activas", "desactivas", "arrastras", "tocas", "respondes", "esperas", "terminas", "empiezas", "abres", "cierras", "haz", "pon", "sé",
]);

/** Usted imperatives. They are only counted at the start of a sentence, since the same form is also the present subjunctive. */
const USTED_IMPERATIVES = [
  "haga", "ponga", "vaya", "marque", "guarde", "cancele", "elimine", "agregue", "añada", "elija", "seleccione", "revise", "firme", "escriba", "intente",
  "use", "comparta", "envíe", "cambie", "confirme", "acepte", "active", "desactive", "pague", "arrastre", "responda", "espere", "termine", "empiece",
  "abra", "cierre", "mire", "llame", "complete", "copie", "pegue", "suba", "baje", "instale", "verifique", "programe", "edite", "solicite", "apruebe",
  "rechace", "deposite", "registre", "importe", "exporte", "imprima", "consulte", "asegúrese", "lea", "descargue", "visite", "presione", "toque", "sostenga",
  "mantenga", "detenga", "inicie", "configure", "actualice", "contáctenos", "desactívelo", "confírmelo",
];
const USTED_IMPERATIVE = new RegExp(`(?:^|[.!?…:\\n¿¡]\\s*)(?:${USTED_IMPERATIVES.join("|")})(?![\\p{L}\\p{M}])`, "imu");
const USTED_PRONOUN = wordRe(["usted", "ustedes"]);

/** Exact team lines whose Spanish mentions usted for a reason a person has checked. */
const TONE_ALLOW = new Set([
  // None today: client files and client templates are classified above rather than allowed here.
]);

export function toneProblemsIn(entries) {
  const out = [];
  for (const entry of entries) {
    const where = `${entry.filePath}:${entry.line}`;
    if (clientLine(entry)) {
      const match = entry.spanish.match(TU_WORDS)?.[0];
      if (match && !TONE_ALLOW.has(entry.key)) out.push(`${where} "${entry.key}" is read by a client but uses tú ("${match}"): ${entry.spanish}`);
    } else {
      const match = entry.spanish.match(USTED_PRONOUN)?.[0] ?? entry.spanish.match(USTED_IMPERATIVE)?.[0];
      if (match && !TONE_ALLOW.has(entry.key)) out.push(`${where} "${entry.key}" is read by the team but uses usted ("${match.trim()}"): ${entry.spanish}`);
    }
  }
  return out;
}

export const toneProblems = () => toneProblemsIn(catalogEntries());

// ---------------------------------------------------------------------------------------------
// Style: es-US punctuation, numbers, dates and times
// ---------------------------------------------------------------------------------------------

const ENGLISH_DATE_WORDS = /(?<![\p{L}\p{M}])(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun|AM|PM)(?![\p{L}\p{M}])/u;
const CLIENT_NUMBER_FILES = new Set(["hub.ts", "booking.ts", "documents.ts", "print.ts", "publicPages.ts", "clientErrors.ts", "messages.ts"]);

/** Lines whose letters only look like an English date word because Spanish uses the same abbreviation. */
const STYLE_ALLOW = new Set(["Tue"]);

export function styleProblemsIn(entries) {
  const out = [];
  for (const { key, spanish, file, filePath, line } of entries) {
    const where = `${filePath}:${line}`;
    const problems = [];
    if (/\d\s+%/.test(spanish)) problems.push("a percent takes no space before %");
    const withoutGoodMeridiem = spanish.replace(/[ap]\.m\./g, "");
    if (/\b(?:am|pm|a\.m|p\.m|am\.|pm\.|AM|PM)\b/.test(withoutGoodMeridiem)) problems.push("write a.m. and p.m. with periods");
    if (ENGLISH_DATE_WORDS.test(spanish) && !STYLE_ALLOW.has(key)) problems.push("an English month, weekday or AM/PM is still in the Spanish");
    if (CLIENT_NUMBER_FILES.has(file) && /#\s*(?:\{?\d|\{number\})/.test(spanish)) problems.push("client-facing numbers use n.º, not #");
    for (const match of spanish.matchAll(/(?<![\p{L}\p{M}])(la|las) (\d{1,2}):(\d{2})(?!\d)/giu)) {
      const wanted = Number(match[2]) === 1 ? "la" : "las";
      if (match[1].toLowerCase() !== wanted) problems.push(`write ${wanted} ${match[2]}:${match[3]}`);
    }
    if (/\b(?:número|núm\.)\s+#/iu.test(spanish)) problems.push("write n.º for a document or record number");
    for (const problem of problems) out.push(`${where} "${key}": ${problem}: ${spanish}`);
  }
  return out;
}

export const styleProblems = () => styleProblemsIn(catalogEntries());

// ---------------------------------------------------------------------------------------------
// Glossary: high-signal terms stay consistent, and rows don't contradict each other
// ---------------------------------------------------------------------------------------------

export function glossaryRows(glossaryPath = path.join(ROOT, CATALOG_DIR, "GLOSSARY.md")) {
  const rows = [];
  for (const line of fs.readFileSync(glossaryPath, "utf8").split("\n")) {
    if (!line.startsWith("|") || /^\|[- ]+\|/.test(line) || line.includes("English | Spanish")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length >= 2 && cells[0] && cells[1]) rows.push({ english: cells[0], spanish: cells[1], note: cells[2] ?? "" });
  }
  return rows;
}

/**
 * Positive rules for terms whose noun use is clear enough for a test. Verb uses and context-specific
 * rows are excluded by `unless`; a line that still needs different words is allowed for one exact key,
 * never for a whole area. The rows are the high-risk nouns where drift hurts most (quote/estimate,
 * crew/team/equipment, and client document terms).
 */
const GLOSSARY_POSITIVE = [
  { row: "Visit", match: /\bvisits?\b/iu, expect: /\bvisitas?\b/iu, unless: [] },
  { row: "Job", match: /\bjobs?\b/iu, expect: /\btrabajos?\b/iu, unless: [/\bjob (applicants?|applications?|descriptions?|postings?|titles?)\b/iu] },
  { row: "Quote", match: /\bquotes?\b/iu, expect: /\bcotizaci(?:o|ó)n(?:es)?\b/iu, unless: [/^text::Quote$/, /\b(?:ready|able|asked|use|use Change price|time|chose|choose|wanted) to quote\b/iu, /\/quote\?promo/iu, /\bcurly quotes?\b/iu] },
  { row: "Estimate", match: /\bestimates?\b/iu, expect: /\bestimad[ao]s?\b/iu, unless: [/\bestimated\b/iu] },
  { row: "Invoice", match: /\binvoices?\b/iu, expect: /\bfactur/iu, unless: [/\bto invoice\b/iu] },
  { row: "Client", match: /\bclients?\b/iu, expect: /\bclientes?\b|\bcliente\b/iu, unless: [/\bclient (side|facing|language)\b/iu, /\bclient (id|secret)\b/iu] },
  { row: "Client Hub", match: /\bclient hub\b/iu, expect: /\bportal del cliente\b/iu, unless: [] },
  { row: "Property", match: /\bpropert(?:y|ies)\b/iu, expect: /\bpropiedad(?:es)?\b/iu, unless: [] },
  { row: "Recipient", match: /\brecipients?\b/iu, expect: /\bdestinatarios?\b/iu, unless: [] },
  { row: "Due date", match: /\bdue dates?\b/iu, expect: /\bvencimiento\b|\bvence\b|\bvencida\b/iu, unless: [] },
  { row: "Street address", match: /\bstreet addresses?\b|\baddresses?\b/iu, expect: /\bdirecci(?:o|ó)n(?:es)?\b/iu, unless: [/\bemail addresses?\b|\bIP addresses?\b|\bweb addresses?\b/iu] },
  { row: "ZIP or postal code", match: /\bzip(?: code)?\b|\bpostal codes?\b/iu, expect: /\bc(?:o|ó)digos? postal(?:es)?\b/iu, unless: [/\.zip\b/iu] },
  { row: "Crew", match: /\bcrews?\b/iu, expect: /\bcuadrillas?\b/iu, unless: [] },
  { row: "Crew lead / Foreman", match: /\b(?:crew leads?|foreman|foremen)\b/iu, expect: /\bjefes? de cuadrilla\b|\bcapataz\b/iu, unless: [] },
  { row: "Team member", match: /\bteam members?\b/iu, expect: /\bmiembros? del equipo\b/iu, unless: [] },
  { row: "Subcontractor / sub", match: /\bsubcontractors?\b|\bsubs?\b/iu, expect: /\bsubcontratistas?\b/iu, unless: [] },
  { row: "Office", match: /\boffice\b/iu, expect: /\boficina\b/iu, unless: [/\boffice@/iu] },
  { row: "Equipment", match: /^\s*equipments?\s*$|(?:^|\b)equipment (?:maintenance|upkeep|rental|hours?|plans?)\b/iu, expect: /\bmaquinaria\b|\bherramientas\b/iu, unless: [] },
  { row: "Part (Inventory)", match: /\bparts?\b/iu, expect: /\bpartes?\b/iu, unless: [/\bpart of\b|\ba part on\b|\ba part,\b/iu] },
  { row: "Timesheet", match: /\btimesheets?\b/iu, expect: /\bhojas? de horas\b/iu, unless: [] },
  { row: "Job costing", match: /\bjob costing\b/iu, expect: /\bcosteo del trabajo\b/iu, unless: [] },
  { row: "Checklist", match: /\bchecklists?\b/iu, expect: /\blistas? de verificaci(?:o|ó)n\b|\blistas?\b/iu, unless: [] },
  { row: "Photo", match: /\bphotos?\b/iu, expect: /\bfotos?\b/iu, unless: [] },
  { row: "Materials", match: /\bmaterials?\b/iu, expect: /\bmaterial(?:es)?\b/iu, unless: [] },
  { row: "Receipt", match: /\breceipts?\b/iu, expect: /\brecibos?\b/iu, unless: [/\bread receipts?\b/iu, /\b(?:due )?on receipt\b/iu] },
  { row: "Expense", match: /\bexpenses?\b/iu, expect: /\bgastos?\b/iu, unless: [] },
  { row: "Insurance", match: /\binsurance\b/iu, expect: /\bseguros?\b/iu, unless: [] },
  { row: "Notes", match: /\bnotes\b/iu, expect: /\bnotas?\b/iu, unless: [/\bnotes (?:this|that)\b/iu] },
  { row: "Signature", match: /\bsignatures?\b/iu, expect: /\bfirmas?\b/iu, unless: [] },
  { row: "Guide", match: /\bguides?\b/iu, expect: /\bgu(?:i|í)as?\b/iu, unless: [] },
  { row: "Autopay", match: /\bautopay\b/iu, expect: /\b(?:pagos?|cobros?) autom(?:a|á)ticos?\b/iu, unless: [] },
  { row: "Tip", match: /\btips?\b/iu, expect: /\bpropinas?\b/iu, unless: [/^Tip$/, /\btips? (?:and|for|from|to|that|it)\b/iu] },
  { row: "Review (a customer's)", match: /(?:\ba|\bthe|\byour|\btheir|\bquick)\s+review\b|\breviews\b|\breview (?:requests?|asks?)\b/iu, expect: /\brese(?:n|ñ)as?\b/iu, unless: [] },
  { row: "Referral", match: /\breferrals?\b/iu, expect: /\breferidos?\b/iu, unless: [] },
  { row: "Unsubscribe", match: /\bunsubscrib(?:e|ed|es)\b/iu, expect: /cancel(?:ar|ada|o|ó).*suscripci(?:o|ó)n|cancela la suscripci(?:o|ó)n/iu, unless: [/\bunsubscribed\b/iu] },
  { row: "Showcase", match: /\bshowcases?\b/iu, expect: /\bmuestras? de trabajos?\b/iu, unless: [] },
  { row: "Deposit", match: /\bdeposits?\b/iu, expect: /\banticipos?\b|\bdep(?:o|ó)sitos?\b/iu, unless: [] },
  { row: "Balance due", match: /\bbalance due\b/iu, expect: /\bsaldo pendiente\b/iu, unless: [] },
  { row: "Change order", match: /\bchange orders?\b/iu, expect: /\b(?:o|ó)rden(?:es)? de cambio\b/iu, unless: [] },
  { row: "Warranty", match: /\bwarrant(?:y|ies)\b/iu, expect: /\bgarant(?:i|í)as?\b/iu, unless: [] },
  { row: "License (a contractor's)", match: /\blicenses?\b/iu, expect: /\blicencias?\b/iu, unless: [/\bCrewtavo Terms and License\b|\blicense page\b|\blicense text\b/iu] },
  { row: "Tax", match: /\btaxes?\b|\btax\b/iu, expect: /\bimpuestos?\b|\bfiscal\b/iu, unless: [/\btaxable\b/iu] },
  { row: "Late fee", match: /\blate fees?\b/iu, expect: /\brecargos?(?: de)? por pago tard(?:i|í)o\b/iu, unless: [] },
  { row: "Booking (a client's)", match: /\bbookings?\b/iu, expect: /\breservas?\b/iu, unless: [/\bbooking form\b/iu, /\bcrew'?s bookings\b/iu, /\bcrew bookings\b/iu, /\bbooking a time\b/iu] },
  { row: "Payment schedule", match: /\bpayment schedules?\b/iu, expect: /\bcalendarios? de pagos?\b/iu, unless: [] },
  { row: "Promo code", match: /\bpromo codes?\b/iu, expect: /\bc(?:o|ó)digos? promocional(?:es)?\b/iu, unless: [] },
  { row: "Terms and conditions", match: /\bterms(?: and conditions)?\b/iu, expect: /\bt(?:e|é)rminos(?: y condiciones)?\b/iu, unless: [/\bcontract terms\b|\bpayment terms\b|\bCrewtavo Terms\b|\bterms of service\b|\bwithin its terms\b/iu] },
  { row: "Page (of a document)", match: /\bpages?\b/iu, expect: /\bp(?:a|á)ginas?\b/iu, unless: [/\b(?:web|landing|sign-in|settings|client|home|social|page's)\b/iu, /\bpages router\b/iu] },
];

/** Wrong words that drift into the places above even when the right word would be obvious. */
const GLOSSARY_FORBIDDEN = [
  { row: "Quote", match: /\bquotes?\b/iu, forbid: /\bpresupuestos?\b/iu, unless: [/^text::Quote$/] },
  { row: "Equipment", match: /^\s*equipments?\s*$/iu, forbid: /\bequipos?\b/iu, unless: [] },
];

/** Exact keys where the glossary's word would be wrong in this screen, each read by a person. */
const GLOSSARY_ALLOW = new Set([
  // "Quote" in the rich-text editor is a quotation block, not a price quote.
  "text::Quote",
  // Measure's generic "property" is the physical parcel, and the masculine "terreno" lets its fixed sentences agree.
  "measure-place::property",
  // Measure's tips are advice, not the gratuity the glossary's Tip row is for.
  "advice::Tips",
  // The booking form's visit-length field is just "Duración": the screen is about nothing else.
  "Visit length",
  // The finished-job card's compact button is just "Hacer muestra": at 375px the grid gives it about
  // 160px, and the card's own title says which job the muestra is of.
  "Make a showcase",
  // A .zip file is the download's format, not a postal code.
  "Everything {company} keeps in Crewtavo, as one .zip file. Keep it as a copy, or take it to another app. It opens on any computer, with nothing to install.",
  "The zip couldn't be made. Try again.",
  "Without Railway, download the files as a zip for any host",
  "Download the website as a zip",
  "This Crewtavo isn't on Railway, so the zip is how the website goes out. Put those files on any static host.",
  "Zip",
  // A job's "part-time" is the working week, not an inventory part.
  "Part-time",
  "Packing the .zip…",
  "That .zip file has no calendar (.ics) files in it.",
  "That .zip has {count} calendars, and none is called {name}. Choose the calendar's own .ics file instead.",
  // Jobber's own exports and buttons are named as Jobber's English screens read.
  "Clients not in Crewtavo yet? Add Jobber's Clients export (and its Properties export) as well, and they come in first.",
  "Recurring in Jobber, but how they repeat wasn't in the files. Open each, choose Edit details, then Recurring job, and set it.",
  // A guide's review is its checking-over (revisar), not a customer's review; a guide's "job" is a role (puesto); a .zip is a file format.
  "Give a guide a review schedule in its editor to be reminded to check it's still right.",
  "{name} reviews it",
  "Saving counts as a review. The next one is due {date}.",
  "The next one is due {date}. Saving a change to its words counts as a review.",
  "A sentence or two on what this job is for.",
  "Experience, skills or licenses the job needs",
  "A file in that .zip is too big to read.",
  "That .zip file looks damaged. Download it again.",
  "That .zip file has a password. Export the calendar again without one.",
  "That .zip file is packed in a way Crewtavo can't open. Unzip it and choose the .ics file inside.",
  // Intuit's, Zoho's and Google's own field and button names (Client ID, Add Client, End-user license agreement URL), named as their English screens read.
  "Client ID",
  "Client Name",
  "Client Secret",
  "End-user license agreement URL",
  "Copy the production <strong>Client ID</strong> and <strong>Client Secret</strong> from <strong>Keys and credentials</strong>, and paste them below.",
  "Copy the <strong>Client ID</strong> and <strong>Client secret</strong> Google shows, and paste them below.",
  "Copy the <strong>Client ID</strong> and <strong>Client Secret</strong> Zoho shows, and paste them below.",
  "Open Zoho's API Console, click <strong>Add Client</strong> (or <strong>Get Started</strong>) and choose <strong>Server-based Applications</strong>.",
  // Google's \"unverified app\" screen: the app is reviewed by Google, not a customer's review.
  "Google shows an \"unverified app\" screen at sign-in until it reviews the app. That's fine for your own business: click <strong>Advanced</strong>, then continue.",
]);

const analysisEnglish = (key) => visibleText(key.includes("::") ? key.slice(key.indexOf("::") + 2) : key);
const analysisSpanish = visibleText;

export function glossaryProblemsIn(entries, rows = glossaryRows()) {
  const out = [];
  const rowNames = new Set(rows.map((row) => row.english));
  const rowSpanish = new Map(rows.map((row) => [row.english, row.spanish]));
  for (const rule of [...GLOSSARY_POSITIVE, ...GLOSSARY_FORBIDDEN]) {
    if (!rowNames.has(rule.row)) out.push(`GLOSSARY.md no longer has the row "${rule.row}" its check uses`);
  }

  // The same English row may not point at two different Spanish terms; context-specific rows need distinct English names.
  const preferred = new Map();
  for (const row of rows) {
    const name = norm(row.english);
    const before = preferred.get(name);
    if (before && norm(before) !== norm(row.spanish)) {
      // A row may spell a term out and a later row may name only its abbreviation ("Orden de compra (OC)" / "OC").
      const compatibleAbbreviation = norm(before).includes(norm(row.spanish)) || norm(row.spanish).includes(norm(before));
      if (!compatibleAbbreviation) out.push(`GLOSSARY.md gives "${row.english}" as both "${before}" and "${row.spanish}"`);
    } else {
      preferred.set(name, row.spanish);
    }
  }

  for (const entry of entries) {
    const key = entry.key;
    if (GLOSSARY_ALLOW.has(key)) continue;
    const english = analysisEnglish(key);
    const spanish = analysisSpanish(entry.spanish);
    for (const rule of GLOSSARY_POSITIVE) {
      if (!rule.match.test(english) || rule.unless.some((re) => re.test(key) || re.test(english))) continue;
      if (!rule.expect.test(norm(spanish))) out.push(`${entry.filePath}:${entry.line} "${key}": glossary says ${rule.row} is "${rowSpanish.get(rule.row)}": ${entry.spanish}`);
    }
    for (const rule of GLOSSARY_FORBIDDEN) {
      if (!rule.match.test(english) || rule.unless.some((re) => re.test(key) || re.test(english))) continue;
      if (rule.forbid.test(norm(spanish))) out.push(`${entry.filePath}:${entry.line} "${key}": glossary forbids this Spanish for ${rule.row}: ${entry.spanish}`);
    }
  }
  return out;
}

export const glossaryProblems = () => glossaryProblemsIn(catalogEntries());

// ---------------------------------------------------------------------------------------------
// Length: compact controls whose Spanish is much longer than their English
// ---------------------------------------------------------------------------------------------

const COMPACT_TAG = /^(Button|StatusPill|FilterTab|Tab|Chip|Pill|th|button|option|MenuItem|DropdownItem)$|Button$|Tab$|Pill$|Chip$/;
const COMPACT_PROPS = new Set(["label", "actionLabel", "confirmLabel", "cancelLabel", "submitLabel", "doneLabel", "saveLabel", "addLabel"]);

function directKey(node, sf) {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== "t") return null;
  const first = node.arguments[0];
  if (!first || !ts.isStringLiteralLike(first)) return null;
  let key = first.text;
  const params = node.arguments[1];
  if (params && ts.isObjectLiteralExpression(params)) {
    const context = params.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(sf).replace(/["']/g, "") === "context");
    if (context && ts.isStringLiteralLike(context.initializer)) key = `${context.initializer.text}::${key}`;
  }
  return key;
}

function compactUse(node, sf) {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isJsxAttribute(n)) {
      const name = n.name.getText(sf);
      return COMPACT_PROPS.has(name) ? `prop ${name}` : null;
    }
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = (ts.isJsxElement(n) ? n.openingElement.tagName : n.tagName).getText(sf);
      return COMPACT_TAG.test(tag) ? `element ${tag}` : null;
    }
    if (ts.isPropertyAssignment(n) && COMPACT_PROPS.has(n.name.getText(sf).replace(/["']/g, ""))) return `object ${n.name.getText(sf)}`;
    if (ts.isSourceFile(n)) return null;
  }
  return null;
}

/** Direct t() uses in compact controls. Constants resolved later can't be followed reliably, so this is a ratchet, not proof of every compact use. */
export function compactUses() {
  const uses = new Map();
  for (const file of listFiles(["apps/web/src"])) {
    const sf = parse(file);
    const visit = (node) => {
      const key = directKey(node, sf);
      if (key) {
        const use = compactUse(node, sf);
        if (use) {
          if (!uses.has(key)) uses.set(key, []);
          uses.get(key).push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} ${use}`);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return uses;
}

export function lengthProblemsIn(entries, uses = compactUses(), reviewed = new Set(LENGTH_REVIEWED), catalogLines = readCatalog().lines) {
  const lines = catalogLines;
  const byKey = new Map();
  for (const entry of entries) {
    if (!byKey.has(entry.key)) byKey.set(entry.key, []);
    byKey.get(entry.key).push(entry);
  }
  const out = [];
  for (const [key, where] of uses) {
    if (reviewed.has(key) || !lines.has(key)) continue;
    const entriesForKey = byKey.get(key) ?? [];
    // A placeholder's surrounding prepositions/articles are part of the inserted value's grammar,
    // so a stripped fragment ("anyway" from "{place} anyway") has no meaningful length ratio.
    if (/[{<]/.test(key)) continue;
    const english = visibleText(key.includes("::") ? key.slice(key.indexOf("::") + 2) : key);
    if (english.length < 3) continue;
    for (const entry of entriesForKey) {
      if (entry.form === "many") continue;
      const spanish = visibleText(entry.spanish);
      const ratio = spanish.length / english.length;
      if (ratio > 1.6 && spanish.length - english.length > 3) {
        out.push(`${entry.filePath}:${entry.line} "${key}" is ${ratio.toFixed(2)}× as long in Spanish (${english.length} → ${spanish.length} letters) in a compact control at ${where[0]}; shorten it or look at 375px and add the key to scripts/i18n-length-reviewed.mjs`);
      }
    }
  }
  return out.sort();
}

export const lengthProblems = () => lengthProblemsIn(catalogEntries());

/** Every upkeep problem, for the catalog test and for `check` when it is wired in. */
export function upkeepProblems() {
  return [...toneProblems(), ...styleProblems(), ...glossaryProblems(), ...lengthProblems()];
}
