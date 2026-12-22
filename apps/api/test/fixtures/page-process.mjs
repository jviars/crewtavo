/**
 * Plays the process a page is read in (services/files/pageWorker.ts) for webReader.test.ts, which sends it
 * "what|folder": it notes in the folder what it has begun on, and one that starts with "slow" it never
 * finishes, leaving a mark in there for as long as it's going.
 */
import { appendFileSync } from "node:fs";

process.once("message", ({ message: job }) => {
  // A page to find the logos on: designPicture.test.ts has it stop without answering, or never finish.
  if (job.logos) {
    while (job.logos.includes("slow"));
    process.exit(3);
  }
  const [what, folder] = job.read.split("|");
  appendFileSync(`${folder}/begun`, `${what}\n`);
  while (what.startsWith("slow")) appendFileSync(`${folder}/going`, ".");
  if (what === "exit") process.exit(3);
  process.send({ done: { title: null, text: `the ${what} page`, cut: false } });
});
