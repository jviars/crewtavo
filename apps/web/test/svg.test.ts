/** Drawing an SVG the way it was made: one that gives no size, and one whose words need a font. */
import { describe, expect, it } from "vitest";
import { fontsAskedFor, linksAPicture, roomyIfUnsized } from "../src/lib/svg";

describe("an SVG that gives no size", () => {
  it("gets room around what it holds", () => {
    expect(roomyIfUnsized('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h700v90z"/></svg>')).toBe('<?xml version="1.0"?><svg viewBox="0 0 1000 1000" width="1000" height="1000" xmlns="http://www.w3.org/2000/svg"><path d="M0 0h700v90z"/></svg>');
    expect(roomyIfUnsized('<svg width="100%" height="100%" stroke-width="3"><path/></svg>')).toBe('<svg viewBox="0 0 1000 1000" width="1000" height="1000" stroke-width="3"><path/></svg>');
    expect(roomyIfUnsized("<svg><path/></svg>", 4000)).toBe('<svg viewBox="0 0 4000 4000" width="4000" height="4000"><path/></svg>');
  });

  it("is left as it is when it says how large it is, or which part shows", () => {
    for (const svg of ['<svg viewBox="0 0 640 128"><path/></svg>', "<svg viewBox='0 0 64 12' width='100%'><path/></svg>", '<svg width="640" height="128px"><path/></svg>', "not a picture"]) expect(roomyIfUnsized(svg)).toBeNull();
  });
});

describe("the fonts an SVG's words need", () => {
  it("are the first each asks for, however it's written, with that same font's other names", () => {
    const asked = (list: string) => fontsAskedFor(`<svg><style>.a{font-family:${list};font-weight:700}</style><text class="a">Riverbend</text></svg>`);
    expect(asked("MyriadPro-Bold, 'Myriad Pro'")).toEqual([["MyriadPro-Bold", "Myriad Pro"]]);
    expect(asked("ArialMT, Arial")).toEqual([["ArialMT", "Arial"]]);
    expect(asked("TimesNewRomanPS-BoldMT,Times New Roman,serif")).toEqual([["TimesNewRomanPS-BoldMT", "Times New Roman"]]);
    // Another font isn't it.
    expect(asked("Oswald, Arial, sans-serif")).toEqual([["Oswald"]]);
    expect(fontsAskedFor(`<svg><text font-family="'Bebas Neue', sans-serif">A</text><text style="font-family:&quot;Oswald&quot;">B</text><text font-family="Oswald">C</text></svg>`)).toEqual([["Bebas Neue"], ["Oswald"]]);
  });

  it("aren't asked for by shapes, by words in any font, or when the file brings its own", () => {
    expect(fontsAskedFor('<svg><style>.a{font-family:Oswald}</style><path/></svg>')).toEqual([]);
    expect(fontsAskedFor('<svg><text>A</text><text font-family="sans-serif">B</text></svg>')).toEqual([]);
    const face = (src: string) => `<svg><style>@font-face{font-family:"Oswald";src:url(${src})}</style><text font-family="Oswald">A</text></svg>`;
    expect(fontsAskedFor(face("data:font/woff2;base64,AAAA"))).toEqual([]);
    expect(fontsAskedFor(face("https://fonts.example/oswald.woff2"))).toEqual([["Oswald"]]);
  });
});

describe("a picture an SVG shows", () => {
  it("is missing when it's only linked, and there when it's part of the file", () => {
    for (const linked of ['<image width="9" xlink:href="https://example.com/a.png"/>', "<image href='logo.png'/>", '<use href="parts.svg#leaf"/>']) expect(linksAPicture(`<svg>${linked}</svg>`)).toBe(true);
    for (const whole of ['<image href="data:image/png;base64,AAAA"/>', '<use xlink:href="#leaf"/>', '<a href="https://example.com"><path/></a>']) expect(linksAPicture(`<svg>${whole}</svg>`)).toBe(false);
  });
});
