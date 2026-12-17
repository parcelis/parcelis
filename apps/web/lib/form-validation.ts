export type FieldRequirementRule<
  TValues = Record<string, unknown>,
  TAction extends string = string,
  TContext = unknown,
> = boolean | ((state: { values: TValues; action: TAction; context: TContext }) => boolean);

export type FieldMetadataEntry<
  TValues = Record<string, unknown>,
  TAction extends string = string,
  TContext = unknown,
  TPath extends string = string,
> = {
  required?: FieldRequirementRule<TValues, TAction, TContext>;
  dependencies?: readonly TPath[];
  section?: string;
};

export type FormFieldMetadataMap<
  TValues = Record<string, unknown>,
  TAction extends string = string,
  TContext = unknown,
  TPath extends string = string,
> = Partial<Record<TPath, FieldMetadataEntry<TValues, TAction, TContext, TPath>>>;

export function isFieldRequired<TValues, TAction extends string, TContext>(
  rule: FieldRequirementRule<TValues, TAction, TContext> | undefined,
  state: { values: TValues; action: TAction; context: TContext },
): boolean {
  if (typeof rule === "function") {
    return Boolean(rule(state));
  }
  return Boolean(rule);
}

/**
 * Converts blank/whitespace-only strings to `undefined` for optional fields where omission is allowed.
 */
export function omitBlankString(value: string | null | undefined): string | undefined {
  if (value == null || value.trim() === "") {
    return undefined;
  }
  return value;
}

/**
 * Converts blank/whitespace-only strings to `null` for nullable fields that must be explicitly cleared.
 */
export function nullIfBlank(value: string | null | undefined): string | null {
  if (value == null || value.trim() === "") {
    return null;
  }
  return value;
}

/**
 * Parses an optional numeric input while distinguishing blanks (`undefined`) from explicit `0`
 * and rejecting malformed or non-finite values (`NaN`).
 */
export function parseOptionalNumber(value: string | number | null | undefined): number | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : Number.NaN;
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/**
 * Parses a currency string or number into integer cents, preserving `0`, returning `undefined`
 * for blanks, and `NaN` for malformed values or >2 decimal places.
 */
export function parseCurrencyToCents(value: string | number | null | undefined): number | undefined {
  if (value == null) {
    return undefined;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return Number.NaN;
    const cents = Math.round(value * 100);
    return Math.abs(value * 100 - cents) < 1e-6 ? cents : Number.NaN;
  }
  const trimmed = value.trim().replace(/[$,\s]/g, "");
  if (trimmed === "") {
    return undefined;
  }
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return Number.NaN;
  }
  const [whole = "", frac = ""] = trimmed.split(".");
  const sign = whole.startsWith("-") ? -1 : 1;
  const absWhole = whole.replace(/^-/, "");
  const cents = Number(absWhole) * 100 + Number(frac.padEnd(2, "0"));
  return sign * cents;
}

/**
 * Parses a date input (`YYYY-MM-DD` date-only or ISO instant) into a `Date`, returning `undefined`
 * for blanks and `Invalid Date` for malformed values or impossible calendar dates.
 */
export function parseDateInput(value: string | Date | null | undefined): Date | undefined {
  if (value == null) {
    return undefined;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? new Date(Number.NaN) : value;
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    return undefined;
  }
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return new Date(Number.NaN);
    }
    return parsed;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? new Date(Number.NaN) : parsed;
}

/**
 * Maps Zod issue path segments into a React Hook Form dot-separated path.
 */
export function zodPathToFieldPath(segments: ReadonlyArray<PropertyKey>): string {
  return segments
    .filter((segment) => typeof segment === "string" || typeof segment === "number")
    .map((segment) => String(segment))
    .join(".");
}

export function resolveFirstErrorPath(
  errorPaths: readonly string[],
  orderedPaths: readonly string[] = [],
): string | null {
  if (errorPaths.length === 0) {
    return null;
  }
  const errorSet = new Set(errorPaths);
  for (const path of orderedPaths) {
    if (errorSet.has(path)) {
      return path;
    }
  }
  return errorPaths[0] ?? null;
}

export function isStaleRequest(requestSession: number, currentSession: number): boolean {
  return requestSession !== currentSession;
}

export function shouldSuppressFieldServerError(
  submittedValue: unknown,
  currentValue: unknown,
  normalize: (value: unknown) => unknown = (value) => value,
): boolean {
  return normalize(submittedValue) !== normalize(currentValue);
}

export type ServerErrorMapping<TFieldName extends string = string> = {
  fieldError?: { path: TFieldName; message: string };
  formError?: string;
  reason?: string;
};

type ErrorLike = {
  message?: unknown;
  data?: {
    code?: unknown;
    reason?: unknown;
  };
};

const SAFE_TRPC_CODES = new Set([
  "BAD_REQUEST",
  "CONFLICT",
  "FORBIDDEN",
  "NOT_FOUND",
  "PRECONDITION_FAILED",
  "TOO_MANY_REQUESTS",
  "UNAUTHORIZED",
  "UNPROCESSABLE_CONTENT",
]);

const UNSAFE_ERROR_PATTERNS = [
  /prisma/i,
  /postgres/i,
  /\bsql\b/i,
  /\bselect\b.*\bfrom\b/i,
  /stack/i,
  /at\s+\w+\s+\(/,
  /ECONNREFUSED|ETIMEDOUT/i,
];

function isSafeUserMessage(message: unknown): message is string {
  if (typeof message !== "string") return false;
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 300 || trimmed.includes("\n")) {
    return false;
  }
  return !UNSAFE_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function mapServerError<TFieldName extends string = string>(
  error: unknown,
  options?: {
    reasonMap?: Record<string, { path?: TFieldName; message?: string }>;
    fallbackMessage?: string;
  },
): ServerErrorMapping<TFieldName> {
  const fallbackMessage = options?.fallbackMessage ?? "Unable to save changes. Please try again.";
  if (!error || typeof error !== "object") {
    return { formError: fallbackMessage };
  }

  const err = error as ErrorLike;
  const code = typeof err.data?.code === "string" ? err.data.code : undefined;
  const reason = typeof err.data?.reason === "string" ? err.data.reason : undefined;
  const safeMessage = isSafeUserMessage(err.message) ? err.message.trim() : undefined;

  if (reason && options?.reasonMap?.[reason]) {
    const mapped = options.reasonMap[reason];
    const message = mapped.message ?? safeMessage ?? fallbackMessage;
    if (mapped.path) {
      return {
        reason,
        fieldError: { path: mapped.path, message },
      };
    }
    return { reason, formError: message };
  }

  if (code && SAFE_TRPC_CODES.has(code) && safeMessage) {
    return { reason, formError: safeMessage };
  }

  if (!code && error instanceof Error && isSafeUserMessage(error.message)) {
    return { reason, formError: error.message.trim() };
  }

  return { reason, formError: fallbackMessage };
}
