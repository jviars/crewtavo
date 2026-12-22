/** The buttons that take or choose photos on the crew's screens: a visit's photos, and those with "Couldn't do it". */
import type { ChangeEvent } from "react";
import { Spinner } from "@/components/ui/Button";
import { Icon, type IconName } from "@/components/ui/Icon";
import { t } from "@/lib/i18n";

export const coarse = () => window.matchMedia("(pointer: coarse)").matches;

/** One of PhotoPicker's buttons: a file input in a button's clothes. `camera`: opens the camera rather than the phone's photos. */
export function PickButton({ id, label, icon, main, compact, busy, camera, multiple, onPick }: { id?: string; label: string; icon: IconName; main?: boolean; compact?: boolean; busy?: boolean; camera?: boolean; multiple?: boolean; onPick: (files: File[]) => void }) {
  const words = busy ? t("Uploading…") : label;
  return (
    <label className={["btn", compact && "btn-icon", main && "photo-pick-main"].filter(Boolean).join(" ")} title={compact ? label : undefined}>
      {busy ? <Spinner size={18} /> : <Icon name={icon} size={compact ? 20 : 18} />}
      {compact ? <span className="sr-only">{words}</span> : words}
      <input
        id={id}
        type="file"
        accept="image/*"
        capture={camera ? "environment" : undefined}
        multiple={multiple}
        className="sr-only"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onPick(files);
        }}
      />
    </label>
  );
}
