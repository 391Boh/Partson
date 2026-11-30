"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import type { BlogAdminActionsProps } from "./[slug]/BlogAdminActions";

const Composer = dynamic(() => import("./BlogAdminComposer"), { ssr: false });
const Actions = dynamic(() => import("./[slug]/BlogAdminActions"), { ssr: false });

// Guests need neither the editor nor its Firebase/upload dependencies.
// This is a UI gate; the write endpoints still verify admin credentials.
function useAdminEditor() {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    const read = () => {
      try {
        const uid = localStorage.getItem("user_id");
        setAllowed(Boolean(uid && localStorage.getItem(`partson:isAdmin:${uid}`) === "1"));
      } catch { setAllowed(false); }
    };
    const sync = (event: Event) => setAllowed((event as CustomEvent<{ isAdmin?: boolean }>).detail?.isAdmin === true);
    read();
    window.addEventListener("partson:adminStateChange", sync);
    window.addEventListener("storage", read);
    return () => {
      window.removeEventListener("partson:adminStateChange", sync);
      window.removeEventListener("storage", read);
    };
  }, []);
  return allowed;
}

export function BlogComposerGate() {
  return useAdminEditor() ? <Composer /> : null;
}

export function BlogActionsGate(props: BlogAdminActionsProps) {
  return useAdminEditor() ? <Actions {...props} /> : null;
}
