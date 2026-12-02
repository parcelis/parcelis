"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Building2,
  CalendarClock,
  ChevronRight,
  CircleDollarSign,
  DoorOpen,
  EllipsisVertical,
  Eye,
  Filter,
  Loader2,
  Pencil,
  Plus,
  Search,
  StickyNote,
  Trash2,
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
  Card,
  CardContent,
  CardHeader,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Label,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@parcelis/ui";
import { isActiveMaintenanceTicketStatus, type CreatePropertyInput, type UpdatePropertyInput } from "@parcelis/schemas";
import {
  PropertyDrawer,
  initialPropertyFormState,
  type PropertyFormState,
  type UnitDetailsFormState,
} from "../../../components/property-drawer";
import {
  getPropertyFormState,
  getPropertyType,
  getUnitType,
  getUnitFormStates,
} from "../../../components/property-drawer-state";
import { apiClient, queryKeys } from "../../../components/api-client";
import { hasPermission } from "../../../components/property-access";
import { LoadingState } from "../../../components/loading-state";
import { NotesDrawer } from "../../../components/notes-drawer";
import { deletePropertyImage, uploadPropertyImage } from "../../../components/property-image-upload";
import { useShortcut } from "../../../components/shortcut-provider";
import { shortcuts } from "../../../components/shortcuts";
import {
  entityArchivedMessage,
  entityCreatedMessage,
  entityDeletedMessage,
  entityUpdatedMessage,
} from "../../../components/toast-messages";
import { getMaintenanceListLink, getPropertyLink, getUnitLink } from "../../../lib/entity-links";

type PropertyFilters = {
  propertyId: string;
  city: string;
  region: string;
  postalCode: string;
  status: string;
  minimumUnits: string;
  hasOpenMaintenance: boolean;
  archivedOnly: boolean;
};

type PropertyListItem = Awaited<ReturnType<typeof apiClient.properties.list.query>>[number];

const initialFilters: PropertyFilters = {
  propertyId: "",
  city: "",
  region: "",
  postalCode: "",
  status: "all",
  minimumUnits: "",
  hasOpenMaintenance: false,
  archivedOnly: false,
};

function formatStatus(status: string) {
  return status
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatCurrency(cents: number | null) {
  if (cents === null) return "Unavailable";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

function getUnitRows(property: PropertyListItem) {
  if (property.units.length === 0) return [];
  const activeOrNoticeLeaseByUnit = new Map(
    property.leases
      .filter((lease) => lease.status === "active" || lease.status === "notice")
      .map((lease) => [lease.unitLabel, lease]),
  );
  const leaseByUnit = new Map(property.leases.map((lease) => [lease.unitLabel, lease]));
  const ticketCountsByUnit = new Map<number, number>();
  const legacyTicketCountsByLabel = new Map<string, number>();
  const overdueCentsByUnit = new Map<number, number>();
  const overdueCentsByLabel = new Map<string, number>();
  const now = new Date();
  const expiresBefore = new Date(now);
  expiresBefore.setDate(expiresBefore.getDate() + 90);

  for (const lease of property.leaseHistory) {
    const overdueCents = lease.amountOverdueCents ?? 0;
    if (lease.unitId !== null) {
      overdueCentsByUnit.set(lease.unitId, (overdueCentsByUnit.get(lease.unitId) ?? 0) + overdueCents);
    }
    overdueCentsByLabel.set(lease.unitLabel, (overdueCentsByLabel.get(lease.unitLabel) ?? 0) + overdueCents);
  }

  for (const ticket of property.maintenanceTickets) {
    if (!isActiveMaintenanceTicketStatus(ticket.status)) continue;
    if (ticket.units.length > 0) {
      for (const { unitId } of ticket.units) {
        ticketCountsByUnit.set(unitId, (ticketCountsByUnit.get(unitId) ?? 0) + 1);
      }
    } else if (ticket.unitLabel) {
      legacyTicketCountsByLabel.set(ticket.unitLabel, (legacyTicketCountsByLabel.get(ticket.unitLabel) ?? 0) + 1);
    }
  }

  const unitLabels = new Set([
    ...property.units.map((unit) => unit.name),
    ...property.leases.map((lease) => lease.unitLabel),
    ...property.maintenanceTickets.flatMap((ticket) =>
      ticket.units.length === 0 && ticket.unitLabel ? [ticket.unitLabel] : [],
    ),
  ]);
  for (let index = 1; unitLabels.size < property.unitCount; index += 1) {
    unitLabels.add(String(index));
  }

  return Array.from(unitLabels, (unitLabel) => {
    const unit = property.units.find((item) => item.name === unitLabel);
    const unitLink = unit ? getUnitLink(property.id, unit.id) : null;
    const activeLease = activeOrNoticeLeaseByUnit.get(unitLabel);
    const statusLease = leaseByUnit.get(unitLabel);
    const preferredStatusLease = activeLease ?? statusLease;
    const endsOn =
      activeLease?.endsOn !== null && activeLease?.endsOn !== undefined ? new Date(activeLease.endsOn) : null;
    const isExpiring = Boolean(endsOn && endsOn >= now && endsOn <= expiresBefore);

    return {
      id: unit?.id,
      link: unitLink,
      unitLabel,
      isOccupied: property.occupiedUnits === null ? null : Boolean(activeLease),
      monthlyRentCents: property.monthlyRentCents === null ? null : (activeLease?.monthlyRentCents ?? 0),
      amountOverdueCents:
        property.amountOverdueCents === null
          ? null
          : ((unit ? overdueCentsByUnit.get(unit.id) : overdueCentsByLabel.get(unitLabel)) ?? 0),
      expiringLeases90Days: property.expiringLeases90Days === null ? null : isExpiring ? 1 : 0,
      openMaintenanceTickets:
        property.openMaintenanceTickets === null
          ? null
          : (unit ? (ticketCountsByUnit.get(unit.id) ?? 0) : 0) + (legacyTicketCountsByLabel.get(unitLabel) ?? 0),
      status: property.occupiedUnits === null ? "unavailable" : (preferredStatusLease?.status ?? "vacant"),
    };
  });
}

type UnitRow = ReturnType<typeof getUnitRows>[number];

function PropertyActionsMenu({
  canArchive,
  canDelete,
  canEdit,
  onArchive,
  onDelete,
  onEdit,
  onNotes,
  onReactivate,
  property,
}: {
  canArchive: boolean;
  canDelete: boolean;
  canEdit: boolean;
  onArchive: () => void;
  onDelete: () => void;
  onEdit: () => void;
  onNotes: () => void;
  onReactivate: () => void;
  property: PropertyListItem;
}) {
  const isArchived = property.status === "archived";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={`Open actions for ${property.name}`}
          className="inline-grid h-8 w-8 place-items-center rounded-md border border-parcelis-border text-parcelis-gray transition hover:bg-parcelis-porcelain hover:text-parcelis-charcoal"
          type="button"
        >
          <EllipsisVertical className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuItem asChild>
          <Link href={getPropertyLink(property.id)}>
            <Eye className="h-4 w-4 text-parcelis-green" />
            View
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canEdit} onSelect={onEdit}>
          <Pencil className="h-4 w-4 text-parcelis-green" />
          Edit
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onNotes}>
          <StickyNote className="h-4 w-4 text-parcelis-green" />
          Add Notes
        </DropdownMenuItem>
        {isArchived ? (
          <DropdownMenuItem disabled={!canArchive} onSelect={onReactivate}>
            <ArchiveRestore className="h-4 w-4 text-parcelis-green" />
            Unarchive
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled={!canArchive} onSelect={onArchive}>
            <Archive className="h-4 w-4 text-parcelis-green" />
            Archive
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          className="font-semibold text-red-700 hover:bg-red-50 focus:bg-red-50"
          disabled={!canDelete}
          onSelect={onDelete}
        >
          <Trash2 className="h-4 w-4" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UnitActionsMenu({
  canEdit,
  onDelete,
  onEdit,
  onNotes,
  unit,
}: {
  canEdit: boolean;
  onDelete: () => void;
  onEdit: () => void;
  onNotes: () => void;
  unit: UnitRow;
}) {
  const unitHref = unit.link;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={`Open actions for unit ${unit.unitLabel}`}
          className="inline-grid h-8 w-8 place-items-center rounded-md border border-parcelis-border text-parcelis-gray transition hover:bg-white hover:text-parcelis-charcoal"
          type="button"
        >
          <EllipsisVertical className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {unitHref ? (
          <DropdownMenuItem asChild>
            <Link href={unitHref}>
              <Eye className="h-4 w-4 text-parcelis-green" />
              View
            </Link>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem disabled>
            <Eye className="h-4 w-4 text-parcelis-green" />
            View
          </DropdownMenuItem>
        )}
        <DropdownMenuItem disabled={!unit.id || !canEdit} onSelect={onEdit}>
          <Pencil className="h-4 w-4 text-parcelis-green" />
          Edit
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onNotes}>
          <StickyNote className="h-4 w-4 text-parcelis-green" />
          Add Notes
        </DropdownMenuItem>
        <DropdownMenuItem>
          <Archive className="h-4 w-4 text-parcelis-green" />
          Archive
        </DropdownMenuItem>
        <DropdownMenuItem
          className="font-semibold text-red-700 hover:bg-red-50 focus:bg-red-50"
          disabled={!unit.id}
          onSelect={onDelete}
        >
          <Trash2 className="h-4 w-4" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default function PropertiesPage() {
  const queryClient = useQueryClient();
  const currentUserQuery = useQuery({
    queryKey: queryKeys.auth.me,
    queryFn: () => apiClient.auth.me.query(),
  });
  const canEditProperty =
    hasPermission(currentUserQuery.data?.permissions, "properties", "edit") &&
    hasPermission(currentUserQuery.data?.permissions, "units", "view") &&
    hasPermission(currentUserQuery.data?.permissions, "units", "edit");
  const canArchiveProperty = hasPermission(currentUserQuery.data?.permissions, "properties", "archive");
  const canDeleteProperty =
    hasPermission(currentUserQuery.data?.permissions, "properties", "delete") &&
    hasPermission(currentUserQuery.data?.permissions, "units", "delete");
  const propertiesQuery = useQuery({
    queryKey: queryKeys.properties.list,
    queryFn: () => apiClient.properties.list.query(),
  });
  const createProperty = useMutation({
    mutationFn: async ({ imageFile, input }: { imageFile: File | null; input: CreatePropertyInput }) => {
      const property = await apiClient.properties.create.mutate(input);
      if (imageFile) await uploadPropertyImage(property.id, imageFile);
      return property;
    },
    onSuccess: async (property) => {
      setForm(initialPropertyFormState);
      setPropertyImageFile(null);
      setIsFormOpen(false);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.properties.list,
      });
      toast.success(entityCreatedMessage("Property", property.name));
    },
  });
  const updateProperty = useMutation({
    mutationFn: async ({ imageFile, input }: { imageFile: File | null; input: UpdatePropertyInput }) => {
      const property = await apiClient.properties.update.mutate(input);
      if (imageFile) await uploadPropertyImage(property.id, imageFile);
      return property;
    },
    onSuccess: async (property, { input }) => {
      setIsFormOpen(false);
      setEditingPropertyId(null);
      setEditInitialForm(initialPropertyFormState);
      setEditInitialUnits([]);
      setForm(initialPropertyFormState);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.properties.list }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.properties.byId(input.id),
        }),
      ]);
      toast.success(entityUpdatedMessage("Property", property.name));
    },
  });
  const deletePropertyImageMutation = useMutation({
    mutationFn: deletePropertyImage,
    onSuccess: async (_property, id) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.properties.list }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.properties.byId(id),
        }),
      ]);
    },
  });
  const archiveProperty = useMutation({
    mutationFn: (input: { id: number }) => apiClient.properties.archive.mutate(input),
    onSuccess: async (property, input) => {
      setArchivePropertyId(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.properties.list }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.properties.byId(input.id),
        }),
      ]);
      toast.success(entityArchivedMessage("Property", property.name));
    },
  });
  const reactivateProperty = useMutation({
    mutationFn: (input: { id: number }) => apiClient.properties.reactivate.mutate(input),
    onSuccess: async (_property, input) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.properties.list }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.properties.byId(input.id),
        }),
      ]);
    },
  });
  const deleteProperty = useMutation({
    mutationFn: (input: { id: number }) => apiClient.properties.delete.mutate(input),
    onSuccess: async (property, input) => {
      setDeletePropertyId(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.properties.list }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.properties.byId(input.id),
        }),
      ]);
      toast.success(entityDeletedMessage("Property", property.name));
    },
  });
  const deleteUnit = useMutation({
    mutationFn: (input: UpdatePropertyInput) => apiClient.properties.update.mutate(input),
    onSuccess: async (_property, input) => {
      setDeleteUnitTarget(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.properties.list }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.properties.byId(input.id),
        }),
      ]);
    },
  });
  const [isFormOpen, setIsFormOpen] = React.useState(false);
  const [isFilterOpen, setIsFilterOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [draftFilters, setDraftFilters] = React.useState<PropertyFilters>(initialFilters);
  const [appliedFilters, setAppliedFilters] = React.useState<PropertyFilters>(initialFilters);
  const [expandedPropertyIds, setExpandedPropertyIds] = React.useState<Set<number>>(() => new Set());
  const [editingPropertyId, setEditingPropertyId] = React.useState<number | null>(null);
  const [editingUnitId, setEditingUnitId] = React.useState<number | undefined>();
  const [propertyImageFile, setPropertyImageFile] = React.useState<File | null>(null);
  const [editInitialForm, setEditInitialForm] = React.useState<PropertyFormState>(initialPropertyFormState);
  const [editInitialUnits, setEditInitialUnits] = React.useState<UnitDetailsFormState[]>([]);
  const [archivePropertyId, setArchivePropertyId] = React.useState<number | null>(null);
  const [deletePropertyId, setDeletePropertyId] = React.useState<number | null>(null);
  const [deleteUnitTarget, setDeleteUnitTarget] = React.useState<{
    propertyId: number;
    unitId: number;
    unitLabel: string;
  } | null>(null);
  const [notesPropertyId, setNotesPropertyId] = React.useState<number | null>(null);
  const [form, setForm] = React.useState<PropertyFormState>(initialPropertyFormState);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  useShortcut(shortcuts.focusSearch.keys, () => searchInputRef.current?.focus(), {
    enabled: !isFormOpen,
  });

  const properties = propertiesQuery.data ?? [];
  const editingProperty = properties.find((property) => property.id === editingPropertyId) ?? null;
  const archivePropertyTarget = properties.find((property) => property.id === archivePropertyId) ?? null;
  const deletePropertyTarget = properties.find((property) => property.id === deletePropertyId) ?? null;
  const notesPropertyTarget = properties.find((property) => property.id === notesPropertyId) ?? null;
  const deleteUnitProperty = properties.find((property) => property.id === deleteUnitTarget?.propertyId) ?? null;
  const filteredProperties = properties.filter((property) => {
    const query = search.toLowerCase();
    const matchesSearch = [property.name, property.city, property.region, property.propertyType, property.status].some(
      (value) => value.toLowerCase().includes(query),
    );
    const matchesProperty = !appliedFilters.propertyId || property.id === Number(appliedFilters.propertyId);
    const matchesCity = !appliedFilters.city || property.city === appliedFilters.city;
    const matchesRegion = !appliedFilters.region || property.region === appliedFilters.region;
    const matchesPostalCode = !appliedFilters.postalCode || property.postalCode.includes(appliedFilters.postalCode);
    const matchesStatus = appliedFilters.status === "all" || property.status === appliedFilters.status;
    const matchesUnits = !appliedFilters.minimumUnits || property.unitCount >= Number(appliedFilters.minimumUnits);
    const matchesMaintenance =
      !appliedFilters.hasOpenMaintenance ||
      property.openMaintenanceTickets === null ||
      property.openMaintenanceTickets > 0;
    const matchesArchived = appliedFilters.archivedOnly
      ? property.status === "archived"
      : appliedFilters.status === "archived" || property.status !== "archived";

    return (
      matchesSearch &&
      matchesProperty &&
      matchesCity &&
      matchesRegion &&
      matchesPostalCode &&
      matchesStatus &&
      matchesUnits &&
      matchesMaintenance &&
      matchesArchived
    );
  });
  const uniqueCities = Array.from(new Set(properties.map((property) => property.city))).sort();
  const uniqueRegions = Array.from(new Set(properties.map((property) => property.region))).sort();
  const activeFilterCount = Object.entries(appliedFilters).filter(([key, value]) => {
    if (key === "status") {
      return value !== "all";
    }
    return Boolean(value);
  }).length;
  const totalUnits = properties.reduce((sum, property) => sum + property.unitCount, 0);
  const occupiedUnits = properties.some((property) => property.occupiedUnits === null)
    ? null
    : properties.reduce((sum, property) => sum + (property.occupiedUnits ?? 0), 0);
  const occupancyRate =
    occupiedUnits === null ? null : totalUnits > 0 ? Math.round((occupiedUnits / totalUnits) * 1000) / 10 : 0;
  const monthlyRentCents = properties.some((property) => property.monthlyRentCents === null)
    ? null
    : properties.reduce((sum, property) => sum + (property.monthlyRentCents ?? 0), 0);
  const overdueCents = properties.some((property) => property.amountOverdueCents === null)
    ? null
    : properties.reduce((sum, property) => sum + (property.amountOverdueCents ?? 0), 0);

  function updateFilter<Key extends keyof PropertyFilters>(field: Key, value: PropertyFilters[Key]) {
    setDraftFilters((current) => ({ ...current, [field]: value }));
  }

  function clearFilters() {
    setDraftFilters(initialFilters);
    setAppliedFilters(initialFilters);
    setIsFilterOpen(false);
  }

  function applyFilters() {
    setAppliedFilters(draftFilters);
    setIsFilterOpen(false);
  }

  function togglePropertyUnits(propertyId: number) {
    setExpandedPropertyIds((current) => {
      const next = new Set(current);
      if (next.has(propertyId)) {
        next.delete(propertyId);
      } else {
        next.add(propertyId);
      }
      return next;
    });
  }

  function openEditProperty(property: PropertyListItem, unitId?: number) {
    if (!canEditProperty) return;
    const nextForm = getPropertyFormState(property);
    setEditInitialForm(nextForm);
    setEditInitialUnits(getUnitFormStates(property));
    setForm(nextForm);
    setEditingPropertyId(property.id);
    setEditingUnitId(unitId);
    setIsFormOpen(true);
  }

  function closePropertyDrawer(open: boolean) {
    setIsFormOpen(open);
    if (!open) {
      setEditingPropertyId(null);
      setEditingUnitId(undefined);
      setEditInitialForm(initialPropertyFormState);
      setEditInitialUnits([]);
      setPropertyImageFile(null);
    }
  }

  function openNotes(property: PropertyListItem) {
    setNotesPropertyId(property.id);
  }

  return (
    <main className="flex-1">
      <PropertyDrawer
        cancelDescription={editingProperty ? "Are you sure you'd like to cancel editing?" : undefined}
        drawerTitle={editingProperty ? "Edit Property" : "Add Property"}
        error={editingProperty ? updateProperty.error : createProperty.error}
        form={form}
        initialExpandedUnitId={editingUnitId}
        initialFormState={editingProperty ? editInitialForm : initialPropertyFormState}
        initialUnits={editingProperty ? editInitialUnits : undefined}
        imageFile={propertyImageFile}
        imageUrl={editingProperty?.imageUrl}
        isImageDeletePending={deletePropertyImageMutation.isPending}
        initialStep={editingUnitId ? "unit" : "property"}
        isPending={editingProperty ? updateProperty.isPending : createProperty.isPending}
        onFormChange={setForm}
        onImageChange={setPropertyImageFile}
        onImageDelete={editingProperty ? () => deletePropertyImageMutation.mutate(editingProperty.id) : undefined}
        onOpenChange={closePropertyDrawer}
        onSubmit={(input) => {
          if (editingProperty) {
            if (!canEditProperty) return;
            updateProperty.mutate({
              imageFile: propertyImageFile,
              input: { ...input, id: editingProperty.id },
            });
          } else {
            createProperty.mutate({ imageFile: propertyImageFile, input });
          }
        }}
        open={isFormOpen && (!editingProperty || canEditProperty)}
        submitLabel={editingProperty ? "Save" : "Create Property"}
      />
      <AlertDialog open={Boolean(deleteUnitTarget)} onOpenChange={(open) => !open && setDeleteUnitTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete unit?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes Unit {deleteUnitTarget?.unitLabel ?? ""}
              {deleteUnitProperty ? ` from ${deleteUnitProperty.name}` : ""} only when it has no history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button type="button" variant="secondary" onClick={() => setDeleteUnitTarget(null)}>
              Keep Unit
            </Button>
            <Button
              disabled={deleteUnit.isPending || !deleteUnitTarget || !deleteUnitProperty}
              onClick={() => {
                if (!deleteUnitTarget || !deleteUnitProperty) {
                  return;
                }

                deleteUnit.mutate({
                  id: deleteUnitProperty.id,
                  name: deleteUnitProperty.name,
                  propertyType: getPropertyType(deleteUnitProperty.propertyType),
                  tagIds: deleteUnitProperty.tags.map((tag) => tag.id),
                  address: {
                    line1: deleteUnitProperty.line1,
                    line2: deleteUnitProperty.line2 ?? undefined,
                    city: deleteUnitProperty.city,
                    region: deleteUnitProperty.region,
                    postalCode: deleteUnitProperty.postalCode,
                  },
                  contactName: deleteUnitProperty.contactName ?? undefined,
                  contactEmail: deleteUnitProperty.contactEmail ?? undefined,
                  contactPhone: deleteUnitProperty.contactPhone ?? undefined,
                  contactAddress: deleteUnitProperty.contactAddress ?? undefined,
                  notes: deleteUnitProperty.legacyNotes ?? undefined,
                  unitCount: deleteUnitProperty.unitCount - 1,
                  units: deleteUnitProperty.units
                    .filter((unit) => unit.id !== deleteUnitTarget.unitId)
                    .map((unit) => ({
                      id: unit.id,
                      name: unit.name,
                      marketRateCents: unit.marketRateCents,
                      unitType: getUnitType(unit.unitType),
                      bedrooms: unit.bedrooms ?? undefined,
                      bathrooms: unit.bathrooms === null ? undefined : Number(unit.bathrooms),
                      squareFeet: unit.squareFeet ?? undefined,
                      utilityTypeIds: unit.utilityTypeIds,
                      amenityTypeIds: unit.amenityTypeIds,
                    })),
                });
              }}
              type="button"
            >
              {deleteUnit.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={Boolean(archivePropertyTarget)} onOpenChange={(open) => !open && setArchivePropertyId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive property?</AlertDialogTitle>
            <AlertDialogDescription>
              This will hide {archivePropertyTarget?.name ?? "this property"} from the default properties view.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button type="button" variant="secondary" onClick={() => setArchivePropertyId(null)}>
              Keep Active
            </Button>
            <Button
              disabled={archiveProperty.isPending || !canArchiveProperty}
              onClick={() =>
                canArchiveProperty && archivePropertyTarget && archiveProperty.mutate({ id: archivePropertyTarget.id })
              }
              type="button"
            >
              {archiveProperty.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Archive className="h-4 w-4" />
              )}
              Archive
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={Boolean(deletePropertyTarget)} onOpenChange={(open) => !open && setDeletePropertyId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete property?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently deletes {deletePropertyTarget?.name ?? "this property"} only when it has no history.
              Archive it to retain leases, invoices, and other records.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button type="button" variant="secondary" onClick={() => setDeletePropertyId(null)}>
              Keep Property
            </Button>
            <Button
              disabled={deleteProperty.isPending || !canDeleteProperty}
              onClick={() =>
                canDeleteProperty && deletePropertyTarget && deleteProperty.mutate({ id: deletePropertyTarget.id })
              }
              type="button"
            >
              {deleteProperty.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <NotesDrawer
        onOpenChange={(open) => !open && setNotesPropertyId(null)}
        open={Boolean(notesPropertyTarget)}
        subject={notesPropertyTarget ? { propertyId: notesPropertyTarget.id } : { propertyId: 0 }}
        subjectLabel={notesPropertyTarget?.name ?? "Property"}
      />

      <section className="transition-[padding] duration-200 lg:pl-[var(--parcelis-sidebar-width)]">
        <header className="parcelis-mobile-nav-header sticky top-0 z-10 flex min-h-16 items-center justify-between border-b border-parcelis-border bg-white/90 px-4 backdrop-blur md:px-8">
          <div className="flex items-center gap-2">
            <Button asChild className="min-w-40" variant="secondary">
              <Link href="/">Portfolio</Link>
            </Button>
          </div>
          <Button className="min-w-40" onClick={() => setIsFormOpen(true)}>
            <Plus className="h-4 w-4" />
            Property
          </Button>
        </header>

        <div className="parcelis-page-shell">
          <section className="mb-6 flex flex-col gap-5 rounded-lg bg-parcelis-charcoal p-6 text-white lg:flex-row lg:flex-wrap lg:items-end lg:justify-between">
            <div className="min-w-0 lg:basis-64 lg:flex-1">
              <p className="text-sm font-semibold uppercase tracking-[0.18em] text-parcelis-green">Properties</p>
              <h1 className="mt-5 text-3xl font-bold md:text-5xl">Portfolio directory</h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-white/75">
                Browse every property, review occupancy, and open detail records for units, leases, maintenance, and
                financials.
              </p>
            </div>
            <div className="flex w-full min-w-0 flex-col gap-2 text-sm text-white/75 sm:flex-row lg:w-[700px] lg:max-w-full">
              <div className="min-w-0 flex-1 break-words rounded-md bg-white/10 p-3">
                <div className="text-2xl font-bold text-white">{properties.length}</div>
                Properties
              </div>
              <div className="min-w-0 flex-1 break-words rounded-md bg-white/10 p-3">
                <div className="text-2xl font-bold text-white">{totalUnits}</div>
                Units
              </div>
              <div className="min-w-0 flex-1 break-words rounded-md bg-white/10 p-3">
                <div className="text-2xl font-bold text-white">
                  {occupancyRate === null ? "Unavailable" : `${occupancyRate}%`}
                </div>
                Occupancy
              </div>
              <div className="min-w-0 flex-1 break-words rounded-md bg-white/10 p-3">
                <div className="text-2xl font-bold text-white">{formatCurrency(monthlyRentCents)}</div>
                Rent Roll
              </div>
              <div className="min-w-0 flex-1 break-words rounded-md bg-white/10 p-3">
                <div className="text-2xl font-bold text-white">{formatCurrency(overdueCents)}</div>
                Overdue
              </div>
            </div>
          </section>

          <Card>
            <CardHeader>
              <div className="relative flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <h2 className="font-semibold text-parcelis-charcoal">All Properties</h2>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <label className="flex h-10 items-center gap-2 rounded-md border border-parcelis-border bg-white px-3 text-sm text-parcelis-gray md:min-w-80">
                    <Search className="h-4 w-4" />
                    <Input
                      className="h-auto min-w-0 flex-1 border-0 bg-transparent p-0 focus:border-transparent"
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Search name, city, state, status"
                      ref={searchInputRef}
                      value={search}
                    />
                  </label>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setDraftFilters(appliedFilters);
                      setIsFilterOpen((value) => !value);
                    }}
                  >
                    <Filter className="h-4 w-4" />
                    Filters
                    {activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
                  </Button>
                </div>
                {isFilterOpen ? (
                  <div className="absolute right-0 top-full z-20 mt-3 w-full max-w-3xl rounded-lg border border-parcelis-border bg-white p-5 shadow-lg">
                    <div className="grid gap-4 md:grid-cols-6">
                      <Label className="gap-2 md:col-span-6">
                        <span className="text-sm font-semibold text-parcelis-charcoal">Property</span>
                        <Select
                          className="h-11"
                          onChange={(event) => updateFilter("propertyId", event.target.value)}
                          value={draftFilters.propertyId}
                        >
                          <option value="">Select Property</option>
                          {properties.map((property) => (
                            <option key={property.id} value={property.id}>
                              {property.name}
                            </option>
                          ))}
                        </Select>
                      </Label>

                      <Label className="gap-2 md:col-span-2">
                        <span className="text-sm font-semibold text-parcelis-charcoal">City</span>
                        <Input
                          className="h-11"
                          list="property-cities"
                          onChange={(event) => updateFilter("city", event.target.value)}
                          placeholder="Select"
                          value={draftFilters.city}
                        />
                        <datalist id="property-cities">
                          {uniqueCities.map((city) => (
                            <option key={city} value={city} />
                          ))}
                        </datalist>
                      </Label>

                      <Label className="gap-2 md:col-span-2">
                        <span className="text-sm font-semibold text-parcelis-charcoal">State</span>
                        <Select
                          className="h-11"
                          onChange={(event) => updateFilter("region", event.target.value)}
                          value={draftFilters.region}
                        >
                          <option value="">Select</option>
                          {uniqueRegions.map((region) => (
                            <option key={region} value={region}>
                              {region}
                            </option>
                          ))}
                        </Select>
                      </Label>

                      <Label className="gap-2 md:col-span-2">
                        <span className="text-sm font-semibold text-parcelis-charcoal">Zip</span>
                        <Input
                          className="h-11"
                          onChange={(event) => updateFilter("postalCode", event.target.value)}
                          placeholder="0"
                          value={draftFilters.postalCode}
                        />
                      </Label>

                      <Label className="gap-2 md:col-span-3">
                        <span className="text-sm font-semibold text-parcelis-charcoal">Status</span>
                        <Select
                          className="h-11"
                          onChange={(event) => updateFilter("status", event.target.value)}
                          value={draftFilters.status}
                        >
                          <option value="all">All</option>
                          <option value="active">Active</option>
                          <option value="leasing">Leasing</option>
                          <option value="maintenance">Maintenance</option>
                          <option value="archived">Archived</option>
                        </Select>
                      </Label>

                      <Label className="gap-2 md:col-span-3">
                        <span className="text-sm font-semibold text-parcelis-charcoal">Number of Units</span>
                        <Input
                          className="h-11"
                          min={0}
                          onChange={(event) => updateFilter("minimumUnits", event.target.value)}
                          placeholder="0"
                          type="number"
                          value={draftFilters.minimumUnits}
                        />
                      </Label>

                      <label className="flex items-center gap-3 md:col-span-6">
                        <Checkbox
                          checked={draftFilters.hasOpenMaintenance}
                          onCheckedChange={(checked) => updateFilter("hasOpenMaintenance", checked === true)}
                        />
                        <span className="text-sm font-semibold text-parcelis-charcoal">
                          Has open maintenance requests
                        </span>
                      </label>

                      <label className="flex items-center gap-3 md:col-span-6">
                        <Checkbox
                          checked={draftFilters.archivedOnly}
                          onCheckedChange={(checked) => updateFilter("archivedOnly", checked === true)}
                        />
                        <span className="text-sm font-semibold text-parcelis-charcoal">
                          View Archived Properties Only
                        </span>
                      </label>
                    </div>

                    <div className="mt-5 flex items-center justify-between border-t border-parcelis-border pt-4">
                      <button
                        className="text-sm font-semibold text-red-600 hover:underline"
                        onClick={clearFilters}
                        type="button"
                      >
                        Clear Filters
                      </button>
                      <Button onClick={applyFilters} type="button">
                        Apply Filters
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              {propertiesQuery.isLoading ? (
                <LoadingState label="Loading properties" />
              ) : propertiesQuery.error ? (
                <div className="min-h-48 p-5 text-sm font-medium text-red-700">{propertiesQuery.error.message}</div>
              ) : filteredProperties.length === 0 ? (
                <div className="min-h-48 p-5 text-sm text-parcelis-gray">No properties match your search.</div>
              ) : (
                <Table className="min-w-[1380px] border-collapse text-left">
                  <TableHeader className="bg-parcelis-porcelain text-xs uppercase text-parcelis-gray">
                    <TableRow className="border-0">
                      <TableHead className="w-72 px-5 py-3 font-semibold">Property</TableHead>
                      <TableHead className="w-36 px-5 py-3 font-semibold">Type</TableHead>
                      <TableHead className="w-56 px-5 py-3 font-semibold">Address</TableHead>
                      <TableHead className="px-5 py-3 font-semibold">Units</TableHead>
                      <TableHead className="px-5 py-3 font-semibold">Occupancy</TableHead>
                      <TableHead className="px-5 py-3 font-semibold">Rent</TableHead>
                      <TableHead className="px-5 py-3 font-semibold">Overdue</TableHead>
                      <TableHead className="w-40 px-5 py-3 font-semibold">90-Day Exp.</TableHead>
                      <TableHead className="w-32 px-5 py-3 font-semibold">Tickets</TableHead>
                      <TableHead className="px-5 py-3 font-semibold">Status</TableHead>
                      <TableHead className="w-20 px-5 py-3 text-right font-semibold">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredProperties.map((property) => {
                      const isExpanded = expandedPropertyIds.has(property.id);
                      const unitRows = isExpanded ? getUnitRows(property) : [];
                      return (
                        <React.Fragment key={property.id}>
                          <TableRow className="border-t border-parcelis-border hover:bg-parcelis-porcelain/60">
                            <TableCell className="w-72 px-5 py-4">
                              <div className="grid grid-cols-[2rem_minmax(0,1fr)] items-center gap-3">
                                <button
                                  aria-label={
                                    isExpanded ? `Collapse ${property.name} units` : `Expand ${property.name} units`
                                  }
                                  className={`grid h-8 w-8 place-items-center rounded-md border border-parcelis-border text-parcelis-gray ${
                                    property.unitCount > 1 && property.units.length > 0
                                      ? "hover:bg-white"
                                      : "cursor-not-allowed opacity-40"
                                  }`}
                                  disabled={property.unitCount <= 1 || property.units.length === 0}
                                  onClick={() => togglePropertyUnits(property.id)}
                                  type="button"
                                >
                                  <ChevronRight
                                    className={`h-4 w-4 transition-transform ${isExpanded ? "rotate-90" : ""}`}
                                  />
                                </button>
                                <Link
                                  className="grid min-w-0 grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-3"
                                  href={getPropertyLink(property.id)}
                                >
                                  <div className="grid h-9 w-9 place-items-center rounded-md bg-parcelis-porcelain text-parcelis-charcoal">
                                    <Building2 className="h-4 w-4" />
                                  </div>
                                  <span className="min-w-0 font-semibold leading-6 text-parcelis-charcoal">
                                    {property.name}
                                  </span>
                                </Link>
                              </div>
                            </TableCell>
                            <TableCell className="px-5 py-4">
                              <span className="rounded-md bg-parcelis-porcelain px-2 py-1 text-xs font-semibold text-parcelis-charcoal">
                                {property.propertyType}
                              </span>
                            </TableCell>
                            <TableCell className="max-w-56 whitespace-normal px-5 py-4 text-parcelis-gray">
                              {property.line1}, {property.city}, {property.region}
                            </TableCell>
                            <TableCell className="px-5 py-4">
                              <span className="inline-flex items-center gap-1">
                                <DoorOpen className="h-4 w-4 text-parcelis-green" />
                                {property.unitCount}
                              </span>
                            </TableCell>
                            <TableCell className="px-5 py-4">
                              {property.occupiedUnits === null
                                ? "Unavailable"
                                : property.unitCount > 0
                                  ? `${Math.round((property.occupiedUnits / property.unitCount) * 100)}%`
                                  : "0%"}
                            </TableCell>
                            <TableCell className="px-5 py-4">
                              <span className="inline-flex items-center gap-1 font-semibold text-parcelis-charcoal">
                                <CircleDollarSign className="h-4 w-4 text-parcelis-green" />
                                {formatCurrency(property.monthlyRentCents)}
                              </span>
                            </TableCell>
                            <TableCell className="px-5 py-4">
                              <span
                                className={`inline-flex items-center gap-1 font-semibold ${
                                  (property.amountOverdueCents ?? 0) > 0 ? "text-red-700" : "text-parcelis-gray"
                                }`}
                              >
                                {(property.amountOverdueCents ?? 0) > 0 ? <AlertTriangle className="h-4 w-4" /> : null}
                                {formatCurrency(property.amountOverdueCents)}
                              </span>
                            </TableCell>
                            <TableCell className="px-5 py-4">
                              <span
                                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${
                                  (property.expiringLeases90Days ?? 0) > 0
                                    ? "bg-parcelis-green/15 text-parcelis-charcoal"
                                    : "bg-parcelis-porcelain text-parcelis-gray"
                                }`}
                              >
                                <CalendarClock className="h-4 w-4" />
                                {(property.expiringLeases90Days ?? 0) > 0
                                  ? `${property.expiringLeases90Days} expiring`
                                  : property.expiringLeases90Days === null
                                    ? "Unavailable"
                                    : "Clear"}
                              </span>
                            </TableCell>
                            <TableCell className="px-5 py-4">
                              {property.openMaintenanceTickets === null ? (
                                <span className="inline-flex items-center gap-1 text-parcelis-gray">
                                  <Wrench aria-hidden="true" className="h-4 w-4 text-parcelis-green" />
                                  Unavailable
                                </span>
                              ) : (
                                <Button asChild className="h-auto p-0 hover:underline" size="sm" variant="ghost">
                                  <Link
                                    aria-label={`View ${property.openMaintenanceTickets} open maintenance tickets for ${property.name}`}
                                    href={getMaintenanceListLink(property.id)}
                                  >
                                    <Wrench aria-hidden="true" className="h-4 w-4 text-parcelis-green" />
                                    {property.openMaintenanceTickets} open
                                  </Link>
                                </Button>
                              )}
                            </TableCell>
                            <TableCell className="px-5 py-4">
                              <span className="rounded-md bg-parcelis-porcelain px-2 py-1 text-xs font-semibold text-parcelis-charcoal">
                                {formatStatus(property.status)}
                              </span>
                            </TableCell>
                            <TableCell className="px-5 py-4 text-right">
                              <PropertyActionsMenu
                                canArchive={canArchiveProperty}
                                canDelete={canDeleteProperty}
                                canEdit={canEditProperty}
                                onArchive={() => setArchivePropertyId(property.id)}
                                onDelete={() => setDeletePropertyId(property.id)}
                                onEdit={() => openEditProperty(property)}
                                onNotes={() => openNotes(property)}
                                onReactivate={() => {
                                  if (canArchiveProperty && !reactivateProperty.isPending) {
                                    reactivateProperty.mutate({ id: property.id });
                                  }
                                }}
                                property={property}
                              />
                            </TableCell>
                          </TableRow>
                          {isExpanded
                            ? unitRows.map((unit) => (
                                <TableRow
                                  className="border-t border-parcelis-border bg-parcelis-porcelain/45"
                                  key={`${property.id}-${unit.unitLabel}`}
                                >
                                  <TableCell className="w-72 px-5 py-3">
                                    {unit.link ? (
                                      <Link
                                        className="grid grid-cols-[2rem_2.25rem_minmax(0,1fr)] items-center gap-3 rounded-md transition hover:text-parcelis-green"
                                        href={unit.link}
                                      >
                                        <span aria-hidden="true" />
                                        <div className="grid h-8 w-8 place-items-center rounded-md bg-white text-parcelis-charcoal">
                                          <DoorOpen className="h-4 w-4" />
                                        </div>
                                        <div className="min-w-0">
                                          <div className="font-semibold text-parcelis-charcoal">
                                            Unit {unit.unitLabel}
                                          </div>
                                          <div className="text-xs text-parcelis-gray">{property.name}</div>
                                        </div>
                                      </Link>
                                    ) : (
                                      <div className="grid grid-cols-[2rem_2.25rem_minmax(0,1fr)] items-center gap-3">
                                        <span aria-hidden="true" />
                                        <div className="grid h-8 w-8 place-items-center rounded-md bg-white text-parcelis-charcoal">
                                          <DoorOpen className="h-4 w-4" />
                                        </div>
                                        <div className="min-w-0">
                                          <div className="font-semibold text-parcelis-charcoal">
                                            Unit {unit.unitLabel}
                                          </div>
                                          <div className="text-xs text-parcelis-gray">{property.name}</div>
                                        </div>
                                      </div>
                                    )}
                                  </TableCell>
                                  <TableCell className="px-5 py-3 text-parcelis-gray">Unit</TableCell>
                                  <TableCell className="max-w-56 whitespace-normal px-5 py-3 text-parcelis-gray">
                                    {property.city}, {property.region}
                                  </TableCell>
                                  <TableCell className="px-5 py-3">1</TableCell>
                                  <TableCell className="px-5 py-3">
                                    {unit.isOccupied === null ? "Unavailable" : unit.isOccupied ? "100%" : "0%"}
                                  </TableCell>
                                  <TableCell className="px-5 py-3">
                                    <span className="font-semibold text-parcelis-charcoal">
                                      {formatCurrency(unit.monthlyRentCents)}
                                    </span>
                                  </TableCell>
                                  <TableCell className="px-5 py-3">
                                    <span
                                      className={
                                        (unit.amountOverdueCents ?? 0) > 0
                                          ? "font-semibold text-red-700"
                                          : "text-parcelis-gray"
                                      }
                                    >
                                      {formatCurrency(unit.amountOverdueCents)}
                                    </span>
                                  </TableCell>
                                  <TableCell className="px-5 py-3">
                                    <span className="rounded-md bg-white px-2 py-1 text-xs font-semibold text-parcelis-gray">
                                      {unit.expiringLeases90Days === null
                                        ? "Unavailable"
                                        : unit.expiringLeases90Days
                                          ? "Expiring"
                                          : "Clear"}
                                    </span>
                                  </TableCell>
                                  <TableCell className="px-5 py-3">
                                    {unit.openMaintenanceTickets !== null && unit.id !== undefined ? (
                                      <Button asChild className="h-auto p-0 hover:underline" size="sm" variant="ghost">
                                        <Link
                                          aria-label={`View ${unit.openMaintenanceTickets} open maintenance tickets for ${property.name}, unit ${unit.unitLabel}`}
                                          href={getMaintenanceListLink(property.id, unit.id)}
                                        >
                                          <Wrench aria-hidden="true" className="h-4 w-4 text-parcelis-green" />
                                          {unit.openMaintenanceTickets} open
                                        </Link>
                                      </Button>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 text-parcelis-gray">
                                        <Wrench aria-hidden="true" className="h-4 w-4 text-parcelis-green" />
                                        {unit.openMaintenanceTickets === null
                                          ? "Unavailable"
                                          : `${unit.openMaintenanceTickets} open`}
                                      </span>
                                    )}
                                  </TableCell>
                                  <TableCell className="px-5 py-3">
                                    <span className="rounded-md bg-white px-2 py-1 text-xs font-semibold text-parcelis-charcoal">
                                      {formatStatus(unit.status)}
                                    </span>
                                  </TableCell>
                                  <TableCell className="px-5 py-3 text-right">
                                    <UnitActionsMenu
                                      canEdit={canEditProperty}
                                      onDelete={() => {
                                        if (unit.id) {
                                          setDeleteUnitTarget({
                                            propertyId: property.id,
                                            unitId: unit.id,
                                            unitLabel: unit.unitLabel,
                                          });
                                        }
                                      }}
                                      onEdit={() => {
                                        if (unit.id) {
                                          openEditProperty(property, unit.id);
                                        }
                                      }}
                                      onNotes={() => openNotes(property)}
                                      unit={unit}
                                    />
                                  </TableCell>
                                </TableRow>
                              ))
                            : null}
                        </React.Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      </section>
    </main>
  );
}
