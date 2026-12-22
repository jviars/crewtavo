/**
 * The page reader's limits (services/webReader.ts, the handoff): https only, nothing private or
 * with a password in the link, text pages only, 5 MB at most, each redirect checked again, and the
 * page's own text as Markdown with its links kept. The internet is faked as in chatLinks.test.ts.
 */
import dns from "node:dns";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { gzipSync } from "node:zlib";
import { isIP, type AddressInfo, type LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOST_PAGE_CHARS } from "../src/lib/pageText";
import { pageProblemWords } from "../src/assistant-tools/web";
import { logosSafely, setPageWorker } from "../src/services/files/pageProcess";
import { PageProblem, readWebPage } from "../src/services/webReader";

const internet = vi.hoisted(() => ({
  requests: [] as string[],
  ports: { http: 0, https: 0 },
  KEY: `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgcG2Qxe/EWmbkmAVP
88oqvApREAb/8X8fu4GiynvpJ2ShRANCAATqaUXV8kbtVRR96IaW73eGMEunCaA4
B4iOa57TK5CncFpCJ3TXTHIGHyQGG3rYNDALn6xC46xfYnIQFoUEzFui
-----END PRIVATE KEY-----`,
  CERT: `-----BEGIN CERTIFICATE-----
MIIBtjCCAVygAwIBAgIUZKbcdnwzrXP9OEjE5k29Wgktun0wCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUY2FsZW5kYXIuZXhhbXBsZS5jb20wIBcNMjYxMDE4MDUwMTA3
WhgPMjEyNjA5MjQwNTAxMDdaMB8xHTAbBgNVBAMMFGNhbGVuZGFyLmV4YW1wbGUu
Y29tMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE6mlF1fJG7VUUfeiGlu93hjBL
pwmgOAeIjmue0yuQp3BaQid010xyBh8kBht62DQwC5+sQuOsX2JyEBaFBMxboqN0
MHIwHQYDVR0OBBYEFJnUFQIorgFzW+VGFcJ02rjk1MFjMB8GA1UdIwQYMBaAFJnU
FQIorgFzW+VGFcJ02rjk1MFjMB8GA1UdEQQYMBaCFGNhbGVuZGFyLmV4YW1wbGUu
Y29tMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZIzj0EAwIDSAAwRQIgPJUo81jJVB5b
9Pfp7Uc+XMUudig54jnSm9MXfYwlENICIQDF8I5sE3ikHpmALQC2j7EhJNhQFuvi
XkTVq3/Yn0mwYw==
-----END CERTIFICATE-----`,
}));

const onThisMachine = (lookup: LookupFunction): LookupFunction => (host, options, done) =>
  lookup(host, options, (error, address, family) =>
    error ? done(error, address, family) : done(null, Array.isArray(address) ? address.map(() => ({ address: "127.0.0.1", family: 4 })) : "127.0.0.1", 4));

vi.mock("node:http", async (importOriginal) => {
  const http = await importOriginal<typeof import("node:http") & { default: typeof import("node:http") }>();
  const request = (url: URL, options: Record<string, unknown>, callback: (response: IncomingMessage) => void) =>
    http.request(url, { ...options, port: internet.ports.http, lookup: onThisMachine(options.lookup as LookupFunction) }, callback);
  return { ...http, request, default: { ...http.default, request } };
});
vi.mock("node:https", async (importOriginal) => {
  const https = await importOriginal<typeof import("node:https") & { default: typeof import("node:https") }>();
  // Hostnames aren't verified in the fake (its one cert covers one name): the address checks under test run before TLS either way.
  const request = (url: URL, options: Record<string, unknown>, callback: (response: IncomingMessage) => void) =>
    https.request(url, { ...options, port: internet.ports.https, rejectUnauthorized: false, lookup: onThisMachine(options.lookup as LookupFunction) }, callback);
  return { ...https, request, default: { ...https.default, request } };
});

const names = new Map<string, string[]>();
function answer(host: string, options: { all?: boolean }, callback: (error: Error | null, address?: unknown, family?: number) => void) {
  const found = names.get(host)?.map((address) => ({ address, family: isIP(address) }));
  if (!found) return callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" }));
  if (options.all) callback(null, found);
  else callback(null, found[0]!.address, found[0]!.family);
}

type Page = { status?: number; headers?: Record<string, string>; body?: string | Buffer };
let pages: Record<string, Page> = {};
const agents: string[] = [];
const serve = (req: IncomingMessage, res: ServerResponse) => {
  internet.requests.push(`${req.headers.host?.replace(/:\d+$/, "")}${req.url}`);
  agents.push(String(req.headers["user-agent"] ?? ""));
  const page = pages[req.url ?? ""] ?? pages[req.url?.split("?")[0] ?? ""] ?? { status: 404, body: "Not found" };
  res.writeHead(page.status ?? 200, { "Content-Type": "text/html; charset=utf-8", ...page.headers }).end(page.body ?? "");
};
const plain = createServer(serve);
const secure = createSecureServer({ key: internet.KEY, cert: internet.CERT }, serve);
const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));

beforeAll(async () => {
  internet.ports.http = await listen(plain);
  internet.ports.https = await listen(secure);
});
afterAll(() => {
  for (const server of [plain, secure]) {
    server.closeAllConnections();
    server.close();
  }
});
beforeEach(() => {
  names.set("news.example.com", ["203.0.113.20"]);
  vi.spyOn(dns, "lookup").mockImplementation(answer as unknown as typeof dns.lookup);
  pages = {};
  internet.requests.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  names.clear();
});

const signal = () => AbortSignal.timeout(5000);
const PAGE = `<!doctype html><html><head><title>Copper repipe cost guide</title></head><body>
<nav>menu that shouldn't survive</nav>
<article><h1>What a repipe costs</h1><p>A whole-house repipe runs <strong>$4,000 to $15,000</strong> depending on size.</p>
<p>See <a href="https://news.example.com/other">the other guide</a> for details.</p>
<script>never</script><img src="x.png" alt="A row of copper pipes"></article></body></html>`;

describe("reading a page", () => {
  it("reads the main text as Markdown, links kept and chrome out", async () => {
    pages["/guide"] = { body: PAGE };
    const page = await readWebPage("https://news.example.com/guide", signal());
    expect(page.title).toBe("Copper repipe cost guide");
    expect(page.text).toContain("$4,000 to $15,000");
    expect(page.text).toContain("[the other guide](https://news.example.com/other)");
    expect(page.text).not.toContain("menu that shouldn't survive");
    expect(page.text).not.toContain("never");
    // A picture is its alt words only.
    expect(page.text).toContain("A row of copper pipes");
    expect(page.text).not.toContain("x.png");
  });

  it("reads plain text as it is", async () => {
    pages["/notes.txt"] = { headers: { "Content-Type": "text/plain" }, body: "line one\nline two" };
    const page = await readWebPage("https://news.example.com/notes.txt", signal());
    expect(page.text).toBe("line one\nline two");
  });

  it("a gzipped page is read", async () => {
    pages["/zipped"] = { headers: { "Content-Encoding": "gzip" }, body: gzipSync(PAGE) };
    const page = await readWebPage("https://news.example.com/zipped", signal());
    expect(page.text).toContain("$4,000 to $15,000");
  });
});

describe("the limits", () => {
  it("https only: never http, ftp or a file", async () => {
    for (const link of ["http://news.example.com/guide", "ftp://news.example.com/x", "file:///etc/passwd"]) {
      await expect(readWebPage(link, signal())).rejects.toMatchObject({ kind: "private" });
    }
    expect(internet.requests.length).toBe(0);
  });

  it("never a private network, however it's written", async () => {
    for (const link of ["https://localhost/", "https://127.0.0.1/", "https://10.0.0.5/", "https://192.168.1.1/", "https://169.254.169.254/latest/", "https://[::1]/", "https://printer.local/"]) {
      await expect(readWebPage(link, signal())).rejects.toMatchObject({ kind: "private" });
    }
    expect(internet.requests.length).toBe(0);
  });

  it("never a link with a password in it", async () => {
    await expect(readWebPage("https://me:secret@news.example.com/guide", signal())).rejects.toMatchObject({ kind: "password" });
    expect(internet.requests.length).toBe(0);
  });

  it("a missing page says missing, another status unreachable", async () => {
    pages["/gone"] = { status: 404, body: "no" };
    await expect(readWebPage("https://news.example.com/gone", signal())).rejects.toMatchObject({ kind: "missing" });
    pages["/troubled"] = { status: 500, body: "no" };
    await expect(readWebPage("https://news.example.com/troubled", signal())).rejects.toMatchObject({ kind: "unreachable" });
  });

  it("not a text page is never read", async () => {
    pages["/file.pdf"] = { headers: { "Content-Type": "application/pdf" }, body: "%PDF-1.4" };
    await expect(readWebPage("https://news.example.com/file.pdf", signal())).rejects.toMatchObject({ kind: "not_text" });
    pages["/photo.png"] = { headers: { "Content-Type": "image/png" }, body: "x" };
    await expect(readWebPage("https://news.example.com/photo.png", signal())).rejects.toMatchObject({ kind: "not_text" });
  });

  it("follows redirects, each checked again, and gives up on a loop", async () => {
    pages["/start"] = { status: 302, headers: { location: "/middle" }, body: "" };
    pages["/middle"] = { status: 301, headers: { location: "https://news.example.com/guide" }, body: "" };
    pages["/guide"] = { body: PAGE };
    const page = await readWebPage("https://news.example.com/start", signal());
    expect(page.url).toBe("https://news.example.com/guide");
    expect(page.text).toContain("$4,000 to $15,000");
    // A redirect into a private network is never followed.
    pages["/sneaky"] = { status: 302, headers: { location: "https://192.168.1.1/inside" }, body: "" };
    await expect(readWebPage("https://news.example.com/sneaky", signal())).rejects.toMatchObject({ kind: "private" });
    // And a loop is given up on.
    pages["/loop"] = { status: 302, headers: { location: "/loop" }, body: "" };
    await expect(readWebPage("https://news.example.com/loop", signal())).rejects.toMatchObject({ kind: "redirects" });
  });

  it("a page over 5 MB is too big, and a long one is cut with a note", async () => {
    pages["/huge"] = { headers: { "Content-Type": "text/html" }, body: `<html><body><p>${"word ".repeat(1_200_000)}</p></body></html>` };
    await expect(readWebPage("https://news.example.com/huge", signal())).rejects.toMatchObject({ kind: "too_big" });
    pages["/long"] = { body: `<html><body><article><p>${"word ".repeat(5000)}</p></article></body></html>` };
    const page = await readWebPage("https://news.example.com/long", signal());
    expect(page.cut).toBe(true);
    expect(page.text.length).toBeLessThanOrEqual(MOST_PAGE_CHARS);
  });

  it("reads the bare words of a page that can't be made Markdown, one made of frames", async () => {
    pages["/frames"] = { body: '<html><head><title>Hillside Lawn Supply</title></head><frameset cols="20%,80%"><frame src="menu.html"><noframes>Call us for a price on mulch.</noframes></frameset></html>' };
    const page = await readWebPage("https://news.example.com/frames", signal());
    expect(page.title).toBe("Hillside Lawn Supply");
    expect(page.text).toContain("Call us for a price on mulch.");
  });

  it("introduces itself honestly", async () => {
    pages["/guide"] = { body: PAGE };
    await readWebPage("https://news.example.com/guide", signal());
    expect(agents[0]).toContain("Crewtavo-Assistant");
  });
});

describe("the process a page is read in", () => {
  const STAND_IN = new URL("./fixtures/page-process.mjs", import.meta.url);
  let folder: string;
  /** The pages it has begun on. */
  const begun = () => (existsSync(join(folder, "begun")) ? readFileSync(join(folder, "begun"), "utf8").trim().split("\n") : []);
  /** Waits until no slow page is being read any more: a process that's still going leaves marks. */
  const quiet = () =>
    vi.waitFor(
      async () => {
        const size = () => (existsSync(join(folder, "going")) ? statSync(join(folder, "going")).size : 0);
        const before = size();
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(size()).toBe(before);
      },
      { timeout: 5000 },
    );
  const read = (what: string, when = AbortSignal.timeout(25_000)) => {
    pages[`/${what}`] = { body: `${what}|${folder}` };
    return readWebPage(`https://news.example.com/${what}`, when);
  };
  const failed = (page: Promise<unknown>) => page.then(() => "read", (error: unknown) => error);

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "slow-page-"));
  });
  afterEach(() => {
    setPageWorker(null);
    rmSync(folder, { recursive: true, force: true });
  });

  it("is stopped when its time is up, and the server goes on meanwhile", async () => {
    setPageWorker(STAND_IN, 1000);
    let ticks = 0;
    const clock = setInterval(() => ticks++, 20);
    const problem = await failed(read("slow"));
    clearInterval(clock);
    expect(problem).toMatchObject({ name: "PageProblem", kind: "unreadable" });
    expect(pageProblemWords(problem)).toMatch(/too much time or memory.*won't help/);
    expect(ticks).toBeGreaterThan(5);
    await quiet();
  }, 30_000);

  it("isn't begun on once nobody's waiting for the page, and one under way is stopped", async () => {
    setPageWorker(STAND_IN, 25_000);
    const [first, second, third] = [new AbortController(), new AbortController(), new AbortController()];
    const slow = [failed(read("slow1", first.signal)), failed(read("slow2", second.signal))];
    await vi.waitFor(() => expect(begun()).toHaveLength(2), { timeout: 20_000 });
    // Both places are taken, so these two wait their turn.
    const waiting = failed(read("slow3", third.signal));
    const fine = read("fine");
    await vi.waitFor(() => expect(internet.requests).toHaveLength(4));
    await new Promise((resolve) => setTimeout(resolve, 200));
    third.abort(new Error("given up"));
    expect(await waiting).toMatchObject({ message: "given up" });
    first.abort(new Error("stopped"));
    expect((await fine).text).toBe("the fine page");
    second.abort(new Error("stopped too"));
    expect(await Promise.all(slow)).toMatchObject([{ message: "stopped" }, { message: "stopped too" }]);
    await quiet();
    expect(begun().sort()).toEqual(["fine", "slow1", "slow2"]);
  }, 40_000);

  it("isn't blamed on the page when the fault is the server's own", async () => {
    setPageWorker(STAND_IN);
    const problem = await failed(read("exit"));
    expect(problem).toBeInstanceOf(Error);
    expect(problem).not.toBeInstanceOf(PageProblem);
  }, 30_000);

  describe("built as the server has it", () => {
    const out = mkdtempSync(join(tmpdir(), "page-worker-"));
    beforeAll(async () => {
      const { build } = await import("esbuild");
      await build({
        entryPoints: [fileURLToPath(new URL("../src/services/files/pageWorker.ts", import.meta.url))],
        outfile: join(out, "page-worker.mjs"),
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node22",
        logLevel: "warning",
        banner: { js: "import { createRequire as __testCreateRequire } from 'node:module'; const require = __testCreateRequire(import.meta.url);" },
      });
    }, 60_000);
    beforeEach(() => setPageWorker(pathToFileURL(join(out, "page-worker.mjs"))));
    afterAll(() => rmSync(out, { recursive: true, force: true }));

    it("reads a page as it's read here", async () => {
      pages["/guide"] = { body: PAGE };
      const there = await readWebPage("https://news.example.com/guide", AbortSignal.timeout(25_000));
      setPageWorker(null);
      expect(there).toEqual(await readWebPage("https://news.example.com/guide", signal()));
      expect(there.text).toContain("$4,000 to $15,000");
    }, 30_000);

    it("is all that ends when a page takes more memory than there is", async () => {
      // On a thread, this one took the whole server with it.
      const page = "<p>a".repeat(1_200_000);
      pages["/greedy"] = { body: page };
      expect(await failed(readWebPage("https://news.example.com/greedy", AbortSignal.timeout(25_000)))).toMatchObject({ kind: "unreadable" });
      await expect(logosSafely(page, "https://news.example.com/", AbortSignal.timeout(25_000))).rejects.toMatchObject({ name: "UnreadablePage" });
    }, 60_000);
  });
});
