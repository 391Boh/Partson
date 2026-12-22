"use client";

import { useRef } from "react";
import { Search, X } from "lucide-react";

interface DirectorySearchProps {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (query: string) => void;
}

export default function DirectorySearch({ label, placeholder, value, onChange }: DirectorySearchProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="hub-search">
      <Search size={19} aria-hidden />
      <input
        ref={input}
        type="search"
        className="directory-search-input"
        data-search="true"
        value={value}
        aria-label={label}
        placeholder={placeholder || label}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <button type="button" aria-label="Очистити пошук" onClick={() => {
          onChange("");
          input.current?.focus();
        }}>
          <X size={18} aria-hidden />
        </button>
      )}
    </div>
  );
}
