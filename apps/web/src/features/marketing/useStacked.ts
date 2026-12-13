import { useEffect, useState } from "react";

/** Where the two columns stack (base.css .two-col). */
const STACKED = "(max-width: 900px)";

/** Whether the columns are stacked, following the window as it turns or resizes. */
export function useStacked() {
  const [stacked, setStacked] = useState(() => window.matchMedia(STACKED).matches);
  useEffect(() => {
    const query = window.matchMedia(STACKED);
    const change = () => setStacked(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return stacked;
}
