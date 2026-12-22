/**
 * memoryDb's client with what the real one does to a long list: at most 1,000 rows a request, in the
 * order asked for, with the count of all that match. For tests of code that must read a page at a
 * time, or say that there's more than it gives.
 */
import { memoryClient, type MemoryDb, type Row } from "./memoryDb";

const MOST = 1000;

export function cappedClient(db: MemoryDb | (() => MemoryDb), who?: Row) {
  const client = memoryClient(db, who);
  const from = client.from;
  return {
    ...client,
    from: (table: string) => {
      const query = from(table);
      const all = query.then as (resolve: (r: Row) => unknown, reject: (e: unknown) => unknown) => Promise<unknown>;
      const by: Array<{ column: string; up: boolean }> = [];
      let start = 0;
      let most = MOST;
      query.order = (column: string, options: { ascending?: boolean } = {}) => (by.push({ column, up: options.ascending !== false }), query);
      query.limit = (n: number) => ((most = Math.min(n, MOST)), query);
      query.range = (first: number, last: number) => ((start = first), (most = Math.min(last - first + 1, MOST)), query);
      query.then = (resolve: (r: Row) => unknown, reject: (e: unknown) => unknown) =>
        all((r) => {
          if (!r.data) return resolve(r);
          const sorted = [...(r.data as Row[])].sort((x, y) => {
            for (const { column, up } of by) if (x[column] !== y[column]) return (String(x[column] ?? "") < String(y[column] ?? "") ? -1 : 1) * (up ? 1 : -1);
            return 0;
          });
          return resolve({ ...r, data: sorted.slice(start, start + most), count: sorted.length });
        }, reject);
      return query;
    },
  };
}
