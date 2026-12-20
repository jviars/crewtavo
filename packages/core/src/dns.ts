/**
 * Where a domain's DNS is managed and how to add a record there (Settings → Web address): the
 * provider is recognized from the domain's nameservers, and its steps are filled in with each
 * record to add. The shared types (DnsProvider) and address helpers live in address.ts.
 */
import type { AddressPlatform, DnsProvider } from "./address";
import { msg, t } from "./i18n";

export const DNS_PROVIDERS: DnsProvider[] = [
  {
    id: "cloudflare",
    label: "Cloudflare", // i18n-ignore
    match: ["ns.cloudflare.com"],
    dnsUrl: "https://dash.cloudflare.com/",
    steps: [
      msg("Open your domain, then DNS → Records."),
      msg("Press Add record and choose {type}."),
      msg("Type {host} as the Name and {value} as the Target (Content for TXT)."),
      msg("For a CNAME, set Proxy status to DNS only (grey cloud). Press Save."),
    ],
    hostNote: msg("Cloudflare takes either the part before your domain (crm) or the whole address (crm.example.com). For the domain itself, type @."),
    rootCname: true,
    // {host_gets} is whoever gets the certificate: Railway, or the business's own server (providerNote).
    note: msg("Keep the record DNS only (grey cloud), not Proxied (orange cloud). {host_gets} the HTTPS certificate itself, and the orange cloud needs extra SSL settings to work with it."),
  },
  {
    id: "godaddy",
    label: "GoDaddy", // i18n-ignore
    match: ["domaincontrol.com"],
    dnsUrl: "https://dcc.godaddy.com/control/portfolio",
    steps: [
      msg("Open Domain Portfolio, choose your domain, then DNS."),
      msg("Press Add New Record and choose {type}."),
      msg("Type {host} as the Name and {value} as the Value, then press Save."),
    ],
    hostNote: msg("GoDaddy adds your domain to the Name itself: type just the part before it (crm, not crm.example.com). For the domain itself, type @."),
    rootCname: false,
  },
  {
    id: "namecheap",
    label: "Namecheap", // i18n-ignore
    match: ["registrar-servers.com"],
    dnsUrl: "https://ap.www.namecheap.com/domains/list/",
    steps: [
      msg("Open Domain List, press Manage next to your domain, then Advanced DNS."),
      msg("Press Add New Record and choose {type} Record."),
      msg("Type {host} as the Host and {value} as the Value (Target for a CNAME), then press the tick to save."),
    ],
    hostNote: msg("Namecheap adds your domain to the Host itself: type just the part before it (crm, not crm.example.com). For the domain itself, type @."),
    rootCname: true,
    note: msg("For the domain itself, choose ALIAS Record instead of CNAME Record."),
  },
  {
    id: "squarespace",
    label: "Squarespace", // i18n-ignore
    match: ["squarespacedns.com", "googledomains.com"],
    dnsUrl: "https://account.squarespace.com/domains",
    steps: [
      msg("Open Domains, choose your domain, then DNS → DNS Settings."),
      msg("Under Custom records, press Add record and choose {type}."),
      msg("Type {host} as the Host and {value} as the Data, then press Save."),
    ],
    hostNote: msg("Squarespace adds your domain to the Host itself: type just the part before it (crm, not crm.example.com). For the domain itself, type @."),
    rootCname: false,
    note: msg("Domains bought from Google Domains moved to Squarespace, so they're managed there now."),
  },
  {
    id: "route53",
    label: "Amazon Route 53", // i18n-ignore
    // ns-123.awsdns-45.com, .net, .org or .co.uk
    match: ["awsdns-"],
    dnsUrl: "https://console.aws.amazon.com/route53/v2/hostedzones",
    steps: [
      msg("Open Hosted zones and choose your domain."),
      msg("Press Create record, type {host} in Record name and choose {type} as the Record type."),
      msg("Put {value} in Value and press Create records."),
    ],
    hostNote: msg("Route 53 adds your domain to the Record name itself: type just the part before it (crm, not crm.example.com). For the domain itself, leave it empty."),
    rootCname: false,
  },
  {
    id: "hostinger",
    label: "Hostinger", // i18n-ignore
    match: ["dns-parking.com", "hostinger.com"],
    dnsUrl: "https://hpanel.hostinger.com/domains",
    steps: [
      msg("Open Domains, press Manage next to your domain, then DNS / Nameservers."),
      msg("Choose {type} as the Type, type {host} as the Name and put {value} in the Target or Points to box."),
      msg("Press Add Record."),
    ],
    hostNote: msg("Hostinger adds your domain to the Name itself: type just the part before it (crm, not crm.example.com). For the domain itself, type @."),
    rootCname: false,
  },
  {
    id: "ionos",
    label: "IONOS", // i18n-ignore
    // ns1045.ui-dns.com, .de, .org or .biz
    match: ["ui-dns."],
    dnsUrl: "https://my.ionos.com/domains",
    steps: [
      msg("Open Domains & SSL, choose your domain, then the DNS tab."),
      msg("Press Add record and choose {type}."),
      msg("Type {host} as the Host name and {value} as Points to (Value for TXT), then press Save."),
    ],
    hostNote: msg("IONOS adds your domain to the Host name itself: type just the part before it (crm, not crm.example.com). For the domain itself, type @."),
    rootCname: false,
  },
  {
    id: "porkbun",
    label: "Porkbun", // i18n-ignore
    match: ["porkbun.com"],
    dnsUrl: "https://porkbun.com/account/domainsSpeedy",
    steps: [
      msg("Open Domain Management, hover over your domain and press DNS."),
      msg("Choose {type} as the Type, type {host} as the Host and {value} as the Answer."),
      msg("Press Add."),
    ],
    hostNote: msg("Porkbun adds your domain to the Host itself: type just the part before it (crm, not crm.example.com). For the domain itself, leave it empty."),
    rootCname: false,
  },
  {
    id: "wix",
    label: "Wix", // i18n-ignore
    match: ["wixdns.net"],
    dnsUrl: "https://www.wix.com/account/domains",
    steps: [
      msg("Open Domains, press ⋯ next to your domain and choose Manage DNS Records."),
      msg("In the {type} section, press + Add Record."),
      msg("Type {host} as the Host Name and {value} as the Value, then press Save."),
    ],
    hostNote: msg("Wix adds your domain to the Host Name itself: type just the part before it (crm, not crm.example.com). For the domain itself, leave it empty (not @)."),
    rootCname: false,
  },
  {
    id: "bluehost",
    label: "Bluehost", // i18n-ignore
    match: ["bluehost.com"],
    dnsUrl: "https://www.bluehost.com/my-account/login",
    steps: [
      msg("Open Domains, choose your domain, then the DNS tab."),
      msg("Press + Add record and choose {type}."),
      msg("Type {host} as the Host Record and {value} as Points To (or Value), then press Add."),
    ],
    hostNote: msg("Bluehost adds your domain to the Host Record itself: type just the part before it (crm, not crm.example.com). For the domain itself, type @."),
    rootCname: false,
  },
  {
    id: "networksolutions",
    label: "Network Solutions", // i18n-ignore
    match: ["worldnic.com"],
    dnsUrl: "https://www.networksolutions.com/my-account/login",
    steps: [
      msg("Open Domains, press Manage next to your domain, then the DNS tab."),
      msg("Press + Add Record and choose {type}."),
      msg("Under Refers to, choose Other Host and type {host} as the Host Name. Put {value} in the Alias to box (TXT Value for TXT) and press Add."),
    ],
    hostNote: msg("Network Solutions adds your domain to the Host Name itself: type just the part before it (crm, not crm.example.com). For the domain itself, choose @ under Refers to."),
    rootCname: false,
  },
  {
    id: "dnsimple",
    label: "DNSimple", // i18n-ignore
    // ns1.dnsimple.com, or ns1.dnsimple-edge.com, .net, .io and .org
    match: ["dnsimple.com", "dnsimple-edge."],
    dnsUrl: "https://app.dnsimple.com/",
    steps: [
      msg("Open your domain from Domain Names, then press Record editor."),
      msg("Press Add record and choose {type}."),
      msg("Type {host} as the Name and {value} as the Content, then press Add Record."),
    ],
    hostNote: msg("DNSimple adds your domain to the Name itself: type just the part before it (crm, not crm.example.com). For the domain itself, leave it empty."),
    rootCname: true,
    note: msg("For the domain itself, choose ALIAS instead of CNAME."),
  },
  {
    id: "namecom",
    label: "Name.com", // i18n-ignore
    match: ["name.com"],
    dnsUrl: "https://www.name.com/account/domain",
    steps: [
      msg("Open My Domains, choose your domain, then Manage DNS Records."),
      msg("Choose {type} as the Type, type {host} as the Host and {value} as the Answer."),
      msg("Press Add Record."),
    ],
    hostNote: msg("Name.com adds your domain to the Host itself: type just the part before it (crm, not crm.example.com). For the domain itself, leave it empty."),
    rootCname: false,
  },
  {
    id: "hover",
    label: "Hover", // i18n-ignore
    match: ["hover.com"],
    dnsUrl: "https://www.hover.com/control_panel/domains",
    steps: [
      msg("Open your domain, then the DNS tab."),
      msg("Press Add A Record and choose {type}."),
      msg("Type {host} as the Hostname and {value} as the Target Name (Value for TXT), then press Add Record."),
    ],
    hostNote: msg("Hover adds your domain to the Hostname itself: type just the part before it (crm, not crm.example.com). For the domain itself, type @."),
    rootCname: false,
  },
  {
    id: "vercel",
    label: "Vercel", // i18n-ignore
    match: ["vercel-dns.com"],
    dnsUrl: "https://vercel.com/dashboard/domains",
    steps: [
      msg("Open Domains and choose your domain."),
      msg("Under DNS Records, type {host} as the Name, choose {type} and put {value} as the Value."),
      msg("Press Add."),
    ],
    hostNote: msg("Vercel adds your domain to the Name itself: type just the part before it (crm, not crm.example.com). For the domain itself, leave it empty."),
    rootCname: false,
  },
  {
    id: "digitalocean",
    label: "DigitalOcean", // i18n-ignore
    match: ["digitalocean.com"],
    dnsUrl: "https://cloud.digitalocean.com/networking/domains",
    steps: [
      msg("Open Networking → Domains and choose your domain."),
      msg("Pick the {type} tab and type {host} as the Hostname."),
      msg("Put {value} in the next box and press Create Record."),
    ],
    hostNote: msg("DigitalOcean adds your domain to the Hostname itself: type just the part before it (crm, not crm.example.com). For the domain itself, type @."),
    rootCname: false,
  },
  // Last: nsone.net is NS1's, which Squarespace and others run on too, so their own names come first.
  {
    id: "netlify",
    label: "Netlify", // i18n-ignore
    // Not nsone.net: Netlify shares it with Squarespace and other NS1 customers.
    match: ["netlifydns.com"],
    dnsUrl: "https://app.netlify.com/",
    steps: [
      msg("Open Domains in your Netlify team and choose your domain."),
      msg("Press Add new record and choose {type}."),
      msg("Type {host} as the Name and {value} as the Value, then press Save."),
    ],
    hostNote: msg("Netlify adds your domain to the Name itself: type just the part before it (crm, not crm.example.com). For the domain itself, type @."),
    rootCname: false,
  },
];

export const GENERIC_DNS_PROVIDER: DnsProvider = {
  id: "other",
  label: msg("Your DNS provider"),
  match: [],
  dnsUrl: null,
  steps: [
    msg("Sign in where your domain's DNS is managed (usually where you bought the domain) and open its DNS settings. They may be called DNS records, Zone editor or Advanced DNS."),
    msg("Add a new {type} record."),
    msg("Type {host} in the Name or Host box and {value} in the Value, Target or Points to box, then save."),
  ],
  hostNote: msg("Most providers add your domain to the name themselves: type just the part before it (crm, not crm.example.com), or @ for the domain itself. If the record ends up as crm.example.com.example.com, take your domain off the end."),
  rootCname: false,
};

/** A `match` entry is a suffix at a label boundary; one ending in "." or "-" (ui-dns., awsdns-) can start any label, for hosts spread over several endings. */
function fits(nameserver: string, entry: string): boolean {
  const name = `.${nameserver}`;
  return /[.-]$/.test(entry) ? name.includes(`.${entry}`) : name.endsWith(`.${entry}`);
}

/** Who hosts a domain's DNS, from its nameservers (an NS lookup). */
export function providerForNameservers(nameservers: string[]): DnsProvider {
  const names = nameservers.map((ns) => ns.trim().toLowerCase().replace(/\.$/, ""));
  return DNS_PROVIDERS.find((p) => p.match.some((entry) => names.some((ns) => fits(ns, entry)))) ?? GENERIC_DNS_PROVIDER;
}

export function providerById(id: string | null | undefined): DnsProvider {
  return DNS_PROVIDERS.find((p) => p.id === id) ?? GENERIC_DNS_PROVIDER;
}

/** Cloudflare's "create token" page, filled in: Zone read and DNS edit, named Crewtavo. */
export function cloudflareTokenUrl(): string {
  const permissions = JSON.stringify([{ key: "dns", type: "edit" }, { key: "zone", type: "read" }]);
  return `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(permissions)}&accountId=*&zoneId=all&name=Crewtavo`;
}

/**
 * A provider's note for where this Crewtavo runs: Railway is only named on Railway. Anywhere else
 * the business's own server gets the certificate (Caddy, in the steps the screen gives).
 */
export function providerNote(provider: DnsProvider, platform: AddressPlatform): string | null {
  if (!provider.note) return null;
  const hostGets = platform === "railway" ? t("Railway sets up") : t("Your server sets up");
  return t(provider.note, { host_gets: hostGets });
}

/** A provider step with the record put in. `unknown` stands in for a value only the owner can see (Railway's, or their server's address). */
export function fillStep(step: string, record: { type: string; host: string; value: string | null }, unknown = t("the value Railway shows")): string {
  const values: Record<string, string> = { type: record.type, host: record.host, value: record.value ?? unknown };
  // The step is a msg() constant: its language is chosen here, where it's shown, then the record goes in.
  return t(step).replace(/\{(type|host|value)\}/g, (_, key: string) => values[key]);
}
