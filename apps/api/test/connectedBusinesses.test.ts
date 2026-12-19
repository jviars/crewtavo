/**
 * Connected businesses (services/connections.ts, connectionWork.ts, routes/connect.ts): the parts
 * that keep a connection to itself. A message's signature holds only for its secret, its connection,
 * its path, its exact bytes and five minutes; the address proof answers only for its own nonce, pair
 * and inviter; the check code both sides compare agrees only for the same secret and pair; a connection takes only the messages its state allows; what a peer names is cut down to
 * plain words; addresses outside https on the internet aren't called in production; busy times go
 * out merged, so they say nothing but when. The end-to-end flow between two companies is checked
 * against a running stack by hand (docs/connected-businesses.md says how) and the database's rules in
 * supabase/tests/connected_businesses_test.sql.
 */
import { createHmac } from "node:crypto";
import { makeInviteCode, readInviteCode } from "@crewtavo/core/connections";
import { describe, expect, it } from "vitest";
import { receivable } from "../src/routes/connect";
import { allowsFrom, confirmProof, connectionCheckCode, connectSignatureOk, oneLine, ownConnectionAddress, peerAddressProblem, plainText, sendable, signConnect } from "../src/services/connections";
import { mergeBusy } from "../src/services/connectionWork";

const SECRET = "s".repeat(43);
const TO = "6b0f8c1e-6f0e-4d8e-9b1e-0f5b2d3c4a51";
const FROM = "0c7e2a4d-3b1f-4e6a-8d9c-5f2b1a0e3d47";
const PATH = "/api/connect/v1/message";
const BODY = JSON.stringify({ v: 1, id: "1d1f4b9e-2c66-4c1a-9a8c-0f4a3d2e1b10", type: "message.new", sent_at: "", data: { body: "hi" } });
const now = 1_800_000_000;

describe("a message's signature", () => {
  it("matches the protocol as written: HMAC-SHA256 over the protocol, time, connection, path and body", async () => {
    const expected = createHmac("sha256", SECRET).update(`crewtavo-connect/1\n${now}\n${TO}\n${PATH}\n${BODY}`).digest("hex");
    expect(await signConnect(SECRET, now, TO, PATH, BODY)).toBe(`t=${now},v1=${expected}`);
  });

  it("holds for its own secret, connection, path, body and time", async () => {
    const header = await signConnect(SECRET, now, TO, PATH, BODY);
    expect(await connectSignatureOk(SECRET, header, TO, PATH, BODY, now)).toBe(true);
    expect(await connectSignatureOk(SECRET, header, TO, PATH, BODY, now + 299)).toBe(true);
  });

  it("fails for anything else", async () => {
    const header = await signConnect(SECRET, now, TO, PATH, BODY);
    expect(await connectSignatureOk("t".repeat(43), header, TO, PATH, BODY, now)).toBe(false);
    expect(await connectSignatureOk(SECRET, header, "00000000-0000-4000-8000-000000000000", PATH, BODY, now)).toBe(false);
    expect(await connectSignatureOk(SECRET, header, TO, "/api/connect/v1/accept", BODY, now)).toBe(false);
    expect(await connectSignatureOk(SECRET, header, TO, PATH, BODY.replace("hi", "ho"), now)).toBe(false);
    expect(await connectSignatureOk(SECRET, header, TO, PATH, `${BODY} `, now)).toBe(false);
    // Five minutes either way, and no more.
    expect(await connectSignatureOk(SECRET, header, TO, PATH, BODY, now + 301)).toBe(false);
    expect(await connectSignatureOk(SECRET, header, TO, PATH, BODY, now - 301)).toBe(false);
  });

  it("refuses headers that aren't one", async () => {
    for (const header of [undefined, "", "t=1,v1=00", `t=${now}`, `v1=${"a".repeat(64)}`, `t=${now},v1=${"g".repeat(64)}`, `t=${now},v1=${"a".repeat(64)},v1=${"b".repeat(64)}`, ` t=${now},v1=${"a".repeat(64)}`]) {
      expect(await connectSignatureOk(SECRET, header, TO, PATH, BODY, now)).toBe(false);
    }
  });
});

describe("the address proof", () => {
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";
  const inviter = "https://inviter.example.com";

  it("answers only for its own nonce, pair of connections and inviter's address", async () => {
    const proof = await confirmProof(SECRET, "nonce-one-nonce-one-nonce", b, a, inviter);
    expect(proof).toMatch(/^[0-9a-f]{64}$/);
    expect(await confirmProof(SECRET, "nonce-two-nonce-two-nonce", b, a, inviter)).not.toBe(proof);
    expect(await confirmProof(SECRET, "nonce-one-nonce-one-nonce", a, b, inviter)).not.toBe(proof);
    expect(await confirmProof("t".repeat(43), "nonce-one-nonce-one-nonce", b, a, inviter)).not.toBe(proof);
    // A proof the pasting side gave for the code it pasted is no good for another business's invite.
    expect(await confirmProof(SECRET, "nonce-one-nonce-one-nonce", b, a, "https://attacker.example.com")).not.toBe(proof);
    // Never the same as a message's signature with the same secret.
    expect((await signConnect(SECRET, now, b, PATH, "nonce-one-nonce-one-nonce")).endsWith(proof)).toBe(false);
  });
});

describe("the check code", () => {
  const a = "11111111-1111-4111-8111-111111111111";
  const b = "22222222-2222-4222-8222-222222222222";

  it("is six digits, the same on both sides, and different for another secret or pair", async () => {
    const code = await connectionCheckCode(SECRET, a, b);
    expect(code).toMatch(/^\d{3} \d{3}$/);
    expect(await connectionCheckCode(SECRET, b, a)).toBe(code);
    expect(await connectionCheckCode("t".repeat(43), a, b)).not.toBe(code);
    expect(await connectionCheckCode(SECRET, a, "33333333-3333-4333-8333-333333333333")).not.toBe(code);
  });
});

describe("what a connection takes in each state", () => {
  it("takes only what connecting needs until it's approved", () => {
    expect(receivable("pairing", "connection.confirm")).toBe(true);
    expect(receivable("pairing", "message.new")).toBe(false);
    expect(receivable("waiting", "connection.approved")).toBe(true);
    expect(receivable("waiting", "referral.new")).toBe(false);
    expect(receivable("approval", "connection.end")).toBe(true);
    expect(receivable("approval", "connection.approved")).toBe(false);
    expect(receivable("approval", "calendar.read")).toBe(false);
  });

  it("never takes a confirm once connected, and nothing once invited or ended", () => {
    expect(receivable("active", "connection.confirm")).toBe(false);
    expect(receivable("active", "offer.update")).toBe(true);
    for (const type of ["connection.confirm", "connection.end", "message.new"]) {
      expect(receivable("invited", type)).toBe(false);
      expect(receivable("ended", type)).toBe(false);
    }
  });

  it("sends only what the other side would take", () => {
    expect(sendable("approval", "connection.approved")).toBe(true);
    expect(sendable("approval", "message.new")).toBe(false);
    expect(sendable("ended", "connection.end")).toBe(true);
    expect(sendable("ended", "message.new")).toBe(false);
    expect(sendable("active", "offer.answer")).toBe(true);
    expect(sendable("pairing", "connection.end")).toBe(false);
  });
});

describe("what a peer sends", () => {
  it("is cut to plain words: no control characters, line breaks in names or direction overrides", () => {
    expect(oneLine("Birch\u202e Lawn\nCare\u0000", 120)).toBe("Birch Lawn Care");
    expect(oneLine("x".repeat(500), 120)).toHaveLength(120);
    expect(oneLine("   ", 10)).toBeNull();
    expect(oneLine(42, 10)).toBeNull();
    expect(plainText("Line one\r\nLine two\u2066\u0007", 100)).toBe("Line one\nLine two");
    expect(plainText("<script>alert(1)</script>", 100)).toBe("<script>alert(1)</script>");
  });

  it("names only permissions Crewtavo knows, once each", () => {
    expect(allowsFrom(["messages", "messages", "admin", "calendar", 3])).toEqual(["messages", "calendar"]);
    expect(allowsFrom("referrals")).toEqual([]);
  });
});

describe("where a connection reaches", () => {
  it("is https on the internet in production", () => {
    const prod = { NODE_ENV: "production" } as const;
    expect(peerAddressProblem(prod, "https://crm.example.com")).toBeNull();
    expect(peerAddressProblem(prod, "http://crm.example.com")).toMatch(/https/);
    for (const host of ["https://localhost", "https://127.0.0.1", "https://10.0.0.5", "https://192.168.1.2", "https://169.254.169.254", "https://[::1]"]) {
      expect(peerAddressProblem(prod, host)).toMatch(/private network/);
    }
  });

  it("is anywhere in a development build, so two companies on one machine can connect", () => {
    expect(peerAddressProblem({ NODE_ENV: "development" }, "http://localhost:5173")).toBeNull();
  });
});

describe("invite codes", () => {
  const code = { url: "https://crm.example.com", id: TO, secret: "A".repeat(43) };

  it("carry an address, an id and a secret, and read back the same", () => {
    const text = makeInviteCode(code);
    expect(text).toMatch(/^CTC1-[A-Za-z0-9_-]+$/);
    expect(readInviteCode(`  ${text.slice(0, 20)}\n${text.slice(20)}  `)).toEqual(code);
  });

  it("refuse an address that isn't just an origin", () => {
    const forged = (u: unknown) => `CTC1-${Buffer.from(JSON.stringify({ u, i: TO, s: "A".repeat(43) })).toString("base64url")}`;
    for (const u of ["https://crm.example.com/path", "https://user:pw@crm.example.com", "javascript:alert(1)", "ftp://crm.example.com", "https://crm.example.com?x=1", 5]) {
      expect(readInviteCode(forged(u))).toBeNull();
    }
    expect(readInviteCode("CTC1-not-json")).toBeNull();
    expect(readInviteCode("hello")).toBeNull();
  });

  it("carry this Crewtavo's address in the one form its proofs and checks use, however APP_URL is written", async () => {
    const forms = ["https://crm.example.com", "https://crm.example.com/", "https://Crm.Example.COM/", "https://crm.example.com:443", "HTTPS://crm.example.com:443/"];
    const ours = forms.map((APP_URL) => ownConnectionAddress({ APP_URL }));
    expect(new Set(ours)).toEqual(new Set(["https://crm.example.com"]));
    // The code it makes reads back with that address, and the other side's proof (made with the address
    // in the code) is the one this side makes with its own.
    for (const url of ours) {
      expect(readInviteCode(makeInviteCode({ ...code, url: url! }))?.url).toBe(url);
      expect(await confirmProof(SECRET, "n".repeat(32), FROM, TO, url!)).toBe(await confirmProof(SECRET, "n".repeat(32), FROM, TO, ours[0]!));
    }
    expect(ownConnectionAddress({ APP_URL: undefined })).toBeNull();
    expect(ownConnectionAddress({ APP_URL: "not an address" })).toBeNull();
  });
});

describe("busy times", () => {
  it("go out rounded to the half hour and joined: overlapping, meeting and nearby visits are one block, all-day ones a day each", () => {
    const merged = mergeBusy([
      { starts_at: "2026-12-21T13:10:00Z", ends_at: "2026-12-21T15:00:00Z", day: null },
      { starts_at: "2026-12-21T14:00:00Z", ends_at: "2026-12-21T16:00:00Z", day: null },
      { starts_at: "2026-12-21T16:00:00Z", ends_at: "2026-12-21T16:40:00Z", day: null },
      // Twenty minutes after the last: rounded out, it meets the block before.
      { starts_at: "2026-12-21T17:00:00Z", ends_at: "2026-12-21T17:20:00Z", day: null },
      { starts_at: "2026-12-21T19:05:00Z", ends_at: "2026-12-21T19:55:00Z", day: null },
      { starts_at: null, ends_at: null, day: "2026-12-22" },
      { starts_at: null, ends_at: null, day: "2026-12-22" },
      { starts_at: "2026-12-23T10:00:00Z", ends_at: "2026-12-23T09:00:00Z", day: null },
    ]);
    expect(merged).toEqual({
      days: ["2026-12-22"],
      blocks: [
        { start: "2026-12-21T13:00:00.000Z", end: "2026-12-21T17:30:00.000Z" },
        { start: "2026-12-21T19:00:00.000Z", end: "2026-12-21T20:00:00.000Z" },
      ],
    });
  });
});
