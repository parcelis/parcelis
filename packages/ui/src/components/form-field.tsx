"use client";

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cn } from "../lib/utils";
import { Label } from "./label";

type RequiredMode = "native" | "aria" | "none";

type FormFieldContextValue = {
  controlId: string;
  hintId: string;
  errorId: string;
  hasHint: boolean;
  hasError: boolean;
  required: boolean;
  requiredMode: RequiredMode;
  error?: string | null;
  hint?: React.ReactNode;
};

const FormFieldContext = React.createContext<FormFieldContextValue | null>(null);

function useFormFieldContext() {
  return React.useContext(FormFieldContext);
}

function mergeDescribedBy(...values: Array<string | undefined | null | false>) {
  const tokens = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const token of value.split(/\s+/)) {
      const trimmed = token.trim();
      if (trimmed) tokens.add(trimmed);
    }
  }
  return tokens.size > 0 ? Array.from(tokens).join(" ") : undefined;
}

export function RequiredIndicator({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("ml-1 text-[11px] font-normal tracking-wide text-parcelis-gray", className)}
    >
      * (REQUIRED)
    </span>
  );
}

export interface FormFieldProps extends React.HTMLAttributes<HTMLDivElement> {
  controlId?: string;
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: string | null;
  required?: boolean;
  requiredMode?: RequiredMode;
}

export function FormField({
  controlId: controlIdProp,
  label,
  hint,
  error,
  required = false,
  requiredMode = "native",
  className,
  children,
  ...props
}: FormFieldProps) {
  const generatedId = React.useId();
  const controlId = controlIdProp ?? `${generatedId}-control`;
  const hintId = `${generatedId}-hint`;
  const errorId = `${generatedId}-error`;
  const hasHint = Boolean(hint);
  const hasError = Boolean(error);

  const value = React.useMemo<FormFieldContextValue>(
    () => ({
      controlId,
      hintId,
      errorId,
      hasHint,
      hasError,
      required,
      requiredMode,
      error,
      hint,
    }),
    [controlId, hintId, errorId, hasHint, hasError, required, requiredMode, error, hint],
  );

  return (
    <FormFieldContext.Provider value={value}>
      <div className={cn("flex min-w-0 flex-col gap-1.5", className)} {...props}>
        {label !== undefined ? (
          <>
            <FormLabel>{label}</FormLabel>
            <FormControl>{children}</FormControl>
            {hint ? <FormHint>{hint}</FormHint> : null}
            {error ? <FormError>{error}</FormError> : null}
          </>
        ) : (
          children
        )}
      </div>
    </FormFieldContext.Provider>
  );
}

export interface FormFieldsetProps extends React.FieldsetHTMLAttributes<HTMLFieldSetElement> {
  legend?: React.ReactNode;
  hint?: React.ReactNode;
  error?: string | null;
  required?: boolean;
}

export function FormFieldset({
  legend,
  hint,
  error,
  required = false,
  className,
  children,
  "aria-describedby": ariaDescribedByProp,
  ...props
}: FormFieldsetProps) {
  const generatedId = React.useId();
  const controlId = `${generatedId}-group`;
  const hintId = `${generatedId}-hint`;
  const errorId = `${generatedId}-error`;
  const hasHint = Boolean(hint);
  const hasError = Boolean(error);

  const value = React.useMemo<FormFieldContextValue>(
    () => ({
      controlId,
      hintId,
      errorId,
      hasHint,
      hasError,
      required,
      requiredMode: "aria",
      error,
      hint,
    }),
    [controlId, hintId, errorId, hasHint, hasError, required, error, hint],
  );

  const describedBy = mergeDescribedBy(
    ariaDescribedByProp,
    hasHint ? hintId : undefined,
    hasError ? errorId : undefined,
  );

  return (
    <FormFieldContext.Provider value={value}>
      <fieldset
        aria-describedby={describedBy}
        aria-invalid={hasError ? true : undefined}
        aria-required={required ? true : undefined}
        className={cn("m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0", className)}
        {...props}
      >
        {legend !== undefined ? (
          <>
            <FormLegend>{legend}</FormLegend>
            {children}
            {hint ? <FormHint>{hint}</FormHint> : null}
            {error ? <FormError>{error}</FormError> : null}
          </>
        ) : (
          children
        )}
      </fieldset>
    </FormFieldContext.Provider>
  );
}

export interface FormLabelProps extends React.LabelHTMLAttributes<HTMLLabelElement> {
  required?: boolean;
}

export function FormLabel({
  className,
  children,
  htmlFor,
  required: requiredProp,
  ...props
}: FormLabelProps) {
  const ctx = useFormFieldContext();
  const isRequired = requiredProp ?? ctx?.required ?? false;

  return (
    <Label
      className={cn("flex flex-wrap items-baseline gap-x-1", className)}
      htmlFor={htmlFor ?? ctx?.controlId}
      {...props}
    >
      <span>{children}</span>
      {isRequired ? <RequiredIndicator /> : null}
    </Label>
  );
}

export interface FormLegendProps extends React.HTMLAttributes<HTMLLegendElement> {
  required?: boolean;
}

export function FormLegend({
  className,
  children,
  required: requiredProp,
  ...props
}: FormLegendProps) {
  const ctx = useFormFieldContext();
  const isRequired = requiredProp ?? ctx?.required ?? false;

  return (
    <legend
      className={cn("flex flex-wrap items-baseline gap-x-1 text-sm font-medium text-parcelis-charcoal", className)}
      {...props}
    >
      <span>{children}</span>
      {isRequired ? <RequiredIndicator /> : null}
    </legend>
  );
}

export interface FormControlProps extends React.HTMLAttributes<HTMLElement> {
  hasError?: boolean;
  required?: boolean;
  requiredMode?: RequiredMode;
}

const invalidControlClassName =
  "border-red-600 focus:border-red-600 focus:ring-2 focus:ring-red-600/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 dark:border-red-400 dark:focus:border-red-400 dark:focus:ring-red-400/25 dark:focus-visible:outline-red-400";

export const FormControl = React.forwardRef<HTMLElement, FormControlProps>(
  (
    {
      children,
      className,
      hasError: hasErrorProp,
      required: requiredProp,
      requiredMode: requiredModeProp,
      "aria-describedby": ariaDescribedByProp,
      ...props
    },
    ref,
  ) => {
    const ctx = useFormFieldContext();
    const hasError = hasErrorProp ?? ctx?.hasError ?? false;
    const isRequired = requiredProp ?? ctx?.required ?? false;
    const requiredMode = requiredModeProp ?? ctx?.requiredMode ?? "native";

    const childProps = React.isValidElement(children)
      ? (children.props as Record<string, unknown>)
      : {};
    const childDescribedBy =
      typeof childProps["aria-describedby"] === "string"
        ? (childProps["aria-describedby"] as string)
        : undefined;
    const childId = typeof childProps.id === "string" ? (childProps.id as string) : undefined;

    const describedBy = mergeDescribedBy(
      ariaDescribedByProp,
      childDescribedBy,
      ctx?.hasHint ? ctx.hintId : undefined,
      hasError && ctx ? ctx.errorId : undefined,
    );

    const slotProps: Record<string, unknown> = {
      ...props,
      id: childId ?? ctx?.controlId,
      "aria-describedby": describedBy,
      "aria-invalid": hasError ? true : undefined,
      className: cn(hasError ? invalidControlClassName : undefined, className),
    };

    if (isRequired && requiredMode === "native") {
      slotProps.required = true;
    } else if (isRequired && requiredMode === "aria") {
      slotProps["aria-required"] = true;
    }

    return (
      <Slot ref={ref} {...slotProps}>
        {children}
      </Slot>
    );
  },
);

FormControl.displayName = "FormControl";

export function FormHint({ className, id, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  const ctx = useFormFieldContext();
  return (
    <p
      id={id ?? ctx?.hintId}
      className={cn("text-xs text-parcelis-gray", className)}
      {...props}
    />
  );
}

export function FormError({
  className,
  id,
  children,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  const ctx = useFormFieldContext();
  const message = children ?? ctx?.error;
  if (!message) {
    return null;
  }

  return (
    <p
      id={id ?? ctx?.errorId}
      role="alert"
      className={cn("text-xs font-medium text-red-700 dark:text-red-400", className)}
      {...props}
    >
      {message}
    </p>
  );
}
