"use client";

import * as React from "react";
import { CalendarDays } from "lucide-react";
import { Button } from "./button";
import { Calendar, type CalendarProps } from "./calendar";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { cn } from "../lib/utils";

type DatePickerProps = {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: React.AriaAttributes["aria-invalid"];
  disabledDates?: CalendarProps["disabled"];
};

export function DatePicker({
  id,
  value,
  onChange,
  disabled,
  placeholder = "Select a date",
  className,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
  disabledDates,
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  const selected = value ? new Date(`${value}T00:00:00.000Z`) : undefined;
  const endYear = Math.max(new Date().getUTCFullYear() + 25, selected?.getUTCFullYear() ?? 0);

  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          className={cn(
            "w-full justify-start text-left font-normal aria-invalid:border-red-700",
            !selected && "text-parcelis-gray",
            className,
          )}
          disabled={disabled}
          type="button"
          variant="secondary"
        >
          <CalendarDays aria-hidden="true" className="size-4 shrink-0 text-parcelis-gray" />
          {selected
            ? selected.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
            : placeholder}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-auto p-0"
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          setOpen(false);
        }}
      >
        <Calendar
          autoFocus
          defaultMonth={selected}
          disabled={disabledDates}
          endMonth={new Date(Date.UTC(endYear, 11, 31))}
          mode="single"
          selected={selected}
          timeZone="UTC"
          onSelect={(date) => {
            if (!date) return;
            onChange(date.toISOString().slice(0, 10));
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
