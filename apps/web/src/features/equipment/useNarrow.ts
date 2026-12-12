import { useEffect, useState } from "react";

/** Where a page's columns stack and its tables turn into lists (base.css .two-col). */
const NARROW = "(max-width: 900px)";

/** Whether the window is a phone's width, following it as it turns or resizes. Equipment's and Inventory's tables become lists there. */
export function useNarrow() {
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia(NARROW).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const change = () => setNarrow(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return narrow;
}
