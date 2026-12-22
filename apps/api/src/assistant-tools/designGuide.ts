/**
 * What Tavo reads before it draws something: how that kind of thing is made well (a shirt isn't a
 * flyer), the sizes that fit it, and the typefaces there are. It's looked up when it's needed rather
 * than told on every turn, so a board is as good for a truck door as for a web page.
 */
import { BOARD_SIZES, type BoardSizeKey } from "@crewtavo/core/assistantBoard";
import { DESIGN_FONTS } from "@crewtavo/core/designFonts";

/** What holds for anything drawn. */
const ALWAYS = [
  "Settle one clear look before drawing: what it's for, who sees it and from how far, and the one thing they should remember. Say it to yourself in a few words (\"county road sign\", \"seed packet\", \"varsity crew\") and let every choice follow it.",
  "Directions differ in idea, not in color: another layout, another kind of type, another use of space. If two would be mistaken for each other from across a room, draw one of them again.",
  "One to three typefaces, one of them with character. A calm ground, one main color, one accent at most. Text reads clearly on what's behind it: a contrast of 4.5 to 1, or 3 to 1 for large type.",
  "Every word and number is real or it isn't there: no made-up reviews, awards, years in business, prices or statistics, and no filler text. Leave space rather than filling it.",
  "Skip what makes a design look machine-made: purple or rainbow gradients, glowing blobs, emoji for icons, rounded cards with a colored edge, everything centered in three equal columns, small gray capitals over every heading. Draw a mark or an illustration as simple inline SVG shapes, or leave it out.",
  "Make the outermost element exactly the frame's size with overflow hidden, and lay it out for that one size. Before you say it's done, check your own numbers: nothing cut off, nothing overlapping, no big hole left by accident.",
  "The business's logo goes in as it is, from add_board_picture: whole, in its own proportions, with clear space around it, on a ground it shows on. Never redraw or recolor it, or type its words out as if that were the logo.",
  "Another company's logo (a maker they install, an association they belong to) only when the person asks for it, and only the real one, the same way. Never copy another company's design, and don't draw a real brand's mark from memory.",
];

const PRINT = [
  "100 px is an inch on the board. Pick the real size first and give it as size or inches; people say \"business card\", printers want 3.5 by 2.",
  "Keep words and logos an eighth of an inch (13 px) inside the edge, more on anything big, since the cut wanders. A color or photo that runs to the edge should run all the way.",
  "Two sides are two frames in the same row, named front and back; a folded piece is one frame a side, with its panels marked by the layout and no fold lines drawn.",
  "Flat color prints better than gradients and thin tints. Near-black for text, lines at least 1 px, and it should still read in black and white.",
];

const GUIDES = {
  shirt: {
    for: "shirts, hoodies, caps, safety vests, any clothing",
    sizes: ["shirt_mockup", "shirt_print", "shirt_chest"],
    guide: [
      "First show each idea being worn: shirt_mockup, one frame a direction, the shirt drawn as a plain flat SVG shape in the shirt's color with the art on it, front and back in one picture if both are printed. That's what a person chooses from.",
      "Once one is chosen, draw the art by itself for the printer: shirt_print for a back or full front (12 by 16 inches), shirt_chest for the left chest (4 by 4), nothing behind it, and no shirt.",
      "Print shops charge by ink: one or two flat colors, three at the most, no gradients, shadows or see-through colors. Say how many inks a design needs. The shirt's own color can be one of the colors.",
      "Read from ten feet: a big back with the name, the trade and the phone number, and a small left chest. Lines and gaps at least 3 px at print size, or they fill in.",
      "Work shirts are often high-visibility yellow or orange, navy, charcoal or black: choose ink that shows on it.",
    ],
  },
  card: {
    for: "business cards, gift cards, appointment cards",
    sizes: ["business_card", "gift_card"],
    guide: [
      ...PRINT,
      "A business card is 350 by 200 px here, so it's small: the name 20 to 34 px, everything else 11 px or more. Front and back: one side is the business, the other the person and how to reach them.",
      "Keep to the person's name, what they do, phone, web address. A second phone, fax or a list of services makes it a flyer.",
    ],
  },
  invitation: {
    for: "invitations, greeting cards, thank-you cards, certificates",
    sizes: ["card_5x7"],
    guide: [...PRINT, "The occasion sets the look. Who, what, when, where, and how to answer, in that order of size; for a thank-you, one warm line and room to sign by hand.", "Type at 17 px (12 point) or more."],
  },
  print: {
    for: "flyers, posters, door hangers, postcards, menus, price sheets, letterheads",
    sizes: ["letter_flyer", "door_hanger", "postcard_4x6", "postcard_6x9", "poster_18x24"],
    guide: [
      ...PRINT,
      "One line rules the page: six words or fewer, readable from where it hangs. Then what it is, why now, and one way to answer (a phone number, or a web address), big.",
      "Reading text at 17 px (12 point) or more, small print at 13 px. A poster is read from across a room: nothing under 60 px that matters.",
      "A postcard is drawn with its bleed: an eighth of an inch on every side is cut off. On a door hanger, leave the top 2 inches clear for the hole.",
    ],
  },
  sign: {
    for: "yard signs, banners, truck doors and magnets, vehicle lettering, storefronts",
    sizes: ["yard_sign", "truck_magnet", "banner_6x3"],
    guide: [
      "Read in three seconds by someone driving past: the business's name or what it does, and a phone number. Seven words at most.",
      "Letters at least a tenth of the sign's height, the phone number larger still. Heavy, plain, open letters; no scripts for anything that must be read.",
      "Two or three flat colors, the strongest contrast there is, a wide clear edge. No photos.",
      "For a truck, a side view with the lettering on it as a mockup sells the idea; the sign itself goes beside it at its real inches.",
      "Give its real size in inches; a big sign is drawn smaller here and its print file comes out at the real size.",
    ],
  },
  logo: {
    for: "logos, badges, marks, app icons, stickers, decals, labels",
    sizes: ["logo", "sticker"],
    guide: [
      "Draw it as inline SVG shapes and real type, in one or two flat colors, with nothing behind it.",
      "It has to work at an inch wide, in one color, and stitched on a hat: few shapes, no hairlines, no gradients, no fine print inside.",
      "Each direction's frame shows the mark large, and small beneath it how it looks tiny, in one color, and light on dark. When one is chosen, give it a frame of its own with nothing else in it.",
      "Come at it from different sides: only the name set beautifully, a badge, a picture mark with the name beside it. Avoid the trade's worn-out picture (a lone leaf, a house roof line) unless it's done a new way.",
      "A sticker needs a solid outline around it so it can be cut out.",
    ],
  },
  social: {
    for: "social posts, stories, covers, ads",
    sizes: ["square_post", "portrait_post", "story", "cover_photo"],
    guide: [
      "Seen for one second on a phone: one picture or one line does the work, and the words are 60 px or more on a 1080 px post.",
      "Real photos of their own work beat anything drawn. Leave the caption out of the picture.",
      "In a story keep the top and bottom 250 px free, since the app covers them.",
    ],
  },
  email: { for: "marketing emails", sizes: ["email"], guide: ["One column, simple blocks, 16 px text, one button. Mail apps load no typefaces, so name a common one after yours.", "The first line and the picture must make sense on their own: many people see no more."] },
  slides: { for: "slides, a pitch, a TV in the shop", sizes: ["slide"], guide: ["One idea a slide, its title a full sentence that says it. Text at 32 px or more.", "Slides stand in one row, in order. For a deck to download as PowerPoint, make_slides is the tool instead."] },
  web_page: {
    for: "web pages and landing pages",
    sizes: ["desktop_page", "phone_page"],
    guide: [
      "Draw the page itself, as long as it needs to be: give a width of 1440 and the height the page takes, with web_page true.",
      "The first screen says what they do, where, and how to get a quote, with a real photo or strong type. After it, only sections there are real things for.",
      "Don't draw a phone version of every direction: do it for the one they choose, or when they ask.",
      "This is the look, not the website: building it is start_website, and only when they ask for a website to be built.",
    ],
  },
  screen: { for: "app screens, forms, dashboards, tools", sizes: [], guide: ["Show it in use, with believable contents from their own records, at the size of the screen it's for: give a width and height, such as 1440 by 1000 for a computer or 390 by 844 for a phone.", "What someone does most is the biggest thing on it. Tap targets at least 44 px, text 16 px on a phone.", "Several screens of one flow stand in one row, in order."] },
} satisfies Record<string, { for: string; sizes: BoardSizeKey[]; guide: string[] }>;

export type DesignGuideTopic = keyof typeof GUIDES;
export const DESIGN_GUIDE_TOPICS = Object.keys(GUIDES) as [DesignGuideTopic, ...DesignGuideTopic[]];
export const designGuideTopics = () => DESIGN_GUIDE_TOPICS.map((topic) => `${topic} (${GUIDES[topic].for})`).join("; ");

/** A size as it's told to the AI: its key, its pixels, and its inches when it's printed. */
export const sizeWords = (key: BoardSizeKey) => {
  const size = BOARD_SIZES[key];
  return `${key} ${size.width}x${size.height}${size.inches ? ` (${size.inches[0]} by ${size.inches[1]} in)` : ""}`;
};

export function designGuide(topic?: DesignGuideTopic) {
  const about = topic ? GUIDES[topic] : null;
  return {
    always: ALWAYS,
    ...(about?.sizes.length ? { for: about.for, guide: about.guide, sizes: about.sizes.map(sizeWords) } : about ? { for: about.for, guide: about.guide } : { sizes: "Any size: a named one, inches for something printed, or a width and height." }),
    typefaces: { note: "Kept with Crewtavo, so they load anywhere a design is shown, saved or published: name the family in the CSS, with a common one after it. Any other family only shows on a computer that has it.", families: DESIGN_FONTS.map((font) => `${font.family}: ${font.use}`) },
  };
}
