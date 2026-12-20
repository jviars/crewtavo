/**
 * Booking forms on the business's own website. The code itself is shared with the API in
 * @crewtavo/core/bookingEmbed; this is the browser's half, for the form inside the frame.
 */
export { EMBED_HEIGHT, EMBED_SCRIPT, embedCode, nextEmbedCode, type EmbedMessage } from "@crewtavo/core/bookingEmbed";
import type { EmbedMessage } from "@crewtavo/core/bookingEmbed";

/** Inside the frame: tell the website around it. Opened on its own, there's no one to tell. */
export function postToHost(message: EmbedMessage) {
  if (window.parent !== window) window.parent.postMessage(message, "*");
}
