"use client";

import * as React from "react";
import { Clock } from "lucide-react";
import { formatClockInTimeZone } from "@/lib/date";

type LocalTimeClockProps = {
  timeZone: string;
  initialNow: string;
};

export function LocalTimeClock({ timeZone, initialNow }: LocalTimeClockProps) {
  const [now, setNow] = React.useState(() => new Date(initialNow));

  React.useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <span
      className="flex items-center gap-1.5 text-sm font-medium tabular-nums text-parcelis-charcoal"
      title={`Current date and time (${timeZone})`}
    >
      <Clock aria-hidden="true" className="size-4 shrink-0 text-parcelis-green" />
      <time dateTime={now.toISOString()} suppressHydrationWarning>
        {formatClockInTimeZone(now, timeZone)}
      </time>
    </span>
  );
}
