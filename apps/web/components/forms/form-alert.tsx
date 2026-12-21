"use client";

import * as React from "react";
import { Alert, AlertDescription } from "@parcelis/ui";

export const FormAlert = React.forwardRef<
  HTMLDivElement,
  { message?: string | null; className?: string }
>(({ message, className }, ref) => {
  if (!message) {
    return null;
  }

  return (
    <div ref={ref} tabIndex={-1} className="outline-none">
      <Alert variant="destructive" className={className}>
        <AlertDescription>{message}</AlertDescription>
      </Alert>
    </div>
  );
});

FormAlert.displayName = "FormAlert";
