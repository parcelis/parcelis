"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { cn } from "../lib/utils";

type ChipSelectProps<Value extends string> = {
  id: string;
  options: readonly { value: Value; label: string }[];
  value: Value | null;
  onChange: (value: Value | null) => void;
  placeholder: string;
  disabled?: boolean;
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
};

export function ChipSelect<Value extends string>({
  id,
  options,
  value,
  onChange,
  placeholder,
  disabled,
  required,
  invalid,
  describedBy,
}: ChipSelectProps<Value>) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const selected = options.find((option) => option.value === value);
  const term = search.trim().toLowerCase();
  const matches = options.filter(
    (option) => option.value !== value && `${option.label} ${option.value}`.toLowerCase().includes(term),
  );
  const listId = `${id}-options`;
  const active = matches[activeIndex];
  const expanded = open && !disabled;

  function close() {
    setOpen(false);
    setSearch("");
    setActiveIndex(0);
  }

  function select(option: Value) {
    onChange(option);
    close();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && expanded) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const index = expanded && matches.length ? (activeIndex + step + matches.length) % matches.length : 0;
      setOpen(true);
      setActiveIndex(index);
      document.getElementById(`${listId}-${index}`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && expanded) {
      event.preventDefault();
      if (active) select(active.value);
    }
  }

  return (
    <div
      className="flex flex-col gap-1.5"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      <div
        className={cn(
          "flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-parcelis-border bg-white p-1.5 focus-within:border-parcelis-green focus-within:ring-1 focus-within:ring-parcelis-green dark:bg-parcelis-slate",
          disabled && "opacity-50",
          invalid && "border-red-700",
        )}
      >
        {selected ? (
          <span className="inline-flex max-w-full items-center gap-1 rounded border border-parcelis-green/40 bg-parcelis-green/10 py-0.5 pl-2 pr-0.5 text-sm font-medium text-parcelis-charcoal">
            {selected.label}
            <button
              aria-label={`Remove ${selected.label}`}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-parcelis-gray hover:text-parcelis-charcoal focus-visible:outline focus-visible:outline-parcelis-green"
              disabled={disabled}
              onClick={() => {
                onChange(null);
                input.current?.focus();
                setSearch("");
                setActiveIndex(0);
                setOpen(true);
              }}
              type="button"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </span>
        ) : null}
        <input
          aria-activedescendant={expanded && active ? `${listId}-${activeIndex}` : undefined}
          aria-autocomplete="list"
          aria-controls={expanded ? listId : undefined}
          aria-describedby={describedBy}
          aria-expanded={expanded}
          aria-invalid={invalid || undefined}
          aria-required={required}
          autoComplete="off"
          className="min-h-6 min-w-20 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-parcelis-gray"
          disabled={disabled}
          id={id}
          onChange={(event) => {
            setSearch(event.target.value);
            setActiveIndex(0);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder={selected ? undefined : placeholder}
          ref={input}
          role="combobox"
          value={search}
        />
      </div>
      {expanded ? (
        <div className="rounded-md border border-parcelis-border bg-white p-1 shadow-sm dark:bg-parcelis-slate">
          <ul className="max-h-48 overflow-y-auto" id={listId} role="listbox">
            {matches.map((option, index) => (
              <li
                aria-selected={false}
                className={cn(
                  "cursor-pointer rounded px-2.5 py-2 text-sm",
                  index === activeIndex && "bg-parcelis-porcelain font-medium text-parcelis-charcoal",
                )}
                id={`${listId}-${index}`}
                key={option.value}
                onClick={() => select(option.value)}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => setActiveIndex(index)}
                role="option"
              >
                {option.label}
              </li>
            ))}
          </ul>
          {!matches.length ? (
            <p className="px-2.5 py-2 text-sm text-parcelis-gray" role="status">
              {term ? "No matching options." : "No other options available."}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
