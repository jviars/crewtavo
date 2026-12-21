/**
 * Server-rendered website-project state: the live preview (slots already filled), publishing rows,
 * versions and the site's own Railway/domain state. The board's own files still come through
 * boardData; this is only what needs the API.
 */
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export interface WebsitePublish {
  id: string;
  project_id: string;
  company_id: string;
  version_id: string;
  automatic: boolean;
  state: "queued" | "going" | "live" | "failed" | "superseded";
  data_hash: string | null;
  railway_deployment_id: string | null;
  url: string | null;
  logs_url: string | null;
  error: string | null;
  queued_by: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface WebsiteVersion {
  id: string;
  version: number;
  source_hash: string;
  created_at: string;
}

export interface WebsiteSite {
  project_id: string;
  company_id: string;
  railway_service_id: string | null;
  railway_domain: string | null;
  custom_domain: string | null;
  custom_domain_id: string | null;
  custom_domain_status: string | null;
  domain_records: Array<{ type: string; purpose: string; name: string; host: string; value: string; ok: boolean }>;
  live_publish_id: string | null;
  republish_after: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebsiteState {
  project: { id: string; title: string; kind: "website" };
  site: WebsiteSite | null;
  versions: WebsiteVersion[];
  publishes: WebsitePublish[];
  railway: { connected: boolean; on_railway: boolean; can_connect: boolean; oauth: boolean; tokensUrl: string | null; projectName: string | null; error: string | null };
  design: { matches: boolean; checked: boolean };
}

export interface WebsitePreview {
  page: string;
  pages: string[];
  html: string;
}

export const activePublish = (state: WebsiteState | undefined) => state?.publishes.find((publish) => publish.state === "queued" || publish.state === "going") ?? null;
export const livePublish = (state: WebsiteState | undefined) => state?.publishes.find((publish) => publish.state === "live") ?? null;

export function useWebsiteState(projectId: string | undefined, enabled: boolean, filesStamp = "") {
  return useQuery({
    queryKey: ["assistant-website", projectId, filesStamp],
    enabled: enabled && Boolean(projectId),
    queryFn: () => api.get<WebsiteState>(`/assistant/websites/${projectId}`),
    refetchInterval: (query) => (activePublish(query.state.data) ? 2500 : false),
  });
}

export function useWebsitePreview(projectId: string | undefined, page: string | null, enabled: boolean, filesStamp = "") {
  return useQuery({
    queryKey: ["assistant-website-preview", projectId, page ?? "", filesStamp],
    enabled: enabled && Boolean(projectId),
    queryFn: () => api.get<WebsitePreview>(`/assistant/websites/${projectId}/preview${page ? `?page=${encodeURIComponent(page)}` : ""}`),
    staleTime: 5_000,
  });
}
