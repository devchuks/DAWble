import { useEffect, useState } from "react";
import { canonicalJson, type ProjectSnapshot } from "../../shared/doc";

import { digest } from "lib0/hash/sha256";

/**
 * SHA-256 over the canonical project JSON; the status bar shows the first 6 hex digits. Two synced
 * screens must show the same code when nobody is mid-edit (docs/07-testing.md, layer 4).
 * lib0's SHA-256 rather than crypto.subtle, which browsers withhold from plain-http pages such as
 * a dev server opened from a tablet by LAN address.
 */
export async function contentHash(snapshot: ProjectSnapshot): Promise<string> {
  const bytes = digest(new TextEncoder().encode(canonicalJson(snapshot)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function useSyncCode(snapshot: ProjectSnapshot): string {
  const [code, setCode] = useState("");
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void contentHash(snapshot).then((h) => {
        if (!cancelled) setCode(h.slice(0, 6));
      });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [snapshot]);
  return code;
}
