import { organizationProcedure as publicProcedure, router } from "./trpc";
import { apiTokensRouter } from "./api-tokens.router";
import { organizationsRouter } from "./organizations.router";
import { usersRouter } from "./users.router";
import { rolesRouter } from "./roles.router";
import { outboxEventsRouter } from "./outbox-events.router";
import { propertiesRouter } from "./properties.router";
import { tenantPortalRouter } from "./tenant-portal.router";
import { tenantsRouter } from "./tenants.router";
import { invoicesRouter } from "./invoices.router";
import { tagsRouter } from "./tags.router";
import { maintenanceCategoriesRouter } from "./maintenance-categories.router";
import { landlordsRouter } from "./landlords.router";
import { applicationStatusesRouter } from "./application-statuses.router";
import { applicationsRouter } from "./applications.router";
import { maintenanceRouter } from "./maintenance.router";
import { activityEventsRouter } from "./activity-events.router";
import { unitOptionsRouter } from "./unit-options.router";
import { amenitiesRouter } from "./amenities.router";
import { notesRouter } from "./notes.router";
import { leasesRouter } from "./leases.router";
import { unitsRouter } from "./units.router";
import { webhookSettingsRouter } from "./webhook-settings.router";
import { bugReportsRouter } from "./bug-reports.router";
import { authRouter } from "./auth.router";
import { installationLicenseRouter } from "./installation-license.router";
import { leaseOperationsRouter } from "./lease-operations.router";
import { getPublicObjectStorageConfig } from "../modules/object-storage.config";

export const appRouter = router({
  webhookSettings: webhookSettingsRouter,
  bugReports: bugReportsRouter,
  auth: authRouter,
  installationLicense: installationLicenseRouter,
  apiTokens: apiTokensRouter,
  organizations: organizationsRouter,
  users: usersRouter,
  roles: rolesRouter,
  outboxEvents: outboxEventsRouter,
  health: publicProcedure.query(() => ({
    status: "ok",
    service: "parcelis-api",
    objectStorage: getPublicObjectStorageConfig(),
  })),
  properties: propertiesRouter,
  tenants: tenantsRouter,
  tenantPortal: tenantPortalRouter,
  invoices: invoicesRouter,
  tags: tagsRouter,
  maintenanceCategories: maintenanceCategoriesRouter,
  landlords: landlordsRouter,
  applicationStatuses: applicationStatusesRouter,
  applications: applicationsRouter,
  maintenance: maintenanceRouter,
  activityEvents: activityEventsRouter,
  unitOptions: unitOptionsRouter,
  amenities: amenitiesRouter,
  notes: notesRouter,
  leaseOperations: leaseOperationsRouter,
  leases: leasesRouter,
  units: unitsRouter,
});

export type AppRouter = typeof appRouter;
