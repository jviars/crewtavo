/**
 * supabase-js answers a failed write with `{ error }` rather than throwing, so a write awaited on a
 * line of its own fails without anyone hearing of it. Every write in the API says what happens when
 * it fails (lib/dbWrite.ts: mustWrite, noteFailedWrite, or reading `{ error }` itself), and this
 * reads the source to keep it that way: `await db.from(…).insert/update/upsert/delete(…)` and
 * `await db.rpc(…)` as a statement of their own, alone or in a Promise.all, are what it turns down.
 * A database function called on a line of its own is called for what it does, so it counts as a write.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, URL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const src = fileURLToPath(new URL("../src", import.meta.url));
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));

const WRITES = new Set(["insert", "update", "upsert", "delete"]);

const bare = (node: ts.Expression): ts.Expression => {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
};

/** The methods a call chain calls, in order: `db.from("x").update({}).eq("id", id)` is from, update, eq. */
function chain(node: ts.Expression): string[] {
  const names: string[] = [];
  let at = bare(node);
  while (ts.isCallExpression(at) || ts.isPropertyAccessExpression(at)) {
    if (ts.isCallExpression(at)) {
      const callee = bare(at.expression);
      if (ts.isPropertyAccessExpression(callee)) names.unshift(callee.name.text);
    }
    at = bare(at.expression);
  }
  return names;
}

/** A write whose result nobody reads: a table write or a database function, not ending in throwOnError(). */
function isUncheckedWrite(node: ts.Expression): boolean {
  const names = chain(node);
  if (names.at(-1) === "throwOnError") return false;
  const from = names.indexOf("from");
  return (from >= 0 && names.slice(from + 1).some((n) => WRITES.has(n))) || names.includes("rpc");
}

/** What's awaited in `await Promise.all([a, b, ...rest])` or `await Promise.all(list.map((x) => a))`. */
function awaitedTogether(node: ts.Expression): ts.Expression[] {
  if (!ts.isCallExpression(node) || !/^Promise\.(all|allSettled)$/.test(node.expression.getText())) return [];
  const arg = node.arguments[0] && bare(node.arguments[0]);
  if (!arg) return [];
  const each = ts.isArrayLiteralExpression(arg) ? arg.elements.map((e) => (ts.isSpreadElement(e) ? e.expression : e)) : [arg];
  return each.flatMap((e) => {
    const call = bare(e);
    if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "map") {
      const fn = call.arguments[0];
      return fn && ts.isArrowFunction(fn) && !ts.isBlock(fn.body) ? [fn.body] : [];
    }
    return [e];
  });
}

/** Where in the file the unchecked writes are, as file:line. */
function uncheckedWrites(file: string, code = readFileSync(file, "utf8")): string[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const at = (node: ts.Node) => `${relative(src, file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
  const visit = (node: ts.Node) => {
    if (ts.isExpressionStatement(node)) {
      const statement = bare(node.expression);
      if (ts.isAwaitExpression(statement)) {
        const awaited = bare(statement.expression);
        if (isUncheckedWrite(awaited)) found.push(at(node));
        for (const write of awaitedTogether(awaited)) if (isUncheckedWrite(write)) found.push(at(write));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("writes to the database", () => {
  it("each say what happens when they fail", () => {
    const unchecked = files(src).flatMap((file) => uncheckedWrites(file));
    expect(
      unchecked,
      `These writes are awaited without reading their { error }, so a failure goes unnoticed. Wrap each in mustWrite() (the work can't go on without it) or noteFailedWrite() (log it and carry on) from src/lib/dbWrite.ts, or read { error } where something else is right:\n  ${unchecked.join("\n  ")}\n`,
    ).toEqual([]);
  });

  it("are found however they're written", () => {
    const code = [
      "export async function example() {",
      '  await db.from("a").update({ x: 1 }).eq("id", id);',
      '  await (admin.from("a").insert(row));',
      '  await ctx.db.schema("s").from("a").upsert(row, { onConflict: "id" });',
      '  await db.from("a").delete().in("id", ids);',
      '  await admin.rpc("release_rows", { p_ids: ids });',
      '  await Promise.all([other(), db.from("a").update(patch).eq("id", id)]);',
      '  await Promise.all(ids.map((id) => db.from("a").delete().eq("id", id)));',
      // Read, checked, or not a database write: left alone.
      '  const { error } = await db.from("a").update(patch).eq("id", id);',
      '  await mustWrite(db.from("a").update(patch).eq("id", id));',
      '  await db.from("a").update(patch).eq("id", id).throwOnError();',
      '  await db.from("a").select("id");',
      '  await Promise.all([mustWrite(db.from("a").insert(row))]);',
      "}",
    ].join("\n");
    expect(uncheckedWrites(join(src, "example.ts"), code)).toEqual([2, 3, 4, 5, 6, 7, 8].map((line) => `example.ts:${line}`));
  });
});
