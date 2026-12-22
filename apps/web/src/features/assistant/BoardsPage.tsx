/**
 * The Projects list: the design boards, campaigns and websites Tavo and the team work on together.
 * One card for each, then the canvas or the website itself at /assistant/boards/<id>.
 */
import { hasDesignMemory } from "@crewtavo/core/assistantBoard";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState, ErrorState } from "@/components/ui/States";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useSession } from "@/lib/session";
import { toast } from "@/lib/toast";
import { useBoards, type BoardProject } from "./boardData";
import { openedFrom } from "./boardLinks";
import { TavoBetaOnly } from "./TavoBetaOnly";
import styles from "./board.module.css";
import { t } from "@/lib/i18n";

export function BoardsPage() {
  return (
    <TavoBetaOnly>
      <Boards />
    </TavoBetaOnly>
  );
}

function Boards() {
  const session = useSession();
  const boards = useBoards();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [making, setMaking] = useState(false);
  const [title, setTitle] = useState("");

  const create = useMutation({
    // Company boards are Marketing work; someone without that area keeps a board of their own, which the list says is Private.
    mutationFn: (name: string) => api.post<{ id: string }>("/assistant/boards", { title: name }),
    onSuccess: (row) => {
      void queryClient.invalidateQueries({ queryKey: ["assistant-boards", session.company.id] });
      setMaking(false);
      setTitle("");
      navigate(`/assistant/boards/${row.id}`, { state: { from: "/assistant/boards" }, viewTransition: true });
    },
    onError: (error) => toast.error(error.message),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = title.trim();
    if (name) create.mutate(name);
  };

  return (
    <div className="page-narrow">
      <PageHeader
        title={t("Projects")}
        lede={t("Design boards, campaigns and websites you and the team make with Tavo.")}
        actions={
          <Button variant="primary" icon="plus" onClick={() => setMaking(true)}>
            {t("New board")}
          </Button>
        }
      />
      {boards.error ? (
        <div className="card"><ErrorState error={boards.error} onRetry={() => void boards.refetch()} /></div>
      ) : boards.data && !boards.data.length ? (
        <div className="card">
          <EmptyState icon="palette" title={t("No boards yet")}>
            {t("Start one, or type /design in the chat with what you want: a shirt, a card, a sign, a web page.")}
          </EmptyState>
        </div>
      ) : (
        <div className={styles.boardGrid}>
          {(boards.data ?? []).map((board) => (
            <BoardCard key={board.id} board={board} />
          ))}
          {!boards.data && Array.from({ length: 3 }, (_, i) => <div key={i} className={styles.boardCardSkeleton} />)}
        </div>
      )}

      <Dialog open={making} onClose={() => setMaking(false)} title={t("New board")} description={t("Give the work a name the team will know it by.")}>
        <form className="dialog-body" onSubmit={submit}>
          <Field label={t("Board name")}>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required autoFocus placeholder={t("Crew shirts")} />
          </Field>
          <div className="form-actions">
            <Button type="button" onClick={() => setMaking(false)}>{t("Cancel")}</Button>
            <Button type="submit" variant="primary" loading={create.isPending}>{t("Make the board")}</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

function BoardCard({ board }: { board: BoardProject }) {
  const memory = hasDesignMemory(board.design_memory);
  const colors = memoryColors(board.design_memory);
  const location = useLocation();
  return (
    <Link to={`/assistant/boards/${board.id}`} state={openedFrom(location)} viewTransition className={styles.boardCard}>
      <span className={styles.boardPreview} aria-hidden="true">
        {colors.length ? (
          colors.map((color) => <span key={color} style={{ background: color }} />)
        ) : (
          <>
            <span />
            <span />
            <span />
          </>
        )}
      </span>
      <span className={styles.boardCardBody}>
        <strong>{board.title}</strong>
        <span className={styles.boardMeta}>
          {board.kind === "website" ? t("Website") : board.kind === "campaign" ? t("Campaign") : t("Design board")}
          {board.personal ? <> · {t("Private")}</> : null}
          {memory && board.kind === "board" ? <> · {t("Design picked")}</> : null}
          {" · "}
          {timeAgo(board.updated_at)}
        </span>
      </span>
      <Icon name="arrowRight" size={16} />
    </Link>
  );
}

function memoryColors(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const colors = (value as { colors?: unknown }).colors;
  if (!Array.isArray(colors)) return [];
  return colors.map((c) => (c && typeof c === "object" && !Array.isArray(c) ? (c as { hex?: unknown }).hex : null)).filter((hex): hex is string => typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex)).slice(0, 5);
}
