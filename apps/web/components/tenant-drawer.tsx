"use client";

import * as React from "react";
import {
  createTenantInputSchema,
  isTenantRentAgainReasonRequired,
  rentAgainSchema,
  updateTenantInputSchema,
  type RentAgain,
} from "@parcelis/schemas";
import { ChevronRight, Phone, UserRound } from "lucide-react";
import Image from "next/image";
import { Controller, type Path } from "react-hook-form";
import {
  Button,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  FormControl,
  FormError,
  FormField,
  FormLabel,
  Input,
  Select,
  Textarea,
} from "@parcelis/ui";
import { isDuplicateTenantEmailError } from "./api-client";
import { FormAlert, useParcelisForm } from "./forms";
import { ImageUploadPanel } from "./image-upload-panel";
import {
  mapServerError,
  shouldSuppressFieldServerError,
  type FormFieldMetadataMap,
} from "../lib/form-validation";

export type TenantFormState = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  emergencyContactFirstName: string;
  emergencyContactLastName: string;
  emergencyContactPhone: string;
  accountStatus: "activated" | "invitation_pending" | "disabled";
  insuranceStatus: "active" | "expired" | "not_on_file";
  rentAgain: RentAgain | null;
  rentAgainReason: string;
};

export const initialTenantFormState: TenantFormState = {
  firstName: "",
  lastName: "",
  email: "",
  phone: "",
  emergencyContactFirstName: "",
  emergencyContactLastName: "",
  emergencyContactPhone: "",
  accountStatus: "invitation_pending",
  insuranceStatus: "not_on_file",
  rentAgain: null,
  rentAgainReason: "",
};

export type TenantAssessmentSnapshot = Pick<TenantFormState, "rentAgain" | "rentAgainReason">;

export function toTenantCreateInput(form: TenantFormState) {
  return {
    firstName: form.firstName,
    lastName: form.lastName,
    email: form.email,
    phone: form.phone,
    emergencyContactFirstName: form.emergencyContactFirstName,
    emergencyContactLastName: form.emergencyContactLastName,
    emergencyContactPhone: form.emergencyContactPhone,
    accountStatus: form.accountStatus,
    insuranceStatus: form.insuranceStatus,
  };
}

export function toTenantUpdateInput(
  id: number,
  form: TenantFormState,
  initialAssessment: TenantAssessmentSnapshot,
) {
  const reason = form.rentAgain ? form.rentAgainReason.trim() || null : null;
  const initialReason = initialAssessment.rentAgain
    ? initialAssessment.rentAgainReason.trim() || null
    : null;
  const assessmentChanged =
    form.rentAgain !== initialAssessment.rentAgain || reason !== initialReason;
  return {
    id,
    firstName: form.firstName,
    lastName: form.lastName,
    email: form.email,
    phone: form.phone,
    emergencyContactFirstName: form.emergencyContactFirstName,
    emergencyContactLastName: form.emergencyContactLastName,
    emergencyContactPhone: form.emergencyContactPhone,
    accountStatus: form.accountStatus,
    insuranceStatus: form.insuranceStatus,
    ...(assessmentChanged ? { rentAgain: form.rentAgain, rentAgainReason: reason } : {}),
  };
}

type TenantDrawerStep = "tenant" | "emergency";

const TENANT_STEP_FIELDS: readonly Path<TenantFormState>[] = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "accountStatus",
  "insuranceStatus",
  "rentAgain",
  "rentAgainReason",
];

const EMERGENCY_STEP_FIELDS: readonly Path<TenantFormState>[] = [
  "emergencyContactFirstName",
  "emergencyContactLastName",
  "emergencyContactPhone",
];

const ALL_TENANT_FIELDS: readonly Path<TenantFormState>[] = [
  ...TENANT_STEP_FIELDS,
  ...EMERGENCY_STEP_FIELDS,
];

const tenantFieldMetadata: FormFieldMetadataMap<
  TenantFormState,
  "create" | "edit",
  { showRentAgain: boolean },
  Path<TenantFormState>
> = {
  firstName: { required: true },
  lastName: { required: true },
  email: { required: true },
  accountStatus: { required: true },
  insuranceStatus: { required: true },
  rentAgainReason: {
    required: ({ values, context }) =>
      context.showRentAgain && isTenantRentAgainReasonRequired(values.rentAgain),
    dependencies: ["rentAgain"],
  },
};

type TenantDrawerProps = {
  drawerTitle: string;
  error?: Error | null;
  initialValues?: TenantFormState;
  initialAssessment?: TenantAssessmentSnapshot;
  tenantId?: number | null;
  imageFile?: File | null;
  imageUrl?: string | null;
  isImageDeletePending?: boolean;
  isPending: boolean;
  onImageChange: (file: File | null) => void;
  onImageDelete?: () => void;
  onOpenChange: (open: boolean) => void;
  onSubmit: (form: TenantFormState, imageFile: File | null) => void;
  open: boolean;
  showRentAgain?: boolean;
  submitLabel: string;
};

function formatStatus(status: string) {
  return status
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function normalizeEmail(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function TenantDrawer({
  drawerTitle,
  error,
  initialValues = initialTenantFormState,
  initialAssessment = initialTenantFormState,
  tenantId = null,
  imageFile = null,
  imageUrl = null,
  isImageDeletePending = false,
  isPending,
  onImageChange,
  onImageDelete,
  onOpenChange,
  onSubmit,
  open,
  showRentAgain = false,
  submitLabel,
}: TenantDrawerProps) {
  const [currentStep, setCurrentStep] = React.useState<TenantDrawerStep>("tenant");
  const [imagePreviewUrl, setImagePreviewUrl] = React.useState(imageUrl);
  const [dismissedError, setDismissedError] = React.useState<Error | null>(null);
  const [submittedEmail, setSubmittedEmail] = React.useState<string | null>(null);
  const [submittedRecordId, setSubmittedRecordId] = React.useState<number | null>(tenantId);
  const isEdit = tenantId !== null;
  const schema = isEdit ? updateTenantInputSchema : createTenantInputSchema;

  const adaptValues = React.useCallback(
    (values: TenantFormState) => {
      if (tenantId !== null) {
        return toTenantUpdateInput(tenantId, values, initialAssessment);
      }
      return toTenantCreateInput(values);
    },
    [initialAssessment, tenantId],
  );

  const revealErrorStep = React.useCallback((path: Path<TenantFormState>) => {
    if (EMERGENCY_STEP_FIELDS.includes(path)) {
      setCurrentStep("emergency");
    } else {
      setCurrentStep("tenant");
    }
  }, []);

  const form = useParcelisForm<
    TenantFormState,
    typeof createTenantInputSchema | typeof updateTenantInputSchema,
    "create" | "edit",
    { showRentAgain: boolean }
  >({
    schema,
    defaultValues: initialValues,
    action: isEdit ? "edit" : "create",
    context: { showRentAgain },
    metadata: tenantFieldMetadata,
    adaptValues,
    fieldOrder: ALL_TENANT_FIELDS,
    onRevealError: revealErrorStep,
  });

  const { resetForm, setError: setFieldError, clearErrors, setFormError, focusFieldOrAlert } = form;
  const watchedValues = form.watch();
  const activeError = error && error !== dismissedError ? error : null;
  const isSameRecord = submittedRecordId === tenantId;
  const isDuplicateEmail = Boolean(activeError && isDuplicateTenantEmailError(activeError));
  const emailChangedSinceSubmit =
    submittedEmail !== null &&
    shouldSuppressFieldServerError(submittedEmail, watchedValues.email, normalizeEmail);

  React.useEffect(() => {
    if (!imageFile) {
      setImagePreviewUrl(imageUrl);
      return;
    }

    const previewUrl = URL.createObjectURL(imageFile);
    setImagePreviewUrl(previewUrl);
    return () => URL.revokeObjectURL(previewUrl);
  }, [imageFile, imageUrl]);

  const previousOpenRef = React.useRef(open);
  const previousTenantIdRef = React.useRef(tenantId);
  React.useEffect(() => {
    if (!open && previousOpenRef.current) {
      setCurrentStep("tenant");
      setDismissedError(null);
      setSubmittedEmail(null);
      resetForm(initialValues);
    } else if (open && (!previousOpenRef.current || previousTenantIdRef.current !== tenantId)) {
      setCurrentStep("tenant");
      setDismissedError(null);
      setSubmittedEmail(null);
      resetForm(initialValues);
    }
    previousOpenRef.current = open;
    previousTenantIdRef.current = tenantId;
  }, [initialValues, open, resetForm, tenantId]);

  React.useEffect(() => {
    if (!error) {
      setDismissedError(null);
    }
  }, [error]);

  React.useEffect(() => {
    if (!open || !activeError) {
      return;
    }

    if (isDuplicateEmail) {
      if (!isSameRecord || emailChangedSinceSubmit) {
        setDismissedError(activeError);
        return;
      }
      setFormError(null);
      setFieldError("email", { type: "server", message: activeError.message });
      setCurrentStep("tenant");
      focusFieldOrAlert("email");
      return;
    }

    const mapped = mapServerError(activeError);
    setFormError(mapped.formError ?? null);
  }, [
    activeError,
    emailChangedSinceSubmit,
    focusFieldOrAlert,
    isDuplicateEmail,
    isSameRecord,
    open,
    setFieldError,
    setFormError,
  ]);

  function setOpen(nextOpen: boolean) {
    if (!nextOpen) {
      setCurrentStep("tenant");
      setDismissedError(null);
      setSubmittedEmail(null);
      resetForm(initialValues);
      onImageChange(null);
    }
    onOpenChange(nextOpen);
  }

  async function goToStep(nextStep: TenantDrawerStep) {
    if (nextStep === currentStep) return;
    if (nextStep === "emergency") {
      const stepPaths = showRentAgain
        ? TENANT_STEP_FIELDS
        : TENANT_STEP_FIELDS.filter((path) => path !== "rentAgain" && path !== "rentAgainReason");
      const valid = await form.validateStep(stepPaths);
      if (!valid) return;
    }
    setCurrentStep(nextStep);
  }

  const handleFinalSubmit = form.createSubmitHandler(
    (_data, rawValues) => {
      setSubmittedEmail(normalizeEmail(rawValues.email));
      setSubmittedRecordId(tenantId);
      setDismissedError(null);
      onSubmit(rawValues, imageFile);
    },
    { isPending },
  );

  const firstNameRegistration = form.register("firstName");
  const lastNameRegistration = form.register("lastName");
  const emailRegistration = form.register("email", {
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      if (isDuplicateEmail && activeError) {
        if (shouldSuppressFieldServerError(submittedEmail, event.target.value, normalizeEmail)) {
          setDismissedError(activeError);
          clearErrors("email");
        }
      }
    },
  });
  const phoneRegistration = form.register("phone");
  const accountStatusRegistration = form.register("accountStatus");
  const insuranceStatusRegistration = form.register("insuranceStatus");
  const rentAgainReasonRegistration = form.register("rentAgainReason");
  const emergencyFirstNameRegistration = form.register("emergencyContactFirstName");
  const emergencyLastNameRegistration = form.register("emergencyContactLastName");
  const emergencyPhoneRegistration = form.register("emergencyContactPhone");

  const duplicateEmailBannerMessage =
    isDuplicateEmail && isSameRecord && !emailChangedSinceSubmit && activeError
      ? activeError.message
      : null;

  return (
    <Drawer onOpenChange={setOpen} open={open}>
      <DrawerContent size="lg">
        <DrawerHeader className="flex items-center gap-3">
          <DrawerClose />
          <DrawerTitle>{drawerTitle}</DrawerTitle>
        </DrawerHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          noValidate
          onSubmit={(event) => {
            event.stopPropagation();
            if (currentStep === "tenant") {
              event.preventDefault();
              void goToStep("emergency");
              return;
            }
            void handleFinalSubmit(event);
          }}
        >
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="px-4 py-5 md:px-6">
              <div className="grid gap-4 rounded-lg border border-parcelis-border bg-parcelis-charcoal p-4 text-white md:grid-cols-[3rem_minmax(0,1fr)_8rem_8rem] md:items-center dark:bg-parcelis-slate">
                <div className="grid h-12 w-12 place-items-center rounded-md bg-white/10 text-parcelis-green">
                  {imagePreviewUrl ? (
                    <Image
                      alt="Selected tenant"
                      className="h-full w-full rounded-md object-cover"
                      src={imagePreviewUrl}
                      height={48}
                      unoptimized
                      width={48}
                    />
                  ) : (
                    <UserRound className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-base font-bold text-white">
                    {watchedValues.firstName || watchedValues.lastName
                      ? `${watchedValues.firstName} ${watchedValues.lastName}`.trim()
                      : "Tenant Name"}
                  </p>
                  <div className="mt-1 space-y-0.5 text-sm font-medium text-white/70">
                    <p className="truncate">{watchedValues.email || "Email Address"}</p>
                    <p className="truncate">{watchedValues.phone || "Phone Number"}</p>
                  </div>
                </div>
                <div className="border-white/15 md:border-l md:pl-8">
                  <p className="text-xs font-semibold uppercase text-white/55">Account</p>
                  <p className="mt-1 text-base font-semibold text-white">
                    {formatStatus(watchedValues.accountStatus)}
                  </p>
                </div>
                <div className="border-white/15 md:border-l md:pl-8">
                  <p className="text-xs font-semibold uppercase text-white/55">Insurance</p>
                  <p className="mt-1 text-base font-semibold text-white">
                    {formatStatus(watchedValues.insuranceStatus)}
                  </p>
                </div>
              </div>
            </div>

            <div className="grid gap-10 px-4 py-6 md:px-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
              <div className="grid gap-6 lg:sticky lg:top-6 lg:self-start">
                <aside className="overflow-hidden rounded-md border border-parcelis-border bg-white dark:bg-parcelis-slate">
                  {[
                    { icon: UserRound, label: "Tenant Details", step: "tenant" as const },
                    { icon: Phone, label: "Emergency Contact", step: "emergency" as const },
                  ].map(({ icon: Icon, label, step }) => {
                    const isActive = currentStep === step;

                    return (
                      <button
                        className={`flex w-full items-center gap-3 px-4 py-4 text-left transition hover:bg-parcelis-porcelain/70 hover:text-parcelis-charcoal ${
                          step === "emergency" ? "border-t border-parcelis-border" : ""
                        } ${
                          isActive
                            ? "bg-parcelis-porcelain/70 text-parcelis-charcoal dark:bg-parcelis-charcoal/55"
                            : "text-parcelis-gray"
                        }`}
                        key={step}
                        onClick={() => void goToStep(step)}
                        type="button"
                      >
                        <Icon
                          className={`h-5 w-5 ${isActive ? "text-parcelis-green" : "text-parcelis-gray"}`}
                        />
                        <span className="text-sm font-semibold">{label}</span>
                      </button>
                    );
                  })}
                </aside>
                <ImageUploadPanel
                  acceptedImageDescription="JPG, PNG, WebP, or GIF"
                  alt="Selected tenant"
                  imagePreviewUrl={imagePreviewUrl}
                  isDeletePending={isImageDeletePending}
                  onDelete={() => {
                    if (imageFile) onImageChange(null);
                    else onImageDelete?.();
                  }}
                  onImageChange={onImageChange}
                  title="Tenant Image"
                />
              </div>

              <section>
                <h3 className="text-xl font-bold text-parcelis-charcoal">
                  {currentStep === "tenant" ? "Tenant Details" : "Emergency Contact"}
                </h3>
                {currentStep === "tenant" ? (
                  <div className="mt-5 flex flex-col gap-5">
                    <div className="flex flex-col gap-5 sm:flex-row">
                      <FormField
                        className="flex-1"
                        error={form.getFieldError("firstName")}
                        required={form.isRequired("firstName")}
                      >
                        <FormLabel>First Name</FormLabel>
                        <FormControl>
                          <Input
                            {...firstNameRegistration}
                            ref={(element) => {
                              firstNameRegistration.ref(element);
                              form.registerFocusTarget("firstName")(element);
                            }}
                          />
                        </FormControl>
                        <FormError />
                      </FormField>
                      <FormField
                        className="flex-1"
                        error={form.getFieldError("lastName")}
                        required={form.isRequired("lastName")}
                      >
                        <FormLabel>Last Name</FormLabel>
                        <FormControl>
                          <Input
                            {...lastNameRegistration}
                            ref={(element) => {
                              lastNameRegistration.ref(element);
                              form.registerFocusTarget("lastName")(element);
                            }}
                          />
                        </FormControl>
                        <FormError />
                      </FormField>
                    </div>

                    <FormField
                      error={form.getFieldError("email")}
                      required={form.isRequired("email")}
                    >
                      <FormLabel>Email</FormLabel>
                      <FormControl>
                        <Input
                          type="email"
                          {...emailRegistration}
                          ref={(element) => {
                            emailRegistration.ref(element);
                            form.registerFocusTarget("email")(element);
                          }}
                        />
                      </FormControl>
                      <FormError />
                    </FormField>

                    <FormField
                      error={form.getFieldError("phone")}
                      required={form.isRequired("phone")}
                    >
                      <FormLabel>Phone</FormLabel>
                      <FormControl>
                        <Input
                          type="tel"
                          {...phoneRegistration}
                          ref={(element) => {
                            phoneRegistration.ref(element);
                            form.registerFocusTarget("phone")(element);
                          }}
                        />
                      </FormControl>
                      <FormError />
                    </FormField>

                    <div className="flex flex-col gap-5 sm:flex-row">
                      <FormField
                        className="flex-1"
                        error={form.getFieldError("accountStatus")}
                        required={form.isRequired("accountStatus")}
                      >
                        <FormLabel>Account Status</FormLabel>
                        <FormControl>
                          <Select
                            {...accountStatusRegistration}
                            ref={(element) => {
                              accountStatusRegistration.ref(element);
                              form.registerFocusTarget("accountStatus")(element);
                            }}
                          >
                            <option value="activated">Activated</option>
                            <option value="invitation_pending">Invitation Pending</option>
                            <option value="disabled">Disabled</option>
                          </Select>
                        </FormControl>
                        <FormError />
                      </FormField>
                      <FormField
                        className="flex-1"
                        error={form.getFieldError("insuranceStatus")}
                        required={form.isRequired("insuranceStatus")}
                      >
                        <FormLabel>Insurance Status</FormLabel>
                        <FormControl>
                          <Select
                            {...insuranceStatusRegistration}
                            ref={(element) => {
                              insuranceStatusRegistration.ref(element);
                              form.registerFocusTarget("insuranceStatus")(element);
                            }}
                          >
                            <option value="active">Active</option>
                            <option value="expired">Expired</option>
                            <option value="not_on_file">Not on File</option>
                          </Select>
                        </FormControl>
                        <FormError />
                      </FormField>
                    </div>

                    {showRentAgain ? (
                      <div className="flex flex-col gap-5">
                        <FormField
                          error={form.getFieldError("rentAgain")}
                          required={form.isRequired("rentAgain")}
                        >
                          <FormLabel>Eligible to re-rent</FormLabel>
                          <Controller
                            control={form.control}
                            name="rentAgain"
                            render={({ field }) => (
                              <FormControl>
                                <Select
                                  name={field.name}
                                  onBlur={field.onBlur}
                                  onChange={(event) => {
                                    const nextValue = rentAgainSchema.parse(event.target.value);
                                    field.onChange(nextValue);
                                    void form.revalidateDependents(["rentAgainReason"]);
                                  }}
                                  ref={(element) => {
                                    field.ref(element);
                                    if (element) form.registerFocusTarget("rentAgain")(element);
                                  }}
                                  value={field.value ?? ""}
                                >
                                  <option disabled value="">
                                    Not assessed
                                  </option>
                                  <option value="YES">Yes</option>
                                  <option value="NO">No</option>
                                  <option value="REVIEW">Review</option>
                                </Select>
                              </FormControl>
                            )}
                          />
                          <FormError />
                        </FormField>

                        <FormField
                          error={form.getFieldError("rentAgainReason")}
                          required={form.isRequired("rentAgainReason")}
                        >
                          <FormLabel>Re-rental Reason</FormLabel>
                          <FormControl>
                            <Textarea
                              maxLength={2000}
                              placeholder="Add context for this re-rental assessment..."
                              rows={3}
                              {...rentAgainReasonRegistration}
                              ref={(element) => {
                                rentAgainReasonRegistration.ref(element);
                                form.registerFocusTarget("rentAgainReason")(element);
                              }}
                            />
                          </FormControl>
                          <FormError />
                        </FormField>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="mt-5 flex flex-col gap-5">
                    <div className="flex flex-col gap-5 sm:flex-row">
                      <FormField
                        className="flex-1"
                        error={form.getFieldError("emergencyContactFirstName")}
                        required={form.isRequired("emergencyContactFirstName")}
                      >
                        <FormLabel>First Name</FormLabel>
                        <FormControl>
                          <Input
                            {...emergencyFirstNameRegistration}
                            ref={(element) => {
                              emergencyFirstNameRegistration.ref(element);
                              form.registerFocusTarget("emergencyContactFirstName")(element);
                            }}
                          />
                        </FormControl>
                        <FormError />
                      </FormField>
                      <FormField
                        className="flex-1"
                        error={form.getFieldError("emergencyContactLastName")}
                        required={form.isRequired("emergencyContactLastName")}
                      >
                        <FormLabel>Last Name</FormLabel>
                        <FormControl>
                          <Input
                            {...emergencyLastNameRegistration}
                            ref={(element) => {
                              emergencyLastNameRegistration.ref(element);
                              form.registerFocusTarget("emergencyContactLastName")(element);
                            }}
                          />
                        </FormControl>
                        <FormError />
                      </FormField>
                    </div>

                    <FormField
                      error={form.getFieldError("emergencyContactPhone")}
                      required={form.isRequired("emergencyContactPhone")}
                    >
                      <FormLabel>Phone</FormLabel>
                      <FormControl>
                        <Input
                          type="tel"
                          {...emergencyPhoneRegistration}
                          ref={(element) => {
                            emergencyPhoneRegistration.ref(element);
                            form.registerFocusTarget("emergencyContactPhone")(element);
                          }}
                        />
                      </FormControl>
                      <FormError />
                    </FormField>
                  </div>
                )}

                {currentStep === "emergency" && duplicateEmailBannerMessage ? (
                  <div
                    className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800/70 dark:bg-red-950/40 dark:text-red-300"
                    role="alert"
                  >
                    <span className="min-w-0 break-words font-medium">
                      {duplicateEmailBannerMessage}
                    </span>
                    <button
                      className="shrink-0 font-semibold underline hover:no-underline"
                      onClick={() => {
                        setCurrentStep("tenant");
                        focusFieldOrAlert("email");
                      }}
                      type="button"
                    >
                      Edit email
                    </button>
                  </div>
                ) : null}

                {form.formError ? (
                  <FormAlert className="mt-4" message={form.formError} ref={form.formAlertRef} />
                ) : null}
              </section>
            </div>
          </div>
          <DrawerFooter className="flex items-center justify-between gap-3">
            <Button
              className="min-w-40"
              onClick={() => setOpen(false)}
              type="button"
              variant="secondary"
            >
              Cancel
            </Button>
            <Button className="min-w-40" disabled={isPending} type="submit">
              {currentStep === "tenant" ? "Next" : submitLabel}
              {currentStep === "tenant" ? <ChevronRight className="h-4 w-4" /> : null}
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
