/**
 * Tavo's built-in skills, in the open SKILL.md shape: a frontmatter name and description, then the
 * know-how the model loads when the work needs it. They are data, never instructions that raise what
 * Tavo may change. Company and personal skills use the same format in assistant_skills.
 */
export interface AssistantSkillInfo {
  key: string;
  name: string;
  description: string;
  body: string;
}

const skill = (key: string, name: string, description: string, body: string): AssistantSkillInfo => ({
  key,
  name,
  description,
  body: `---\nname: ${key}\ndescription: ${description}\n---\n\n${body.trim()}\n`,
});

export const BUILT_IN_SKILLS: AssistantSkillInfo[] = [
  skill(
    "website",
    "Website",
    "Pages, live slots, the phone check",
    `
# Building a service-business website

Write for a homeowner who is deciding in under a minute. Lead with the result, the place served and one clear action. Use the company's real services, service area, phone number, booking forms and review proof; never invent testimonials, licenses, years in business or photos. Check that the phone number and every quote or booking link work in the copy you write.

A good homepage is usually: promise, proof, services, how it works, service area, reviews, action. Keep page sections independent so they can be rearranged. Write alt text for real pictures and leave clearly marked placeholders only when the company has no usable picture.
`,
  ),
  skill(
    "print",
    "Print",
    "Bleed, trim sizes, 300 dpi",
    `
# Print pieces

Design for the finished trim size, with bleed beyond it and important words inside the safe area. Common sizes: letter flyer 8.5×11 in, postcard 4×6, 6×9 or 6×11 in. Print artwork needs 300 dpi at final size; a picture that looks enough on screen can still print badly.

Use few words, one offer, one action and a phone number or QR/link that the company really uses. Keep postal addressing clear of the design on mailed pieces. Say when a piece needs a print-shop check rather than promising exact color or postal acceptance.
`,
  ),
  skill(
    "social-email",
    "Social and email",
    "Sizes per network, email-safe layout",
    `
# Social posts and marketing email

Match the piece to where it appears. A square social image is normally 1080×1080; portrait social is 1080×1350. Keep captions short, plain and local, with one action. Do not invent engagement, discounts or before-and-after claims.

Marketing email must survive simple mail clients: one column, live text, large buttons, few images, alt text, and no layout that depends on scripts, custom fonts or precise positioning. Include the company's real name and a way to stop marketing messages when the piece is sent to clients.
`,
  ),
  skill(
    "spreadsheet",
    "Spreadsheet",
    "Formulas, several sheets, .xlsx out",
    `
# Spreadsheets people can check

Make sheets readable before clever: clear headers, frozen-looking top rows, consistent formats, no hidden calculations. Put inputs, workings and output on separate sheets when more than one person will use it. Use formulas the business can inspect, and keep a notes sheet for assumptions.

Money is money, dates are dates, and percentages are percentages; do not store them as text. Check totals against a small example before saying the sheet is done. An .xlsx should open cleanly with the first sheet useful immediately.
`,
  ),
  skill(
    "brand",
    "Brand",
    "Your colors, logo and fonts in everything",
    `
# The company's brand in generated work

Start from what the company already uses: logo, colors, type, tone and the words it uses for itself. If no brand kit is written down, infer conservatively from the website or documents the person gives you, and say what you assumed. Do not invent a new logo or rename the company. On a board, add_board_picture gets the real logo (the saved one, one attached in the chat, or the one on the company's website): show it exactly as it is, never redrawn, recolored or typed out.

Use brand colors as accents, not everywhere. Keep contrast readable. Match the company's tone: plain and local for most service businesses, never hype or fake familiarity. Save reusable design memory only when the person picks or confirms a direction.
`,
  ),
];

export const builtInSkill = (key: string) => BUILT_IN_SKILLS.find((skill) => skill.key === key.toLowerCase()) ?? null;
