"use client";

import * as React from "react";
import {
  createNoteInputSchema,
  noteBodySchema,
  updateNoteInputSchema,
  type NoteSubjectInput as NoteSubject,
} from "@parcelis/schemas";
import { usePathname } from "next/navigation";
import { z } from "zod";
import {
  Building2,
  CircleArrowUp,
  DoorOpen,
  FileText,
  Loader2,
  Mail,
  MoreVertical,
  Pencil,
  Phone,
  StickyNotes,
  Trash2,
  UserRound,
  Wrench,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FormControl,
  FormError,
  FormField,
  FormLabel,
  Textarea,
} from "@parcelis/ui";
import { apiClient, queryKeys } from "./api-client";
import { FormAlert, useParcelisForm } from "./forms";
import { LoadingState } from "./loading-state";
import { NoteTimeZoneStatus } from "./note-time-zone-status";
import { hasPermission } from "./property-access";
import { formatDateTimeInTimeZone } from "../lib/date";
import { isStaleRequest, mapServerError } from "../lib/form-validation";

const noteComposerSchema = z.object({
  body: noteBodySchema,
});

const noteComposerMetadata = {
  body: { required: true },
} as const;

const noteEditMetadata = {
  body: { required: true },
} as const;

type NotesTab = "notes" | "files";

const tabs: { value: NotesTab; label: string }[] = [
  { value: "notes", label: "Notes" },
  { value: "files", label: "Files" },
];

type NotesDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  propertySummary?: {
    name: string;
    addressLines: string[];
    unitCount: number | null;
  };
  maintenanceSummary?: {
    propertyName: string;
    status: string;
    units: string;
  };
  tenantSummary?: {
    email: string;
    name: string;
    phone: string | null;
  };
  unitSummary?: {
    addressLines: string[];
    name: string;
    propertyName: string;
  };
  subject: NoteSubject;
  subjectLabel: string;
};

type NoteEditFormProps = {
  note: { id: number; body: string };
  isPending: boolean;
  onCancel: () => void;
  onSubmit: (values: { id: number; body: string }) => void;
  serverError: string | null;
  onClearServerError: () => void;
};

function NoteEditForm({
  note,
  isPending,
  onCancel,
  onSubmit,
  serverError,
  onClearServerError,
}: NoteEditFormProps) {
  const editForm = useParcelisForm<{ body: string }, typeof updateNoteInputSchema, "edit", null>({
    schema: updateNoteInputSchema,
    defaultValues: { body: note.body },
    action: "edit",
    context: null,
    metadata: noteEditMetadata,
    adaptValues: (values) => ({ id: note.id, body: values.body }),
    fieldOrder: ["body"],
  });

  const bodyRegistration = editForm.register("body", {
    onChange: () => {
      if (serverError) {
        onClearServerError();
      }
    },
  });
  const bodyError = editForm.getFieldError("body");

  return (
    <form
      noValidate
      onSubmit={editForm.createSubmitHandler(
        (data) => {
          onSubmit(data);
        },
        { isPending },
      )}
    >
      <FormField error={bodyError} required>
        <FormControl>
          <Textarea
            aria-label="Edit note"
            disabled={isPending}
            {...bodyRegistration}
            ref={(element) => {
              bodyRegistration.ref(element);
              editForm.registerFocusTarget("body")(element);
            }}
          />
        </FormControl>
        <FormError />
      </FormField>
      {serverError ? <FormAlert className="mt-2" message={serverError} ref={editForm.formAlertRef} /> : null}
      <div className="mt-3 flex justify-end gap-2">
        <Button
          disabled={isPending}
          onClick={onCancel}
          size="sm"
          type="button"
          variant="secondary"
        >
          Cancel
        </Button>
        <Button disabled={isPending} size="sm" type="submit">
          Save
        </Button>
      </div>
    </form>
  );
}

export function NotesDrawer({
  onOpenChange,
  open,
  maintenanceSummary,
  propertySummary,
  subject,
  subjectLabel,
  tenantSummary,
  unitSummary,
}: NotesDrawerProps) {
  const [activeTab, setActiveTab] = React.useState<NotesTab>("notes");
  const [editingNoteId, setEditingNoteId] = React.useState<number | null>(null);
  const [notePendingDeletion, setNotePendingDeletion] = React.useState<number | null>(null);
  const tabRefs = React.useRef<Record<NotesTab, HTMLButtonElement | null>>({ notes: null, files: null });
  const drawerSession = React.useRef(0);
  const wasOpen = React.useRef(open);
  const needsReset = React.useRef(false);
  const composerFormId = React.useId();
  const queryClient = useQueryClient();
  const pathname = usePathname();
  const composerForm = useParcelisForm<{ body: string }, typeof noteComposerSchema, "create", null>({
    schema: noteComposerSchema,
    defaultValues: { body: "" },
    action: "create",
    context: null,
    metadata: noteComposerMetadata,
    fieldOrder: ["body"],
  });
  const organizationQuery = useQuery({
    queryKey: [...queryKeys.organizations.active, pathname],
    queryFn: () => apiClient.organizations.active.query(),
    enabled: open,
  });
  const currentUserQuery = useQuery({
    queryKey: queryKeys.auth.me,
    queryFn: () => apiClient.auth.me.query(),
  });
  const notePermissionResource =
    "propertyId" in subject
      ? "property_notes"
      : "unitId" in subject
        ? "unit_notes"
        : "tenantId" in subject
          ? "tenant_notes"
          : "applicationId" in subject
            ? "application_notes"
            : "leaseId" in subject
              ? "lease_notes"
              : "invoiceId" in subject
                ? "invoice_notes"
                : "maintenance_notes";
  const parentPermissionResource =
    "propertyId" in subject
      ? "properties"
      : "unitId" in subject
        ? "units"
        : "tenantId" in subject
          ? "tenants"
          : "applicationId" in subject
            ? "applications"
            : "leaseId" in subject
              ? "leases"
              : "invoiceId" in subject
                ? "invoices"
                : "maintenance";
  const canViewParent = hasPermission(currentUserQuery.data?.permissions, parentPermissionResource, "view");
  const canViewNotes =
    canViewParent && hasPermission(currentUserQuery.data?.permissions, notePermissionResource, "view");
  const canCreateNotes =
    canViewParent && hasPermission(currentUserQuery.data?.permissions, notePermissionResource, "create");
  const canEditNotes =
    canViewParent && hasPermission(currentUserQuery.data?.permissions, notePermissionResource, "edit");
  const canDeleteNotes =
    canViewParent && hasPermission(currentUserQuery.data?.permissions, notePermissionResource, "delete");
  const notesQueryKey = queryKeys.notes.list(subject);
  const notesQuery = useQuery({
    queryKey: notesQueryKey,
    queryFn: () => apiClient.notes.list.query(subject),
    enabled: open && canViewNotes,
  });

  React.useEffect(() => {
    if (!canViewNotes) {
      queryClient.removeQueries({ queryKey: notesQueryKey, exact: true });
    }
  }, [canViewNotes, notesQueryKey, queryClient]);

  const createNote = useMutation({
    mutationFn: ({ payload }: { payload: ReturnType<typeof createNoteInputSchema.parse>; rawBody: string; session: number }) =>
      apiClient.notes.create.mutate(payload),
    onSuccess: async (_note, variables) => {
      if (!isStaleRequest(variables.session, drawerSession.current)) {
        if (composerForm.getValues("body") === variables.rawBody) {
          composerForm.resetForm({ body: "" });
        } else {
          composerForm.setFormError(null);
        }
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.notes.list(subject) }),
        ...("maintenanceTicketId" in subject || "propertyId" in subject || "invoiceId" in subject
          ? [queryClient.invalidateQueries({ queryKey: ["activityEvents", "list"] })]
          : []),
      ]);
    },
    onError: (error, variables) => {
      if (!isStaleRequest(variables.session, drawerSession.current)) {
        composerForm.setFormError(mapServerError(error).formError ?? null);
      }
    },
  });
  const updateNote = useMutation({
    mutationFn: ({ id, body }: { id: number; body: string; session: number }) =>
      apiClient.notes.update.mutate({ id, body }),
    onSuccess: async (_note, variables) => {
      if (!isStaleRequest(variables.session, drawerSession.current)) {
        setEditingNoteId((currentNoteId) => (currentNoteId === variables.id ? null : currentNoteId));
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.notes.list(subject) }),
        ...("maintenanceTicketId" in subject || "propertyId" in subject || "invoiceId" in subject
          ? [queryClient.invalidateQueries({ queryKey: ["activityEvents", "list"] })]
          : []),
      ]);
    },
  });
  const deleteNote = useMutation({
    mutationFn: ({ id }: { id: number; session: number }) => apiClient.notes.delete.mutate({ id }),
    onSuccess: async (_note, variables) => {
      if (!isStaleRequest(variables.session, drawerSession.current)) {
        setNotePendingDeletion((currentNoteId) => (currentNoteId === variables.id ? null : currentNoteId));
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.notes.list(subject) }),
        ...("maintenanceTicketId" in subject || "propertyId" in subject || "invoiceId" in subject
          ? [queryClient.invalidateQueries({ queryKey: ["activityEvents", "list"] })]
          : []),
      ]);
    },
  });
  const { reset: resetCreateNote } = createNote;
  const { reset: resetUpdateNote } = updateNote;
  const { reset: resetDeleteNote } = deleteNote;
  const { resetForm: resetComposerForm } = composerForm;
  const isMutationPending = createNote.isPending || updateNote.isPending || deleteNote.isPending;

  const resetTransientState = React.useCallback(() => {
    setActiveTab("notes");
    resetComposerForm({ body: "" });
    setEditingNoteId(null);
    setNotePendingDeletion(null);
    resetCreateNote();
    resetUpdateNote();
    resetDeleteNote();
  }, [resetComposerForm, resetCreateNote, resetDeleteNote, resetUpdateNote]);

  React.useEffect(() => {
    if (!open && wasOpen.current) {
      drawerSession.current += 1;
      needsReset.current = true;
    }
    if (needsReset.current && !isMutationPending) {
      resetTransientState();
      needsReset.current = false;
    }
    wasOpen.current = open;
  }, [isMutationPending, open, resetTransientState]);

  const subjectKey = JSON.stringify(subject);
  const previousSubjectKey = React.useRef(subjectKey);
  React.useEffect(() => {
    if (previousSubjectKey.current !== subjectKey) {
      previousSubjectKey.current = subjectKey;
      drawerSession.current += 1;
      resetTransientState();
    }
  }, [resetTransientState, subjectKey]);

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        if (isMutationPending) {
          return;
        }
        if (notePendingDeletion !== null) {
          setNotePendingDeletion(null);
          return;
        }
      }
      onOpenChange(nextOpen);
    },
    [isMutationPending, notePendingDeletion, onOpenChange],
  );

  function selectTab(tab: NotesTab) {
    setActiveTab(tab);
    tabRefs.current[tab]?.focus();
  }

  function startEdit(note: { id: number; body: string }) {
    updateNote.reset();
    setEditingNoteId(note.id);
  }

  function cancelEdit() {
    updateNote.reset();
    setEditingNoteId(null);
  }

  const composerBodyRegistration = composerForm.register("body", {
    onChange: () => {
      if (composerForm.formError) {
        composerForm.setFormError(null);
      }
    },
  });
  const composerBodyError = composerForm.getFieldError("body");
  const handleComposerSubmit = composerForm.createSubmitHandler(
    (data, rawValues) => {
      const payload = createNoteInputSchema.parse({ ...subject, body: data.body });
      createNote.mutate({ payload, rawBody: rawValues.body, session: drawerSession.current });
    },
    { isPending: isMutationPending },
  );

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    const currentIndex = tabs.findIndex((tab) => tab.value === activeTab);
    let nextIndex: number | null = null;

    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const nextTab = tabs[nextIndex];
      if (nextTab) {
        selectTab(nextTab.value);
      }
    }
  }

  return (
    <Drawer onOpenChange={handleOpenChange} open={open}>
      <DrawerContent size="lg">
        <AlertDialog
          onOpenChange={(nextOpen) => !nextOpen && !deleteNote.isPending && setNotePendingDeletion(null)}
          open={notePendingDeletion !== null}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete note?</AlertDialogTitle>
              <AlertDialogDescription>This action cannot be undone.</AlertDialogDescription>
            </AlertDialogHeader>
            {deleteNote.error ? (
              <p className="mt-3 text-sm text-red-700" role="alert">
                {deleteNote.error.message}
              </p>
            ) : null}
            <AlertDialogFooter>
              <Button
                disabled={deleteNote.isPending}
                onClick={() => setNotePendingDeletion(null)}
                type="button"
                variant="secondary"
              >
                Cancel
              </Button>
              <Button
                disabled={isMutationPending}
                onClick={() =>
                  notePendingDeletion !== null &&
                  deleteNote.mutate({ id: notePendingDeletion, session: drawerSession.current })
                }
                type="button"
                className="bg-red-700 text-white hover:bg-red-800 focus-visible:outline-red-700"
              >
                {deleteNote.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                Delete
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <DrawerHeader className="flex items-center gap-3">
          <DrawerClose disabled={isMutationPending} />
          <DrawerTitle>Notes</DrawerTitle>
        </DrawerHeader>
        <div className="px-4 py-5 md:px-6">
          {maintenanceSummary ? (
            <div className="grid gap-4 rounded-lg border border-parcelis-border bg-parcelis-charcoal p-4 text-white md:grid-cols-[3rem_minmax(0,1fr)_8rem] md:items-center dark:bg-parcelis-slate">
              <div className="grid h-12 w-12 place-items-center rounded-md bg-white/10 text-parcelis-green">
                <Wrench className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-base font-bold text-white">{subjectLabel}</p>
                <p className="mt-1 truncate text-sm font-semibold text-white/80">{maintenanceSummary.propertyName}</p>
                <p className="mt-1 truncate text-sm font-medium text-white/70">{maintenanceSummary.units}</p>
              </div>
              <div className="border-white/15 md:border-l md:pl-8">
                <p className="text-xs font-semibold uppercase text-white/55">Status</p>
                <p className="mt-1 text-base font-semibold text-white">{maintenanceSummary.status}</p>
              </div>
            </div>
          ) : propertySummary ? (
            <div className="grid gap-4 rounded-lg border border-parcelis-border bg-parcelis-charcoal p-4 text-white md:grid-cols-[3rem_minmax(0,1fr)_8rem] md:items-center dark:bg-parcelis-slate">
              <div className="grid h-12 w-12 place-items-center rounded-md bg-white/10 text-parcelis-green">
                <Building2 className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-base font-bold text-white">{propertySummary.name}</p>
                <div className="mt-1 space-y-0.5 text-sm font-medium text-white/70">
                  {propertySummary.addressLines.map((line, index) => (
                    <p className="truncate" key={`${line}-${index}`}>
                      {line}
                    </p>
                  ))}
                </div>
              </div>
              <div className="border-white/15 md:border-l md:pl-8">
                <p className="text-xs font-semibold uppercase text-white/55">Units</p>
                <p className="mt-1 text-base font-semibold text-white">{propertySummary.unitCount ?? "Unavailable"}</p>
              </div>
            </div>
          ) : unitSummary ? (
            <div className="grid gap-4 rounded-lg border border-parcelis-border bg-parcelis-charcoal p-4 text-white md:grid-cols-[3rem_minmax(0,1fr)] md:items-center dark:bg-parcelis-slate">
              <div className="grid h-12 w-12 place-items-center rounded-md bg-white/10 text-parcelis-green">
                <DoorOpen className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-base font-bold text-white">{unitSummary.name}</p>
                <p className="mt-1 truncate text-sm font-semibold text-white/80">{unitSummary.propertyName}</p>
                <div className="mt-1 space-y-0.5 text-sm font-medium text-white/70">
                  {unitSummary.addressLines.map((line, index) => (
                    <p className="truncate" key={`${line}-${index}`}>
                      {line}
                    </p>
                  ))}
                </div>
              </div>
            </div>
          ) : tenantSummary ? (
            <div className="grid gap-4 rounded-lg border border-parcelis-border bg-parcelis-charcoal p-4 text-white md:grid-cols-[3rem_minmax(0,1fr)] md:items-center dark:bg-parcelis-slate">
              <div className="grid h-12 w-12 place-items-center rounded-md bg-white/10 text-parcelis-green">
                <UserRound className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="truncate text-base font-bold text-white">{tenantSummary.name}</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <a
                    className="inline-flex items-center gap-2 rounded-md bg-white/10 px-2.5 py-2 text-sm font-semibold hover:bg-white/15"
                    href={`mailto:${tenantSummary.email}`}
                  >
                    <Mail className="h-4 w-4 text-parcelis-green" />
                    {tenantSummary.email}
                  </a>
                  {tenantSummary.phone ? (
                    <a
                      className="inline-flex items-center gap-2 rounded-md bg-white/10 px-2.5 py-2 text-sm font-semibold hover:bg-white/15"
                      href={`tel:${tenantSummary.phone}`}
                    >
                      <Phone className="h-4 w-4 text-parcelis-green" />
                      {tenantSummary.phone}
                    </a>
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <p className="text-sm text-parcelis-gray">{subjectLabel}</p>
          )}
        </div>
        <div className="border-b border-parcelis-border px-4 md:px-6">
          <div aria-label="Notes drawer sections" className="flex gap-5" role="tablist">
            {tabs.map(({ label, value }) => (
              <button
                aria-controls={`${value}-panel`}
                aria-selected={activeTab === value}
                className={`border-b-2 px-1 py-3 text-sm font-semibold transition ${
                  activeTab === value
                    ? "border-parcelis-green text-parcelis-charcoal"
                    : "border-transparent text-parcelis-gray hover:text-parcelis-charcoal"
                }`}
                key={value}
                id={`${value}-tab`}
                onClick={() => selectTab(value)}
                onKeyDown={handleTabKeyDown}
                ref={(element) => {
                  tabRefs.current[value] = element;
                }}
                role="tab"
                tabIndex={activeTab === value ? 0 : -1}
                type="button"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-5 md:px-6">
          <div aria-labelledby="notes-tab" hidden={activeTab !== "notes"} id="notes-panel" role="tabpanel" tabIndex={0}>
            <div className="space-y-5">
              {canCreateNotes ? (
                <form id={composerFormId} noValidate onSubmit={handleComposerSubmit}>
                  <FormField error={composerBodyError} required>
                    <FormLabel>New note</FormLabel>
                    <div className="relative">
                      <FormControl>
                        <Textarea
                          className="pr-12"
                          disabled={isMutationPending}
                          placeholder="Add internal context, reminders, or instructions..."
                          {...composerBodyRegistration}
                          ref={(element) => {
                            composerBodyRegistration.ref(element);
                            composerForm.registerFocusTarget("body")(element);
                          }}
                        />
                      </FormControl>
                      <button
                        aria-label="Add note"
                        className="absolute bottom-2 right-2 inline-grid h-8 w-8 place-items-center rounded-full text-parcelis-green transition hover:bg-parcelis-green/10 disabled:cursor-not-allowed disabled:text-parcelis-gray disabled:hover:bg-transparent"
                        disabled={isMutationPending}
                        type="submit"
                      >
                        {createNote.isPending ? (
                          <Loader2 className="h-5 w-5 animate-spin" />
                        ) : (
                          <CircleArrowUp className="h-5 w-5" />
                        )}
                      </button>
                    </div>
                    <FormError />
                  </FormField>
                  {composerForm.formError ? (
                    <FormAlert className="mt-3" message={composerForm.formError} ref={composerForm.formAlertRef} />
                  ) : null}
                </form>
              ) : null}
              {canViewNotes ? (
                notesQuery.isLoading ? (
                  <LoadingState className="min-h-0 py-8" label="Loading notes" />
                ) : notesQuery.error ? (
                  <p className="text-sm text-red-700">{notesQuery.error.message}</p>
                ) : notesQuery.data?.length ? (
                  <div className="space-y-3">
                    <NoteTimeZoneStatus
                      timeZone={organizationQuery.data?.timeZone}
                      isError={organizationQuery.isError}
                      isFetching={organizationQuery.isFetching}
                      onRetry={() => void organizationQuery.refetch()}
                    />
                    {notesQuery.data.map((note) => (
                      <article
                        className="border-l-4 border-parcelis-green bg-parcelis-green/5 py-3 pl-4 pr-3"
                        key={note.id}
                      >
                        {editingNoteId === note.id ? (
                          <NoteEditForm
                            isPending={isMutationPending}
                            note={note}
                            onCancel={cancelEdit}
                            onClearServerError={() => updateNote.reset()}
                            onSubmit={(values) =>
                              updateNote.mutate({ ...values, session: drawerSession.current })
                            }
                            serverError={updateNote.error ? mapServerError(updateNote.error).formError ?? null : null}
                          />
                        ) : (
                          <>
                            <div className="flex items-start justify-between gap-3">
                              <p className="whitespace-pre-wrap text-sm leading-6 text-parcelis-charcoal">
                                {note.body}
                              </p>
                              {canEditNotes || canDeleteNotes ? (
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      aria-label="Note actions"
                                      disabled={isMutationPending}
                                      size="sm"
                                      type="button"
                                      variant="ghost"
                                    >
                                      <MoreVertical className="h-4 w-4" />
                                    </Button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    {canEditNotes ? (
                                      <DropdownMenuItem onSelect={() => startEdit(note)}>
                                        <Pencil className="h-4 w-4 text-parcelis-green" />
                                        Edit
                                      </DropdownMenuItem>
                                    ) : null}
                                    {canDeleteNotes ? (
                                      <DropdownMenuItem
                                        className="text-red-700 focus:bg-red-50 focus:text-red-700"
                                        onSelect={() => setNotePendingDeletion(note.id)}
                                      >
                                        <Trash2 className="h-4 w-4" />
                                        Delete
                                      </DropdownMenuItem>
                                    ) : null}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              ) : null}
                            </div>
                            {organizationQuery.data?.timeZone ? (
                              <p className="mt-3 text-xs text-parcelis-gray">
                                {formatDateTimeInTimeZone(note.createdAt, organizationQuery.data.timeZone)}
                              </p>
                            ) : null}
                          </>
                        )}
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-col items-center rounded-md border border-dashed border-parcelis-border px-4 py-8 text-center">
                    <StickyNotes className="h-10 w-10 text-parcelis-green" />
                    <p className="mt-3 text-sm font-semibold text-parcelis-charcoal">No notes yet.</p>
                    <p className="mt-1 text-sm text-parcelis-gray">Add private notes that tenants cannot see.</p>
                  </div>
                )
              ) : (
                <p className="text-sm text-parcelis-gray">You do not have permission to view notes.</p>
              )}
            </div>
          </div>
          <div aria-labelledby="files-tab" hidden={activeTab !== "files"} id="files-panel" role="tabpanel" tabIndex={0}>
            <div className="grid min-h-56 place-items-center rounded-md border border-dashed border-parcelis-border p-6 text-center">
              <div>
                <FileText className="mx-auto h-7 w-7 text-parcelis-gray" />
                <h3 className="mt-3 font-semibold text-parcelis-charcoal">Files are coming soon</h3>
                <p className="mt-1 text-sm text-parcelis-gray">Attachments will be managed here.</p>
              </div>
            </div>
          </div>
        </div>
        {activeTab === "notes" && canCreateNotes ? (
          <DrawerFooter className="flex items-center justify-between gap-3">
            <Button
              className="min-w-40"
              disabled={isMutationPending}
              onClick={() => handleOpenChange(false)}
              type="button"
              variant="secondary"
            >
              Cancel
            </Button>
            <Button
              className="min-w-40"
              disabled={isMutationPending}
              form={composerFormId}
              type="submit"
            >
              Add note
            </Button>
          </DrawerFooter>
        ) : null}
      </DrawerContent>
    </Drawer>
  );
}
