/**
 * Screens that exist only with the server's Tavo beta switch on. With it off they're a page that
 * isn't there, as on any install before the beta, and nothing inside them runs: no reads, no writes.
 */
import type { ReactNode } from "react";
import { NotFound } from "@/features/placeholder/ScreenPlaceholder";
import { useSession } from "@/lib/session";

export function TavoBetaOnly({ children }: { children: ReactNode }) {
  const beta = useSession().config?.features?.tavoBeta === true;
  return beta ? <>{children}</> : <NotFound />;
}
