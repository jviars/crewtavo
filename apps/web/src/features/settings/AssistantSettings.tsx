/**
 * Settings → AI assistants, for everyone: the one place to add Crewtavo to Claude or ChatGPT (the
 * connector link and the steps for each), the assistants you've connected and what each can change,
 * and, for owners and admins, the company's own limits and what assistants did
 * (features/apps/AssistantAccess.tsx). The Claude and ChatGPT pages under Apps point here.
 *
 * Also here, because it's each person's own: using your ChatGPT plan for Crewtavo's own AI
 * (features/apps/ChatGptPlan.tsx).
 */
import type { ChatWebSearch } from "@crewtavo/core/assistantChat";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { Section } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { copyText } from "@/lib/clipboard";
import { mergeSettings } from "@/lib/companySettings";
import { hasRole, useSession } from "@/lib/session";
import { AssistantAccess, ConnectedAssistants, TeamAssistants } from "@/features/apps/AssistantAccess";
import { ChatGptPlanCard } from "@/features/apps/ChatGptPlan";
import { AssistantCommandsSettings, AssistantMemorySettings, AssistantPromptsSettings, AssistantSkillsSettings } from "./AssistantTavoTools";
import { CONNECTOR_STEPS } from "@/features/apps/assistantConnections";
import styles from "./settings.module.css";
import { msg, t } from "@/lib/i18n";

export function AssistantSettings() {
  const session = useSession();
  const mcpUrl = `${window.location.origin}/mcp`;
  return (
    <>
      <Section level={3} title={t("Connect Claude or ChatGPT")}>
        <div className="set-stack">
          <p className="set-note">
            {t("Ask about your clients and schedule, or have it set up your price list, crews, checklists, booking forms, guides and automations for you. It signs in as you, so it never sees more than you can.")}
          </p>
          <div className={styles.connector}>
            <code className="code-pill">{mcpUrl}</code>
            <Button icon="copy" onClick={() => copyText(mcpUrl, t("Connector link copied"))}>{t("Copy")}</Button>
          </div>
          <details className={styles.howTo}>
            <summary>{t("How to add it")}</summary>
            <div className="set-stack">
              <strong className="small">Claude</strong>
              <ol className="app-steps">{CONNECTOR_STEPS.anthropic.map((s) => <li key={s}>{t(s)}</li>)}</ol>
              <strong className="small">ChatGPT</strong>
              <ol className="app-steps">{CONNECTOR_STEPS.chatgpt.map((s) => <li key={s}>{t(s)}</li>)}</ol>
            </div>
          </details>
        </div>
      </Section>
      <ConnectedAssistants />
      {/* Not an assistant that uses Crewtavo, but Crewtavo's own AI on this person's ChatGPT plan: shown to whoever may connect one. */}
      {session.role !== "subcontractor" && <ChatGptPlanCard where="settings" />}
      <AssistantSkillsSettings />
      <AssistantCommandsSettings />
      <AssistantPromptsSettings />
      <AssistantMemorySettings />
      {hasRole(session, "admin") && (
        <Section level={3} title={t("For everyone at {company}", { company: session.company.name })}>
          <AssistantAccess />
          <WebSearchRow />
        </Section>
      )}
      {session.role === "owner" && <TeamAssistants />}
    </>
  );
}

const WEB_SEARCH_CHOICES: Record<ChatWebSearch, { label: string; about: string }> = {
  everyone: { label: msg("Everyone"), about: msg("Anyone on the team can have Tavo search the web in a chat") },
  office: { label: msg("Owners, admins and the office"), about: msg("Crew members and subcontractors answer from the business alone") },
  off: { label: msg("Off"), about: msg("Nobody's Tavo searches the web, whatever the chat's pill says") },
};

/**
 * Who may search the web with Tavo (decision 8): everyone by default, or kept to the office, or off —
 * searching costs the business a little each time. The pill in the chat only shows for someone who may.
 */
function WebSearchRow() {
  const session = useSession();
  const queryClient = useQueryClient();
  const { company } = session;
  const assistants = ((company.settings ?? {}) as { assistants?: { web_search?: unknown } }).assistants ?? {};
  const current: ChatWebSearch = assistants.web_search === "off" ? "off" : assistants.web_search === "office" ? "office" : "everyone";
  const save = useMutation({
    scope: { id: `settings:${company.id}` },
    mutationFn: async (choice: ChatWebSearch) => {
      await mergeSettings(company.id, { assistants: { web_search: choice } } as never);
    },
    onSuccess: async () => {
      await session.refresh();
      queryClient.invalidateQueries({ queryKey: ["assistant", company.id, "options"] });
    },
  });
  // Shown only where the beta switch has the web in the chat at all: otherwise there is nothing to limit.
  if (session.config?.features?.tavoBeta !== true) return null;
  return (
    <div className="set-row" data-testid="web-search-setting">
      <div className="set-row-text">
        <span className="set-row-label">{t("Searching the web")}</span>
        <span className="set-row-hint">{t(WEB_SEARCH_CHOICES[save.isPending && save.variables ? save.variables : current].about)}</span>
      </div>
      <Select
        className="select input-sm"
        value={save.isPending && save.variables ? save.variables : current}
        disabled={save.isPending}
        aria-label={t("Who may search the web with Tavo")}
        onChange={(e) => save.mutate(e.target.value as ChatWebSearch)}
      >
        {(Object.keys(WEB_SEARCH_CHOICES) as ChatWebSearch[]).map((key) => (
          <option key={key} value={key}>{t(WEB_SEARCH_CHOICES[key].label)}</option>
        ))}
      </Select>
    </div>
  );
}
