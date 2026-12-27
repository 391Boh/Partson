"use client";

import { useRef, useState } from "react";
import { ArrowUpRight, Search, X } from "lucide-react";
import Link from "app/components/SmartLink";

type Entry = { title: string; excerpt: string; href: string };

const normalize = (text: string) => text.toLocaleLowerCase("uk-UA").replace(/[’'ʼ]/g, "").trim();

export default function BlogFinder({ entries }: { entries: Entry[] }) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const words = normalize(query).split(/\s+/).filter(Boolean);
  const results = words.length ? entries.filter(entry => {
    const text = normalize(entry.title + " " + entry.excerpt);
    return words.every(word => text.includes(word));
  }) : [];
  const visible = open && words.length > 0;

  return (
    <div className="blog-finder" role="search" aria-label="Пошук у блозі"
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          input.current?.focus();
          setOpen(false);
        }
      }}>
      <Search size={20} aria-hidden="true" />
      <input ref={input} type="search" autoComplete="off" placeholder="Знайти статтю" aria-label="Знайти статтю"
        value={query} onChange={event => { setQuery(event.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || !visible) return;
          if (event.key === "ArrowDown" || event.key === "Enter") {
            const first = event.currentTarget.parentElement?.querySelector("a");
            if (first) {
              event.preventDefault();
              if (event.key === "Enter") first.click();
              else first.focus();
            }
          }
        }} />
      {query && <button type="button" aria-label="Очистити пошук" onClick={() => {
        setQuery("");
        input.current?.focus();
      }}><X size={18} aria-hidden="true" /></button>}
      <span className="sr-only" role="status">{visible ? `Знайдено статей — ${results.length}` : ""}</span>
      {visible && (
        <div className="blog-finder-results">
          {results.length ? results.map(entry => (
            <Link key={entry.href} href={entry.href} prefetch={false}>
              {entry.title}<ArrowUpRight size={18} aria-hidden="true" />
            </Link>
          )) : <p>Статей за цим запитом немає. Спробуйте інше слово.</p>}
        </div>
      )}
    </div>
  );
}
