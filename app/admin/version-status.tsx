"use client";

import { useEffect, useState } from "react";
import type { UpdateStatus } from "@/lib/update-check";

export default function VersionStatus() {
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const version = (process.env.APP_BUILD_VERSION || "1.0.0").replace(/^(\d+\.\d+)\.0$/, "$1");
  useEffect(() => {
    const controller = new AbortController();
    let running = false;
    async function refresh() {
      if (document.hidden || running) return;
      running = true;
      try {
        const response = await fetch("/api/admin/updates", { cache: "no-store", signal: controller.signal });
        if (response.ok) {
          const next: UpdateStatus = await response.json();
          if (!controller.signal.aborted && next.status !== "unavailable") setUpdate(next);
        }
      } catch { /* Keep the last known result while disconnected. */ }
      finally { running = false; }
    }
    void refresh();
    const timer = setInterval(refresh, 300_000);
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, []);
  return <span className="app-version">Version {version}
    {update?.status === "available" && <a className="app-update" href={update.url} target="_blank" rel="noopener noreferrer" title="GitHub에 새 업데이트가 있습니다. 서버에 반영하면 표시가 사라집니다.">업데이트 있음</a>}
  </span>;
}
