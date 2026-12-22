/**
 * The tools as the server has them once every file is loaded. Some files load each other in a circle,
 * so a limit another file sets can still be missing when a tool's own file reads it: the tool then
 * says "up to undefined" and refuses everything it's given. Loaded alone, as most tests load a tool,
 * it's fine, so this starts where the server does.
 */
import { expect, it } from "vitest";

await import("../src/app");
const { chatToolDefs } = await import("../src/services/assistantChat");

it("has no tool that read a limit before it was set", () => {
  expect(chatToolDefs().filter((tool) => JSON.stringify(tool).includes("undefined")).map((tool) => tool.name)).toEqual([]);
});
