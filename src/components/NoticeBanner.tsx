import { useEffect, useState } from "react";
import { dismissNotice, subscribeNotices, type Notice } from "../state/notices";

export function NoticeBanner() {
  const [notice, setNotice] = useState<Notice | null>(null);
  useEffect(() => subscribeNotices(setNotice), []);
  useEffect(() => {
    if (!notice || notice.kind === "error") return;
    const t = window.setTimeout(dismissNotice, 6000);
    return () => window.clearTimeout(t);
  }, [notice]);
  if (!notice) return null;
  return (
    <div
      role={notice.kind === "error" ? "alert" : "status"}
      className="pointer-events-auto absolute top-2 left-1/2 z-[40] flex max-w-[min(520px,calc(100%-24px))] -translate-x-1/2 items-start gap-3 border border-black bg-white px-3 py-2 shadow-[2px_2px_0_#000]"
    >
      <p className="text-[12px] leading-snug" style={{ color: notice.kind === "error" ? "#9b1c1c" : "#000" }}>
        {notice.message}
      </p>
      <button className="mac-btn shrink-0 px-2 py-0 text-[11px]" onClick={dismissNotice}>
        Dismiss
      </button>
    </div>
  );
}
