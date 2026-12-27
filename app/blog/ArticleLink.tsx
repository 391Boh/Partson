"use client";

import { Check, Link2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export default function ArticleLink({ url }: { url: string }) {
  const [state, setState] = useState<"ready" | "copied" | "manual">("ready");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state === "manual") field.current?.select();
    if (state !== "copied") return;
    const timer = window.setTimeout(() => setState("ready"), 2500);
    return () => window.clearTimeout(timer);
  }, [state]);

  return state === "manual" ? (
    <input ref={field} className="blog-copy-url" readOnly value={url} aria-label="Посилання на статтю"
      onBlur={() => setState("ready")} onFocus={event => event.target.select()} />
  ) : (
    <button type="button" className="blog-copy" aria-live="polite" onClick={async () => {
      try {
        await navigator.clipboard.writeText(url);
        setState("copied");
      } catch {
        setState("manual");
      }
    }}>
      {state === "copied" ? <Check size={17} aria-hidden="true" /> : <Link2 size={17} aria-hidden="true" />}
      {state === "copied" ? "Скопійовано" : "Копіювати посилання"}
    </button>
  );
}
