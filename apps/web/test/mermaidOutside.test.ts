import { describe, expect, it } from "vitest";
import { namesOutside } from "../src/features/assistant/MermaidDiagram";

describe("a diagram that names something from elsewhere", () => {
  it("is left as its source when it has a picture shape, a web address or CSS that loads", () => {
    expect(namesOutside('flowchart LR\n  A@{ img: "https://probe.example/leak?client=Carl%20Benton", label: "Carl" }')).toBe(true);
    expect(namesOutside('flowchart LR\n  A@{ img: "https:probe.example/x.png" }')).toBe(true);
    expect(namesOutside("flowchart LR\n  A[//probe.example/x] --> B")).toBe(true);
    expect(namesOutside("%%{init: {'themeCSS': '.node { background: url(x.png) }'}}%%\nflowchart LR\n  A --> B")).toBe(true);
    expect(namesOutside("flowchart LR\n  A --> B\n  style A fill:url(#p)")).toBe(true);
  });

  it("draws an ordinary diagram", () => {
    expect(namesOutside("flowchart LR\n  Quote[Quote sent] --> Job[Job booked]\n  Job --> Invoice")).toBe(false);
    expect(namesOutside("sequenceDiagram\n  Office->>Crew: Visit moved to Friday")).toBe(false);
  });
});
