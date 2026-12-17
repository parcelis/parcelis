"use client";

import * as React from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  useForm,
  type DefaultValues,
  type FieldErrors,
  type FieldPath,
  type FieldValues,
  type Path,
  type Resolver,
  type UseFormReturn,
} from "react-hook-form";
import type { z } from "zod";
import {
  isFieldRequired,
  resolveFirstErrorPath,
  zodPathToFieldPath,
  type FormFieldMetadataMap,
} from "../../lib/form-validation";

type ZodSchemaType = z.ZodTypeAny;

export type UseParcelisFormOptions<
  TFormValues extends FieldValues,
  TSchema extends ZodSchemaType,
  TAction extends string = string,
  TContext = unknown,
> = {
  schema: TSchema;
  defaultValues: DefaultValues<TFormValues>;
  action: TAction;
  context: TContext;
  metadata?: FormFieldMetadataMap<TFormValues, TAction, TContext, Path<TFormValues>>;
  adaptValues?: (values: TFormValues) => z.input<TSchema>;
  fieldOrder?: readonly Path<TFormValues>[];
  onRevealError?: (path: Path<TFormValues>) => void;
};

function collectErrorPaths(errors: FieldErrors, prefix = ""): string[] {
  const paths: string[] = [];
  for (const [key, value] of Object.entries(errors)) {
    if (!value || typeof value !== "object") continue;
    const nextPath = prefix ? `${prefix}.${key}` : key;
    if ("message" in value || "type" in value) {
      paths.push(nextPath);
    } else {
      paths.push(...collectErrorPaths(value as FieldErrors, nextPath));
    }
  }
  return paths;
}

function getNestedValue(obj: unknown, path: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  let current: unknown = obj;
  for (const segment of path.split(".")) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function useParcelisForm<
  TFormValues extends FieldValues,
  TSchema extends ZodSchemaType,
  TAction extends string = string,
  TContext = unknown,
>({
  schema,
  defaultValues,
  action,
  context,
  metadata,
  adaptValues,
  fieldOrder = [],
  onRevealError,
}: UseParcelisFormOptions<TFormValues, TSchema, TAction, TContext>) {
  const [attemptedPaths, setAttemptedPaths] = React.useState<Set<string>>(() => new Set());
  const [formError, setFormError] = React.useState<string | null>(null);
  const formAlertRef = React.useRef<HTMLDivElement | null>(null);
  const focusFrameRef = React.useRef<number | null>(null);
  const focusTargetsRef = React.useRef(new Map<string, HTMLElement>());

  const baseResolver = React.useMemo(
    () => zodResolver(schema as never) as unknown as Resolver<TFormValues, unknown, z.output<TSchema>>,
    [schema],
  );

  const resolver = React.useMemo<Resolver<TFormValues, unknown, z.output<TSchema>>>(
    () => async (values, resolverContext, options) => {
      const input = adaptValues ? adaptValues(values) : values;
      return baseResolver(input as unknown as TFormValues, resolverContext, options);
    },
    [adaptValues, baseResolver],
  );

  const form = useForm<TFormValues, unknown, z.output<TSchema>>({
    defaultValues,
    resolver,
    mode: "onTouched",
    reValidateMode: "onChange",
    shouldUnregister: false,
    shouldFocusError: false,
  });

  const cancelPendingFocus = React.useCallback(() => {
    if (focusFrameRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = null;
    }
  }, []);

  React.useEffect(() => cancelPendingFocus, [cancelPendingFocus]);

  const registerFocusTarget = React.useCallback((path: Path<TFormValues>) => {
    return (element: HTMLElement | null) => {
      if (element) {
        focusTargetsRef.current.set(path, element);
      } else {
        focusTargetsRef.current.delete(path);
      }
    };
  }, []);

  const focusFieldOrAlert = React.useCallback(
    (path: Path<TFormValues> | null) => {
      cancelPendingFocus();
      if (typeof window === "undefined") return;

      if (path && onRevealError) {
        onRevealError(path);
      }

      focusFrameRef.current = window.requestAnimationFrame(() => {
        focusFrameRef.current = null;
        if (path) {
          const target = focusTargetsRef.current.get(path);
          if (target && typeof target.focus === "function") {
            target.focus();
            target.scrollIntoView?.({ block: "nearest" });
            return;
          }
          try {
            form.setFocus(path);
            return;
          } catch {
            // Fall through to form alert if control ref is not registered/mounted.
          }
        }
        formAlertRef.current?.focus();
      });
    },
    [cancelPendingFocus, form, onRevealError],
  );

  const markAttempted = React.useCallback((paths: readonly Path<TFormValues>[]) => {
    if (paths.length === 0) return;
    setAttemptedPaths((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const path of paths) {
        if (!next.has(path)) {
          next.add(path);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const isPathVisibleError = React.useCallback(
    (path: Path<TFormValues>): boolean => {
      const error = getNestedValue(form.formState.errors, path) as { type?: string } | undefined;
      if (!error) return false;
      if (error.type === "server" || error.type === "manual") return true;
      if (form.formState.isSubmitted || attemptedPaths.has(path)) return true;
      return Boolean(getNestedValue(form.formState.touchedFields, path));
    },
    [attemptedPaths, form.formState.errors, form.formState.isSubmitted, form.formState.touchedFields],
  );

  const getFieldError = React.useCallback(
    (path: Path<TFormValues>): string | undefined => {
      if (!isPathVisibleError(path)) return undefined;
      const error = getNestedValue(form.formState.errors, path) as { message?: unknown } | undefined;
      return typeof error?.message === "string" ? error.message : undefined;
    },
    [form.formState.errors, isPathVisibleError],
  );

  const values = form.watch();

  const isRequired = React.useCallback(
    (path: Path<TFormValues>): boolean => {
      const entry = metadata?.[path];
      return isFieldRequired(entry?.required, { values, action, context });
    },
    [action, context, metadata, values],
  );

  const validateStep = React.useCallback(
    async (
      paths: readonly Path<TFormValues>[],
      stepSchema?: z.ZodTypeAny,
    ): Promise<boolean> => {
      markAttempted(paths);
      setFormError(null);

      if (stepSchema) {
        const rawValues = form.getValues();
        const adapted = adaptValues ? adaptValues(rawValues) : rawValues;
        const result = stepSchema.safeParse(adapted);
        if (result.success) {
          form.clearErrors(paths as FieldPath<TFormValues>[]);
          return true;
        }
        const pathSet = new Set<string>(paths);
        const matchedIssues = new Map<string, string>();
        for (const issue of result.error.issues) {
          const issuePath = zodPathToFieldPath(issue.path);
          if (pathSet.has(issuePath) && !matchedIssues.has(issuePath)) {
            matchedIssues.set(issuePath, issue.message);
          }
        }
        for (const path of paths) {
          const message = matchedIssues.get(path);
          if (message) {
            form.setError(path, { type: "manual", message });
          } else {
            form.clearErrors(path);
          }
        }
        if (matchedIssues.size === 0) {
          return true;
        }
        const firstPath = resolveFirstErrorPath(Array.from(matchedIssues.keys()), paths) as Path<TFormValues> | null;
        focusFieldOrAlert(firstPath);
        return false;
      }

      const valid = await form.trigger(paths as FieldPath<TFormValues>[]);
      if (!valid) {
        const errorPaths = collectErrorPaths(form.formState.errors);
        const firstPath = resolveFirstErrorPath(errorPaths, paths) as Path<TFormValues> | null;
        focusFieldOrAlert(firstPath);
      }
      return valid;
    },
    [adaptValues, focusFieldOrAlert, form, markAttempted],
  );

  const revalidateDependents = React.useCallback(
    async (paths: readonly Path<TFormValues>[]) => {
      for (const path of paths) {
        const hasExistingError = Boolean(getNestedValue(form.formState.errors, path));
        const isInteracted =
          form.formState.isSubmitted ||
          attemptedPaths.has(path) ||
          Boolean(getNestedValue(form.formState.touchedFields, path));

        if (isInteracted || hasExistingError) {
          await form.trigger(path as FieldPath<TFormValues>);
        } else {
          form.clearErrors(path);
        }
      }
    },
    [attemptedPaths, form],
  );

  const createSubmitHandler = React.useCallback(
    (
      onValid: (data: z.output<TSchema>, rawValues: TFormValues) => void | Promise<void>,
      options?: { isPending?: boolean },
    ) => {
      return form.handleSubmit(
        async (data) => {
          if (options?.isPending || form.formState.isSubmitting) {
            return;
          }
          setFormError(null);
          await onValid(data, form.getValues());
        },
        (errors) => {
          const errorPaths = collectErrorPaths(errors);
          const ordered = fieldOrder.length > 0 ? fieldOrder : (errorPaths as Path<TFormValues>[]);
          const firstPath = resolveFirstErrorPath(errorPaths, ordered) as Path<TFormValues> | null;
          focusFieldOrAlert(firstPath);
        },
      );
    },
    [fieldOrder, focusFieldOrAlert, form],
  );

  const resetForm = React.useCallback(
    (nextValues?: DefaultValues<TFormValues>) => {
      cancelPendingFocus();
      setAttemptedPaths(new Set());
      setFormError(null);
      form.reset(nextValues ?? defaultValues);
    },
    [cancelPendingFocus, defaultValues, form],
  );

  return {
    ...(form as UseFormReturn<TFormValues, unknown, z.output<TSchema>>),
    attemptedPaths,
    formError,
    setFormError,
    formAlertRef,
    registerFocusTarget,
    focusFieldOrAlert,
    markAttempted,
    getFieldError,
    isRequired,
    validateStep,
    revalidateDependents,
    createSubmitHandler,
    resetForm,
  };
}
