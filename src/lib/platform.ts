import { useEffect, useState } from "react";

/**
 * The label for the shortcut modifier: "⌘" on Apple devices, "Ctrl " elsewhere.
 *
 * Pages are prerendered, so the first render has to match the server's; the
 * platform is only known once the island is live.
 */
export function useModKey(): string {
  const [label, setLabel] = useState("Ctrl ");
  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) setLabel("⌘");
  }, []);
  return label;
}
