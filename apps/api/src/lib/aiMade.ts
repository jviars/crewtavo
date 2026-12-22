/**
 * The mark that says a picture was made with AI, inside the file itself: the IPTC's own words for it
 * (cv.iptc.org digitalsourcetype), which picture search and social networks read, and which stays with
 * the picture wherever it's saved. OpenAI may sign its pictures with the same words already; those are
 * left as they came, since changing a signed file breaks its signature.
 */
const MARK = "trainedAlgorithmicMedia";
const XMP = `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/${MARK}"/></rdf:RDF></x:xmpmeta>`;

/** Whether the file says it was made with AI. */
export const saysAiMade = (bytes: Uint8Array): boolean => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(MARK);

/** Whether a picture was made with AI, going by the file itself or the name Tavo gives the ones it makes. */
export const aiMade = (bytes: Uint8Array, name: string): boolean => saysAiMade(bytes) || /\(AI\)\.\w+$/i.test(name);

/** A JPEG with the mark in it. */
export function markAiMade(jpeg: Uint8Array): Uint8Array {
  if (saysAiMade(jpeg)) return jpeg;
  const words = Buffer.from(XMP, "latin1");
  const head = Buffer.from([0xff, 0xe1, (words.length + 2) >> 8, (words.length + 2) & 0xff]);
  // After the opening marker, and after the JFIF header when there is one: that has to come first.
  const at = jpeg[2] === 0xff && jpeg[3] === 0xe0 ? 4 + ((jpeg[4]! << 8) | jpeg[5]!) : 2;
  return new Uint8Array(Buffer.concat([jpeg.subarray(0, at), head, words, jpeg.subarray(at)]));
}
