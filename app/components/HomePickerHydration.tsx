"use client";

import { use, useEffect, type ReactNode } from "react";

// Keep these promises outside React: a suspended hydration attempt can be
// retried before any effect mounts. There are only three homepage sections.
const sections = new Map<string, {
  ready: Promise<void>;
  activate: () => void;
  complete: () => void;
  cancel: () => void;
}>();

export function releaseHomePickerHydration() {
  for (const section of sections.values()) section.cancel();
  sections.clear();
}

function whenNearViewport(id: string): Promise<void> {
  const existing = sections.get(id);
  if (existing) return existing.ready;

  let activate = () => {};
  let complete = () => {};
  let cancel = () => {};
  const ready = new Promise<void>((resolve) => {
    activate = resolve;
    cancel = resolve;
    const section = document.getElementById(id);
    if (!section || typeof IntersectionObserver === "undefined") {
      resolve();
      return;
    }

    let pendingButton: HTMLButtonElement | null = null;
    const stopObserving = () => {
      observer.disconnect();
      for (const event of intentEvents) section.removeEventListener(event, activate, true);
    };
    activate = () => {
      stopObserving();
      resolve();
    };
    // A touch/click can beat a cold import. React cannot synchronously
    // hydrate that boundary yet, so retain one button action until its
    // handlers mount. Links keep their native navigation and modifiers.
    const onClick = (event: MouseEvent) => {
      if (section.hasAttribute("data-home-hydrated") || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (!button || button.disabled || !section.contains(button)) return;
      pendingButton = button;
      event.preventDefault();
      event.stopImmediatePropagation();
      activate();
    };
    complete = () => {
      stopObserving();
      document.removeEventListener("click", onClick, true);
      const button = pendingButton;
      pendingButton = null;
      if (button?.isConnected) button.click();
    };
    cancel = () => {
      pendingButton = null;
      complete();
      resolve();
    };
    const intentEvents = ["pointerover", "pointerdown", "focusin"];
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) activate();
    }, { rootMargin: "400px 0px" });

    observer.observe(section);
    for (const event of intentEvents) section.addEventListener(event, activate, { capture: true, passive: true });
    document.addEventListener("click", onClick, true);
  });
  sections.set(id, { ready, activate, complete, cancel });
  return ready;
}

/** Inside Suspense, retain the server HTML until this picker is near or used.
 * Gate before rendering the lazy child so its code and initialization also wait.
 * React can hydrate each boundary independently and replay an early click.
 */
export default function HomePickerHydration({ id, children }: { id: string; children: ReactNode }) {
  if (typeof window !== "undefined") use(whenNearViewport(id));

  useEffect(() => {
    document.getElementById(id)?.setAttribute("data-home-hydrated", "");
    sections.get(id)?.complete();
  }, [id]);

  return children;
}
