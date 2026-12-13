/**
 * Which of Measure's tools show: a roof's (a pitch and roof edges on every row) or a lawn's (lawn
 * items, Find, each area's slope and the Lawn card). Never both: a lawn's areas aren't roof sections.
 *
 * A drawing opened from Roofing, or with a pitch or a roof edge set, is a roof whatever else is true.
 * Short of that, a paving takeoff isn't one, nor is anything that says lawn, with Roofing installed
 * too: a business that paves and roofs gets its lot's items, one that mows and roofs its lawn tools on
 * a plain drawing, and `offer` names the other set to switch to.
 */
export function roofOrLawn(is: {
  /** A roof for sure: it was opened from Roofing, or a pitch or a roof edge is set. */
  roof: boolean;
  /** Roofing is installed: a drawing nothing says is a lawn is a roof. */
  roofingApp: boolean;
  /** With Roofing installed, the roof tools were asked for on a drawing that would show a lawn's. */
  roofPicked: boolean;
  /** "Roof pitch and edges" is open. */
  roofCardOpen: boolean;
  /** A lawn is wanted: a lawn care business, a drawing with lawn items or a slope, or Lawn turned on. */
  lawn: boolean;
  /** A paving takeoff: opened from Paving, or a drawing with paving items. Roofing installed doesn't make it a roof. */
  paving?: boolean;
}): { roofing: boolean; lawn: boolean; offer: "roof" | "lawn" | null } {
  // Only looking into the roof card doesn't make a lawn a roof: its lawn tools would vanish while the card is open.
  const roofingApp = is.roofingApp && !is.paving;
  const roofing = is.roof || (roofingApp && is.roofPicked) || ((roofingApp || is.roofCardOpen) && !is.lawn);
  // The way to the other set, while it could be either: Roofing is installed, something says lawn, and nothing makes it a roof for sure.
  const offer = roofingApp && is.lawn && !is.roof ? (roofing ? "lawn" : "roof") : null;
  return { roofing, lawn: is.lawn && !roofing, offer };
}
