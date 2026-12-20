/**
 * The fields a message can carry ({{client.first_name}}, {{total}}), as buttons that put one where
 * the cursor is in the box being written in: an automation's message (automations/RulePage.tsx) and
 * the business's own invoice email (settings/InvoiceEmailSettings.tsx).
 */
import type { RefObject } from "react";
import { t } from "@/lib/i18n";

export function TokenButtons({ tokens, target, onInsert }: { tokens: ReadonlyArray<{ token: string; label: string }>; target: RefObject<HTMLInputElement | HTMLTextAreaElement | null>; onInsert: (text: string) => void }) {
  return (
    <div className="token-list">
      {tokens.map((v) => (
        <button
          key={v.token}
          type="button"
          className="token"
          title={t(v.label)}
          // Keeps the box's cursor where it is, so the field goes in there.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const el = target.current;
            const token = `{{${v.token}}}`;
            if (!el) return onInsert(token);
            const start = el.selectionStart ?? el.value.length;
            const end = el.selectionEnd ?? start;
            const next = el.value.slice(0, start) + token + el.value.slice(end);
            onInsert(next);
            requestAnimationFrame(() => {
              el.focus();
              el.setSelectionRange(start + token.length, start + token.length);
            });
          }}
        >
          {t(v.label)}
        </button>
      ))}
    </div>
  );
}
