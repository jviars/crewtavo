/**
 * The owner's spare keys, shown once: when they create the owner account, and when they make a new
 * set in Settings → Profile. The main way to keep them is the key file (lib/keyFile.ts): download it
 * now, upload it on the sign-in page if they forget their password while Crewtavo can't email them.
 * Printing is there for people who'd rather keep paper.
 */
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { escapeHtml } from "@/lib/html";
import { KEY_FILE_NAME, keyFileText } from "@/lib/keyFile";
import styles from "./auth.module.css";
import { t } from "@/lib/i18n";

/** Prints just the keys, from a hidden frame, so the rest of the page stays out of it. */
export function printKeys(keys: string[], email: string) {
  const frame = document.createElement("iframe");
  Object.assign(frame.style, { position: "fixed", width: "0", height: "0", border: "0" });
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  // The three button names are bold, as they are on the sign-in page; everything else is escaped.
  const bold = (text: string) => `\u0001${text}\u0002`;
  const how = escapeHtml(t("Forgot your password? On the Crewtavo sign-in page, choose {forgot}, then {owner}, then {type}, and type your email and one of these keys. Each key works once.", {
    forgot: bold(t("Forgot password")), owner: bold(t("I'm the owner: use my key file")), type: bold(t("No file? Type a key")),
  })).replace(/\u0001/g, "<b>").replace(/\u0002/g, "</b>");
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>Crewtavo spare keys</title>
<style>body{font-family:-apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:#111;padding:40px;max-width:560px}
h1{font-size:22px;margin:0 0 4px}p{line-height:1.5}ol{columns:2;font:600 20px/2.1 ui-monospace,Menlo,Consolas,monospace;padding-left:28px}.muted{color:#555;font-size:13px}</style></head>
<body><h1>${escapeHtml(t("Crewtavo spare keys"))}</h1><div class="muted">${escapeHtml(email)} · ${escapeHtml(window.location.origin)} · ${escapeHtml(t("made {date}", { date: new Date().toLocaleDateString() }))}</div>
<ol>${keys.map((k) => `<li>${escapeHtml(k)}</li>`).join("")}</ol>
<p>${how}</p>
<p class="muted">${escapeHtml(t("Keep this somewhere safe. Anyone with a key and your email can get into your account."))}</p></body></html>`);
  doc.close();
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
  setTimeout(() => frame.remove(), 60_000);
}

/**
 * On a phone, the key file goes to the share sheet (Files, Google Drive, Notes, a password manager)
 * rather than into Downloads, where most people never look. True once it went somewhere; false if
 * the person closed the sheet, or this browser can't share files (then use downloadKeyFile).
 */
export async function shareKeyFile(keys: string[], email: string): Promise<boolean> {
  const text = keyFileText({ email, address: window.location.origin, made: new Date(), keys });
  const file = new File([text], KEY_FILE_NAME, { type: "text/plain" });
  if (!navigator.canShare?.({ files: [file] })) return false;
  try {
    await navigator.share({ files: [file], title: t("Crewtavo key file") });
    return true;
  } catch {
    return false;
  }
}

/** Whether this is a phone or tablet that can put the key file in the share sheet. */
export const sharesFiles = () =>
  typeof navigator !== "undefined" && typeof navigator.canShare === "function" && window.matchMedia("(pointer: coarse)").matches;

export function downloadKeyFile(keys: string[], email: string) {
  const text = keyFileText({ email, address: window.location.origin, made: new Date(), keys });
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: KEY_FILE_NAME });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * The key file to download (or the keys to print), then "I saved it" before going on. `bar` puts
 * the last button in the screen's action bar (a setup screen, not a dialog).
 */
export function SpareKeysSheet({ keys, email, doneLabel, onDone, busy = false, bar = false }: { keys: string[]; email: string; doneLabel: string; onDone: () => void; busy?: boolean; bar?: boolean }) {
  const [kept, setKept] = useState(false);
  const [saved, setSaved] = useState(false);
  const done = <Button variant={saved ? "primary" : "secondary"} disabled={!saved} loading={busy} onClick={onDone}>{doneLabel}</Button>;
  const sheet = (
    <div className={styles.keySheet}>
      <p className={styles.sub} style={{ margin: 0 }}>
        {t("This is your key file. If you ever forget your password, you'll upload it on the sign-in page to get back in. Save it somewhere you won't lose it, like your phone's Files app or Google Drive. You won't see it again.")}
      </p>
      <div className={styles.keyFile}>
        <span className={styles.keyIcon} aria-hidden="true"><Icon name="lock" size={20} /></span>
        <span className="grow" style={{ minWidth: 0 }}>
          <span className={styles.keyName}>{KEY_FILE_NAME}</span>
          <span className={styles.hint}>{t.plural(keys.length, { one: "{count} key, it works once", other: "{count} keys, each works once" })}</span>
        </span>
        <Button variant={kept ? "secondary" : "primary"} icon="download" onClick={() => { downloadKeyFile(keys, email); setKept(true); }}>{t("Download")}</Button>
      </div>
      <details className={styles.fold}>
        <summary>{t("Rather keep it on paper? See the keys")}</summary>
        {/* Each key on one line (a key split across lines is easy to copy wrong); two columns when they fit. */}
        <ol className={styles.keys} aria-label={t("Spare keys")}>
          {keys.map((key) => <li key={key}>{key}</li>)}
        </ol>
        <div className={styles.foldActs}><Button size="sm" icon="printer" onClick={() => { printKeys(keys, email); setKept(true); }}>{t("Print the keys")}</Button></div>
      </details>
      <p className={styles.note}>
        {t.plural(keys.length, { one: "The key in the file works once, so the file gets you in one time. It only works while Crewtavo can't email you; once your email is connected, Forgot password sends you a link instead. Anyone who has the file can get into your account, so don't share it.", other: "Each key in the file works once, so the file gets you in up to {count} times. It only works while Crewtavo can't email you; once your email is connected, Forgot password sends you a link instead. Anyone who has the file can get into your account, so don't share it." })}
      </p>
      <label className={styles.saved} data-off={!kept || undefined}>
        <input type="checkbox" checked={saved} disabled={!kept} onChange={(e) => setSaved(e.target.checked)} />
        <span>{kept ? t("I saved my key file somewhere safe") : t("Download the key file (or print the keys) first")}</span>
      </label>
      {!bar && done}
    </div>
  );
  return bar ? <>{sheet}<div className={styles.acts}>{done}</div></> : sheet;
}
