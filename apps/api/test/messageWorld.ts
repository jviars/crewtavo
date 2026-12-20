/**
 * A small in-memory world for the tests of what clients are sent (englishMessages.test.ts pins the
 * English; spanishMessages.test.ts the Spanish): rows by table, the filters the code uses, and a
 * lawn and paving company with a client or two. The files that use it mock lib/supabase, lib/notify,
 * lib/links and the Stripe lookups themselves, since vi.mock is per file.
 */
import type { Db } from "../src/lib/supabase";

export type Row = Record<string, any>;

export function fakeDb(tables: Record<string, Row[]>) {
  const rpcs: Array<{ fn: string; args: Row }> = [];
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op = "select";
    let payload: any;
    let one: "single" | "maybe" | null = null;
    let order: Array<[string, boolean]> = [];
    let limit: number | null = null;
    const run = () => {
      const all = (tables[table] ??= []);
      let out: Row[];
      if (op === "insert") {
        out = [];
        for (const p of [payload].flat()) {
          const row = { id: crypto.randomUUID(), ...p };
          all.push(row);
          out.push(row);
        }
      } else {
        const matched = all.filter((r) => filters.every((f) => f(r)));
        if (op === "update") for (const r of matched) Object.assign(r, payload);
        else if (op === "delete") tables[table] = all.filter((r) => !matched.includes(r));
        out = matched;
      }
      out = out.map((r) => ({ ...r }));
      for (const [k, asc] of [...order].reverse()) out.sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (asc ? 1 : -1));
      if (limit !== null) out = out.slice(0, limit);
      if (one) return one === "single" && out.length !== 1 ? { data: null, error: { message: "not one row" } } : { data: out[0] ?? null, error: null };
      return { data: out, error: null };
    };
    const q: any = {
      select: () => q,
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
      neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), q),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
      not: (k: string, _op: string, v: unknown) => (filters.push((r) => (r[k] ?? null) !== v), q),
      in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), q),
      gt: (k: string, v: any) => (filters.push((r) => r[k] > v), q),
      gte: (k: string, v: any) => (filters.push((r) => r[k] >= v), q),
      lt: (k: string, v: any) => (filters.push((r) => r[k] < v), q),
      lte: (k: string, v: any) => (filters.push((r) => r[k] <= v), q),
      order: (k: string, o?: { ascending?: boolean }) => (order.push([k, o?.ascending !== false]), q),
      limit: (n: number) => ((limit = n), q),
      maybeSingle: () => ((one = "maybe"), q),
      single: () => ((one = "single"), q),
      insert: (p: unknown) => ((op = "insert"), (payload = p), q),
      upsert: (p: unknown) => ((op = "insert"), (payload = p), q),
      update: (p: unknown) => ((op = "update"), (payload = p), q),
      delete: () => ((op = "delete"), q),
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject),
    };
    return q;
  };
  const db = {
    from,
    rpc: async (fn: string, args: Row) => {
      rpcs.push({ fn, args });
      return { data: null, error: null };
    },
  };
  return { db: db as unknown as Db, tables, rpcs };
}

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const CO = id(1);
export const PAT = id(10);
export const MO = id(11);
export const QUOTE = id(20);
export const INVOICE = id(30);
export const VISIT = id(40);
export const REQUEST = id(50);
export const CHARGE = id(60);
export const CARD = id(70);
export const JOB = id(80);
export const AGREEMENT = id(90);

export const env = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  SUPABASE_SECRET_KEY: "sb_secret_test",
  ENCRYPTION_KEY: btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i * 7))),
  APP_URL: "https://ops.example.com",
};
export const BASE = "https://ops.example.com";

export interface WorldOptions {
  /** clients.locale for Pat, and companies.settings.locale. */
  clientLocale?: string | null;
  companyLocale?: string | null;
  preset?: string;
  settings?: Row;
  client?: Row;
  tables?: Record<string, Row[]>;
}

const TERMS = "We charge the card on file after each visit is done. You'll get a receipt each time. Turn it off anytime from your client page or by calling us.";

/** A company, Pat Lee (an email, a phone) and the rows the sends read. */
export function world(options: WorldOptions = {}) {
  const company = {
    id: CO, name: "Ridge Paving", email: "office@ridge.example", phone: "540-555-0100", address: { line1: "1 Main St", city: "Radford", region: "VA", postal_code: "24141" },
    currency: "USD", timezone: "America/New_York", country: "US", trade_preset: options.preset ?? "paving",
    settings: {
      hub_tips: true,
      autopay: { enabled: true, terms: TERMS, terms_version: "v1", timing: "end_of_day", days: null, max_amount: 500, receipts: true, jobs_default: true, card_required: false },
      ...(options.companyLocale ? { locale: options.companyLocale } : {}),
      ...options.settings,
    },
  };
  const pat = { id: PAT, company_id: CO, display_name: "Pat Lee", email: "pat@example.com", phone: "+15405550101", sms_opt_out_at: null, locale: options.clientLocale ?? null, ...options.client };
  const embeddedClient = { display_name: pat.display_name, email: pat.email, phone: pat.phone, locale: pat.locale };
  const tables: Record<string, Row[]> = {
    companies: [company],
    clients: [pat],
    client_contacts: [],
    sms_stops: [],
    sms_told: [],
    messages: [],
    stripe_invoices: [],
    autopay_charges: [],
    hub_opens: [],
    ...options.tables,
  };
  return { ...fakeDb(tables), company, pat, embeddedClient };
}

export const card = (values: Row = {}) => ({
  id: CARD, company_id: CO, client_id: PAT, type: "card", brand: "visa", last4: "4242", bank_name: null, wallet: null, exp_month: 8, exp_year: 2028,
  status: "active", is_default: true, source: "hub", saved_via: "client", created_at: "2026-10-31T14:00:00Z", stripe_payment_method_id: "pm_1", stripe_customer_id: "cus_1", livemode: true, stripe_account: "acct_1", ...values,
});
