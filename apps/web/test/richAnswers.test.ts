/**
 * The beta's richer Tavo answers (features/assistant/RichAnswer.tsx): ordinary Markdown keeps the
 * chat renderer's HTML, tables get Copy and CSV actions, long code is framed and folded, and chart
 * and diagram blocks are taken over by their own drawers. The drawers download in a browser; the
 * server render shows their fallbacks.
 */
import { parseAnswerChart } from "@crewtavo/core/answerChart";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/html", () => ({
  sanitizeHtml: (html: string) => html,
  isAppPath: (href: string) => href.startsWith("/"),
}));

const { default: RichAnswer } = await import("../src/features/assistant/RichAnswer");
const { default: AnswerChart } = await import("../src/features/assistant/AnswerChart");

const render = (text: string) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(RichAnswer, { text })));

describe("richer answers", () => {
  it("keeps ordinary markdown as it was, and gives a table Copy and Download as CSV", () => {
    const html = render("Free tomorrow:\n\n| Crew | After |\n|---|---|\n| [Marco](/jobs/1) | **2 pm** |\n\nOne crew has room.");
    expect(html).toContain("<p>Free tomorrow:</p>");
    expect(html).toContain('<a href="/jobs/1">Marco</a>');
    expect(html).toContain("<strong>2 pm</strong>");
    expect(html).toContain('aria-label="Copy table"');
    expect(html).toContain('aria-label="Download as CSV"');
    expect(html).toMatch(/<th[^>]*>Crew<\/th>/);
    expect(html).toContain("<p>One crew has room.</p>");
  });

  it("marks a table's short cells to stay on one line, and lets the long ones wrap", () => {
    const html = render("| Client | Notes |\n|---|---|\n| (540) 555-0100 | Wants the lot sealed before the first frost |");
    expect(html).toContain('<td data-short="true">(540) 555-0100</td>');
    expect(html).toContain("<td>Wants the lot sealed before the first frost</td>");
  });

  it("frames code with its language and Copy, folded with its line count", () => {
    const code = Array.from({ length: 14 }, (_, i) => `<div>${i + 1}</div>`).join("\n");
    const html = render(`Paste this:\n\n\`\`\`html\n${code}\n\`\`\``);
    expect(html).toContain("HTML");
    expect(html).toContain('aria-label="Copy"');
    expect(html).toContain("Show all 14 lines");
    expect(html).toContain("&lt;div&gt;14&lt;/div&gt;");
  });


  it("keeps a chart's words and rows for a screen reader as its drawing loads", () => {
    const spec = parseAnswerChart(JSON.stringify({
      type: "bar",
      title: "Revenue by month",
      x: "month",
      y: "revenue",
      labels: { revenue: "Revenue" },
      format: "money",
      data: [
        { month: "Jan", revenue: 1200 },
        { month: "Feb", revenue: 900 },
      ],
    }));
    const html = renderToStaticMarkup(createElement(AnswerChart, { spec: spec! }));
    expect(html).toContain("Revenue by month");
    expect(html).toContain("recharts-responsive-container");
    expect(html).toContain("Revenue");
    expect(html).toContain("$1,200.00");
  });

  it("lets chart and mermaid blocks be drawn by their own components, and leaves malformed chart JSON as code", () => {
    const chart = JSON.stringify({ type: "bar", title: "Revenue by month", x: "month", y: "revenue", format: "money", data: [{ month: "Jan", revenue: 1200 }] });
    const html = render(`\`\`\`chart\n${chart}\n\`\`\`\n\n\`\`\`mermaid\nflowchart LR\n  A --> B\n\`\`\`\n\n\`\`\`chart\nnot json\n\`\`\``);
    expect(html).toContain("Drawing the chart");
    expect(html).toContain("MERMAID");
    expect(html).toContain("not json");
  });
});
