import { answerHeading } from "@crewtavo/core/assistantChat";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { answerDocument } from "../src/services/answerDocument";

const report = `## Mulch prices in Austin

Most charge **$45 to $60** a yard, per [GreenCo's price list](https://greenco.example/prices) and [Mulch & More](https://mulch.example/list?a=1&b=2).

### By company

| Company | A yard |
| --- | --- |
| [GreenCo](https://greenco.example/prices) | $45 |
| Hill Country | not published |

1. Raise ours to $52
2. Ask again in March

See [your own quotes](/quotes).

\`\`\`chart
{"type":"bar","title":"A yard","x":"company","y":["price"],"data":[{"company":"GreenCo","price":45},{"company":"Ours","price":48}]}
\`\`\`
`;
const sources = [
  { url: "https://unused.example/", title: "Never linked", host: "unused.example" },
  { url: "https://mulch.example/list?a=1&b=2", title: "Mulch & More", host: "mulch.example" },
  { url: "https://greenco.example/prices", title: null, host: "greenco.example" },
];

const opened = async (text: string) => {
  const made = await answerDocument({ text, sources, title: "What do others charge", origin: "https://app.example", sourcesHeading: "Sources" });
  const zip = unzipSync(made.bytes);
  const xml = strFromU8(zip["word/document.xml"]!);
  const words = xml.replace(/<\/w:p>/g, "\n").replace(/<[^>]+>/g, "").replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
  return { name: made.name, xml, words, links: strFromU8(zip["word/_rels/document.xml.rels"]!) };
};

describe("an answer as a Word document", () => {
  it("writes a calculator as what it started with and came to, and a map as its stops", async () => {
    const block = (language: string, data: object) => `\`\`\`${language}\n${JSON.stringify(data)}\n\`\`\`\n\n`;
    const { words } = await opened(
      `## Beds\n\n${block("calculator", { title: "Mulch", inputs: [{ key: "area", label: "Bed area", unit: "sq ft", value: 1400 }, { key: "price", label: "Kind", options: [{ label: "Hardwood", value: 42.5 }] }], results: [{ key: "yards", label: "Yards", formula: "ceil(area * 0.25 / 27)", digits: 0 }, { label: "Price", formula: "yards * price", format: "money" }], note: "Three inches deep." })}${block("map", { title: "Monday", stops: [{ visit: "48bea154-c25a-4428-b046-b64e5d499948", label: "7:00 AM, Stone base" }] })}`,
    );
    for (const line of ["Mulch", "1,400 sq ft", "Hardwood", "13", "552.5", "Three inches deep.", "Monday", "1.  7:00 AM, Stone base"]) expect(words).toContain(line);
    expect(words).not.toMatch(/formula|48bea154|\{/);
  });

  it("is called by its own heading, said once", async () => {
    const { name, words } = await opened(report);
    expect(name).toBe("Mulch prices in Austin.docx");
    expect(words.split("Mulch prices in Austin")).toHaveLength(2);
  });

  it("numbers each page where it's used and lists them at the end, the first used first", async () => {
    const { words, links } = await opened(report);
    expect(words).toContain("GreenCo's price list[1] and Mulch & More[2].");
    expect(words).toContain("GreenCo[1]");
    const list = words.slice(words.indexOf("Sources"));
    expect(list).toMatch(/1\. {2}greenco\.example {2}https:\/\/greenco\.example\/prices[\s\S]*2\. {2}Mulch & More {2}https:\/\/mulch\.example\/list\?a=1&b=2/);
    expect(links).toContain("https://mulch.example/list?a=1&amp;b=2");
    // One of Crewtavo's own screens opens at this Crewtavo, and is no numbered source.
    expect(links).toContain("https://app.example/quotes");
    expect(words).toContain("See your own quotes.");
  });

  it("keeps the tables and lists, and gives a chart's figures as a table", async () => {
    const { xml, words } = await opened(report);
    expect(xml.match(/<w:tbl>/g)).toHaveLength(2);
    expect(xml.match(/<w:numPr>/g)).toHaveLength(2);
    expect(words).toContain("not published");
    expect(words).toContain("48");
    expect(words).not.toContain('"type"');
  });

  it("takes the chat's name when the answer has no heading", async () => {
    const { name, words } = await opened("Just a line.");
    expect(name).toBe("What do others charge.docx");
    expect(words).toContain("Just a line.");
  });
});

describe("answerHeading", () => {
  it("finds the first heading's plain words, never a # inside code", () => {
    expect(answerHeading("Here:\n\n## The **plan** for [Ruiz](/clients/1)\nx\n# Later")).toBe("The plan for Ruiz");
    expect(answerHeading("```bash\n# not this\n```\nWords")).toBeNull();
    expect(answerHeading("Job #12 is done")).toBeNull();
  });
});
