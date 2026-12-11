/**
 * Scanning a part's barcode or QR code, or a shelf's label, with the phone's camera (scan.ts reads
 * them): Scan on Inventory and My truck finds a part, and in counting a truck or picking parts each
 * scan adds one. A code no part has yet can be put on one here (set_part_code): anyone on the team
 * on a part without one, those who keep the price list on any. Without a camera (a computer, or the
 * camera not allowed) a photo of the code, or the code typed, does the same. The field app opens
 * these, so every word goes through t().
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { FormError } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { Select } from "@/components/ui/Select";
import { supabase, unwrap } from "@/lib/api";
import { t } from "@/lib/i18n";
import { hasRole, useSession } from "@/lib/session";
import { qty, useLocations, useOnHand, useParts, type Part } from "./inventoryData";
import { codeReader, partFor, readScan, type CodeReader } from "./scan";
import styles from "./Inventory.module.css";

type Said = { text: string; tone?: "warning" };
type Camera = "starting" | "on" | "blocked" | "none";

/** A code seen again within this long is the same one still in view, not another scan. */
const STILL_IN_VIEW = 1000;

export function Scanner({ hint, onPart, onPlace, onStop }: {
  /** Said under the camera until something's scanned. */
  hint?: string;
  /** A part scanned: what to say about it (how many now, where it is). */
  onPart: (part: Part) => string;
  /** A shelf's label scanned. Without it, a shelf's label is said not to be a part's. */
  onPlace?: (id: string) => void;
  /** Stop scanning, when it's part of a form. */
  onStop?: () => void;
}) {
  const session = useSession();
  const queryClient = useQueryClient();
  const parts = useParts(session.company.id);
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<Camera>("starting");
  const [reader, setReader] = useState<CodeReader | null>(null);
  const [readerFailed, setReaderFailed] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [unknown, setUnknown] = useState<string | null>(null);
  const [pick, setPick] = useState("");
  const [typed, setTyped] = useState("");
  const last = useRef({ value: "", seen: 0 });
  const keepsPriceList = hasRole(session, "admin", "office", "estimator");

  // The camera on the back, for as long as this is open.
  useEffect(() => {
    let stream: MediaStream | null = null;
    let closed = false;
    void (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return setCamera("none");
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (closed) return s.getTracks().forEach((track) => track.stop());
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play().catch(() => undefined);
        }
        setCamera("on");
      } catch (error) {
        const name = (error as { name?: string } | null)?.name;
        setCamera(name === "NotAllowedError" || name === "SecurityError" ? "blocked" : "none");
      }
    })();
    return () => {
      closed = true;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    let live = true;
    codeReader().then(
      (r) => live && setReader(r),
      () => live && setReaderFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);

  const handle = (raw: string, from: "camera" | "photo" | "typed") => {
    // Waiting to hear which part an unknown code is on.
    if (unknown) return;
    const scanned = readScan(raw);
    if (!scanned) return;
    const value = raw.trim();
    const now = Date.now();
    // A code held in front of the camera counts once; the next box with the same code counts again
    // once the camera's been off the first for a moment.
    if (from === "camera" && value === last.current.value && now - last.current.seen < STILL_IN_VIEW) {
      last.current.seen = now;
      return;
    }
    last.current = { value, seen: now };
    if (scanned.kind === "place") {
      if (onPlace) onPlace(scanned.id);
      else setSaid({ text: t("That's a shelf's label. Scan a part's code."), tone: "warning" });
      return;
    }
    if (!parts.data) return setSaid({ text: t("Still loading the parts. Scan it again in a moment."), tone: "warning" });
    const part = partFor(parts.data, scanned);
    if (part) {
      navigator.vibrate?.(30);
      return setSaid({ text: onPart(part) });
    }
    if (scanned.kind === "part") return setSaid({ text: t("That part isn't on the price list anymore."), tone: "warning" });
    setPick("");
    setSaid(null);
    setUnknown(scanned.code);
  };
  // The camera's loop reads the latest handle, with this render's parts and counts.
  const handleRef = useRef(handle);
  handleRef.current = handle;

  // What the camera sees, read four times a second.
  useEffect(() => {
    if (camera !== "on" || !reader) return;
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      const v = video.current;
      if (v && v.readyState >= 2 && v.videoWidth > 0) {
        try {
          const found = await reader.detect(v);
          if (!stopped && found[0]?.rawValue) handleRef.current(found[0].rawValue, "camera");
        } catch {
          // A frame it couldn't read: the next one.
        }
      }
      if (!stopped) timer = window.setTimeout(tick, 250);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [camera, reader]);

  const readPhoto = async (file: File) => {
    if (!reader) return setSaid({ text: readerFailed ? t("This phone can't read codes. Type the code instead.") : t("Getting ready to read codes. Try again in a moment."), tone: "warning" });
    try {
      const image = await createImageBitmap(file).catch(() => file);
      const found = await reader.detect(image);
      if (found[0]?.rawValue) handleRef.current(found[0].rawValue, "photo");
      else setSaid({ text: t("No code found in that photo. Take it closer, or type the code."), tone: "warning" });
    } catch {
      setSaid({ text: t("Couldn't read that photo. Type the code instead."), tone: "warning" });
    }
  };

  const findTyped = () => {
    if (!typed.trim()) return;
    handle(typed, "typed");
    setTyped("");
  };

  const assign = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const part = (parts.data ?? []).find((p) => p.id === pick);
      if (!part || !unknown) throw new Error(t("Pick the part this code is on."));
      unwrap(await supabase().rpc("set_part_code", { p_part: part.id, p_code: unknown }));
      return { ...part, barcode: unknown };
    },
    onSuccess: (part) => {
      queryClient.setQueryData<Part[]>(["material-choices", session.company.id], (list) => list?.map((p) => (p.id === part.id ? part : p)));
      void queryClient.invalidateQueries({ queryKey: ["material-choices", session.company.id] });
      setUnknown(null);
      navigator.vibrate?.(30);
      setSaid({ text: onPart(part) });
    },
  });

  const option = (p: Part) => <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>;
  const noCode = (parts.data ?? []).filter((p) => !p.barcode);
  const withCode = (parts.data ?? []).filter((p) => p.barcode);

  return (
    <div className={styles.scanner}>
      {camera === "starting" || camera === "on" ? (
        <div className={styles.scanView}>
          <video ref={video} muted playsInline aria-label={t("Camera")} />
          <span className={styles.scanFrame} aria-hidden="true" />
          {camera === "starting" && <span className={styles.scanWait}>{t("Starting the camera…")}</span>}
        </div>
      ) : (
        <p className={styles.scanNote}>
          <Icon name="camera" size={16} />
          <span>{camera === "blocked" ? t("Crewtavo isn't allowed to use the camera. Allow it in your browser's settings, or use a photo or type the code.") : t("There's no camera here. Use a photo of the code, or type it.")}</span>
        </p>
      )}
      {readerFailed && camera === "on" && <p className={styles.scanNote}><Icon name="alert" size={16} /><span>{t("This phone can't read codes. Type the code instead.")}</span></p>}

      {unknown ? (
        <div className={styles.scanUnknown}>
          <p>
            {t("No part has this code yet:")} <code>{unknown}</code>
          </p>
          <Select className="select" value={pick} onChange={(e) => setPick(e.target.value)} aria-label={t("Which part is it?")} autoFocus>
            <option value="">{t("Which part is it?")}</option>
            <optgroup label={t("No code yet")}>{noCode.map(option)}</optgroup>
            {keepsPriceList && withCode.length > 0 && <optgroup label={t("Has another code")}>{withCode.map(option)}</optgroup>}
          </Select>
          <FormError error={assign.error} />
          <div className={styles.scanActions}>
            <Button onClick={() => { setUnknown(null); assign.reset(); }}>{t("Not now")}</Button>
            <Button variant="primary" icon="check" loading={assign.isPending} disabled={!pick} onClick={() => assign.mutate()}>{t("Put the code on it")}</Button>
          </div>
        </div>
      ) : (
        <p className={styles.scanSaid} data-tone={said?.tone} aria-live="polite">{said?.text ?? hint}</p>
      )}

      <div className={styles.scanTools}>
        <span className={styles.scanTyped}>
          <input
            className="input"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              // Not the form this is in: Enter finds the code.
              if (e.key === "Enter") {
                e.preventDefault();
                findTyped();
              }
            }}
            placeholder={t("Or type the code")}
            aria-label={t("Code")}
            enterKeyHint="search"
            autoComplete="off"
          />
          <Button onClick={findTyped} disabled={!typed.trim()}>{t("Find")}</Button>
        </span>
        <label className="btn">
          <Icon name="image" size={16} />
          {t("Use a photo")}
          <input type="file" accept="image/*" className="sr-only" onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void readPhoto(file);
          }} />
        </label>
        {onStop && <Button variant="ghost" onClick={onStop}>{t("Stop scanning")}</Button>}
      </div>
    </div>
  );
}

/**
 * Scan on Inventory and My truck: a part's code says where it is and how many; a shelf's label
 * opens the place.
 */
export function FindByScan({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const navigate = useNavigate();
  const locations = useLocations(session.company.id);
  const onHand = useOnHand(session.company.id);
  const where = (part: Part) => {
    const at = (onHand.data ?? [])
      .filter((r) => r.service_id === part.id && r.quantity !== 0)
      .flatMap((r) => {
        const place = locations.data?.find((l) => l.id === r.location_id);
        return place ? [{ name: place.name, quantity: r.quantity }] : [];
      })
      .sort((a, b) => b.quantity - a.quantity);
    if (!at.length) return t("{part}: not on a truck or in the shop", { part: part.name });
    return t("{part}: {places}", { part: part.name, places: at.map((x) => `${x.name} ${qty(x.quantity)} ${part.unit}`).join(" · ") });
  };
  return (
    <Dialog open onClose={onClose} title={t("Scan a part")} description={t("Point the camera at a part's barcode or QR code to see where it is, or at a shelf's label to open it.")}>
      <Scanner onPart={where} onPlace={(id) => { onClose(); navigate(`/inventory/locations/${id}`); }} />
      <div className="form-actions">
        <Button onClick={onClose}>{t("Done")}</Button>
      </div>
    </Dialog>
  );
}
