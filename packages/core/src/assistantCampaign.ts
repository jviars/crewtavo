/**
 * What a Tavo campaign project is made of: pieces on a board (the post picture, the postcard front,
 * the email, the flyer, the caption) that go out through Crewtavo's own marketing pipes — a social
 * post, a postcard campaign and an email campaign — once the person says so in one OK. These rules
 * are platform-free so Tavo's tools, the browser's renditions and the senders agree on the same
 * sizes.
 */
import { PRINT_SCALE } from "./assistantBoard";
import { artboard, type PostcardSize } from "./postcards";

export const CAMPAIGN_PIECE_KINDS = ["post", "postcard", "email", "flyer", "caption"] as const;
export type CampaignPieceKind = (typeof CAMPAIGN_PIECE_KINDS)[number];

/** What a piece becomes when it leaves the board. The flyer never does: it's printed, not sent. */
export const CAMPAIGN_SEND_KINDS = ["post", "postcards", "email"] as const;
export type CampaignSendKind = (typeof CAMPAIGN_SEND_KINDS)[number];

/**
 * The pixels a send needs of a piece's rendition: the post at the exact size Meta is given, the
 * postcard front at the 300 dots per inch Lob asks of its artboard (bleed included), so nothing is
 * upscaled soft. The browser renders at PRINT_SCALE for print pieces, exactly as its exports do.
 */
export function renditionPixels(kind: "post" | "postcard", frame: { width: number; height: number }): { width: number; height: number; scale: number } {
  if (kind === "post") return { width: frame.width, height: frame.height, scale: 1 };
  return { width: Math.round(frame.width * PRINT_SCALE), height: Math.round(frame.height * PRINT_SCALE), scale: PRINT_SCALE };
}

/** The postcard a frame is the front of, from its logical size (100 px to the inch, bleed included), or null. */
export function postcardSizeForFrame(frame: { width: number; height: number }): PostcardSize | null {
  for (const size of ["4x6", "6x9", "6x11"] as const) {
    const art = artboard(size);
    if (Math.abs(frame.width - Math.round(art.width * 100)) <= 2 && Math.abs(frame.height - Math.round(art.height * 100)) <= 2) return size;
  }
  return null;
}

/** A rendition is print-sharp enough for the piece when it carries every pixel the send needs. */
export function renditionCovers(kind: "post" | "postcard", frame: { width: number; height: number }, rendition: { width: number; height: number }): boolean {
  const need = renditionPixels(kind, frame);
  // A little slack on the exact multiple: browsers round fractional pixels their own way.
  return rendition.width >= need.width - 4 && rendition.height >= need.height - 4;
}

/** The channels a campaign post can go to, as Crewtavo's social pipe names them. */
export const CAMPAIGN_POST_NETWORKS = ["facebook", "instagram", "google"] as const;
export type CampaignPostNetwork = (typeof CAMPAIGN_POST_NETWORKS)[number];
