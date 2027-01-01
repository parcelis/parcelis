import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import {
  authLoginInputSchema,
  getBillingCalendarDate,
  planLeaseDeposits,
  planLeaseRentCharges,
} from "@parcelis/schemas";
import { createLeaseDepositInvoices, createLeaseRentInvoices } from "../src/lease-rent-invoices.ts";
import * as argon2 from "argon2";
import { seedApiTokens } from "./seed-api-tokens.mjs";
import { seedOrganizationBootstrapData } from "../src/organization-bootstrap.ts";
import { provisionSeedOrganization, seedOrganizationKey } from "../src/seed-provisioning.ts";

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

function hashSeedPassword(password) {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19 * 1024,
    timeCost: 2,
    parallelism: 1,
  });
}

const properties = [
  {
    name: "Hawthorne Flats",
    line1: "1208 Hawthorne Ave",
    city: "Nashville",
    region: "TN",
    postalCode: "37212",
    propertyType: "Apartment",
    contactName: "Avery Mitchell",
    contactEmail: "avery.mitchell@hawthorneflats.example",
    contactPhone: "615-555-0194",
    contactAddress: "1208 Hawthorne Ave, Suite 100, Nashville, TN 37212",
    unitCount: 48,
    occupiedUnits: 45,
    status: "active",
  },
  {
    name: "Mariner Court",
    line1: "44 East Bay Street",
    city: "Charleston",
    region: "SC",
    postalCode: "29401",
    propertyType: "Condo",
    contactName: "Jordan Reyes",
    contactEmail: "jordan.reyes@marinercourt.example",
    contactPhone: "843-555-0127",
    contactAddress: "44 East Bay Street, Office 2, Charleston, SC 29401",
    unitCount: 26,
    occupiedUnits: 22,
    status: "leasing",
  },
  {
    name: "Juniper Row",
    line1: "711 Juniper Lane",
    city: "Austin",
    region: "TX",
    postalCode: "78704",
    propertyType: "Mixed-Use",
    contactName: "Priya Shah",
    contactEmail: "priya.shah@juniperrow.example",
    contactPhone: "512-555-0169",
    contactAddress: "711 Juniper Lane, Leasing Desk, Austin, TX 78704",
    unitCount: 34,
    occupiedUnits: 33,
    status: "maintenance",
  },
];

function getDemoUnitNames(property, leaseLabels) {
  const names = [...new Set(leaseLabels.filter(Boolean))];
  let index = 1;

  while (names.length < property.unitCount) {
    const nextName = String(index);
    if (!names.includes(nextName)) {
      names.push(nextName);
    }
    index += 1;
  }

  return names.slice(0, property.unitCount);
}

function getDemoUnitDetails(property, unitName, index, leaseRentCents) {
  const isCommercial =
    property.propertyType === "Commercial" || (property.propertyType === "Mixed-Use" && index % 5 === 0);
  const bedroomCycle = [0, 1, 1, 2, 2, 3];
  const bedrooms = isCommercial ? null : bedroomCycle[index % bedroomCycle.length];
  const bathrooms = isCommercial ? 1 : bedrooms === 0 ? 1 : bedrooms >= 3 ? 2 : 1.5;
  const squareFeet = isCommercial ? 950 + (index % 4) * 175 : 525 + (bedrooms ?? 0) * 225 + (index % 3) * 35;
  const baseRentCents = isCommercial ? 285000 : 145000 + (bedrooms ?? 0) * 35000 + (index % 4) * 7500;

  return {
    name: unitName,
    marketRateCents: leaseRentCents ?? baseRentCents,
    unitType: isCommercial ? "commercial" : "residential",
    bedrooms,
    bathrooms,
    squareFeet,
  };
}

async function seedRequiredUnits(property, requiredUnitNames) {
  for (const [index, unitName] of requiredUnitNames.entries()) {
    const unitDetails = getDemoUnitDetails(property, unitName, index);
    await prisma.unit.upsert({
      where: {
        propertyId_name: {
          propertyId: property.id,
          name: unitName,
        },
      },
      update: {},
      create: {
        propertyId: property.id,
        ...unitDetails,
      },
    });
  }
}

async function seedUnitsForProperty(property, requiredUnitNames = []) {
  const leases = await prisma.lease.findMany({
    where: { organizationId: property.organizationId, propertyId: property.id },
    select: {
      monthlyRentCents: true,
      unit: { select: { name: true } },
    },
  });
  const leaseRentByUnit = new Map(leases.map((lease) => [lease.unit.name, lease.monthlyRentCents]));
  const unitNames = getDemoUnitNames(property, [...requiredUnitNames, ...leases.map((lease) => lease.unit.name)]);

  await prisma.unit.deleteMany({
    where: {
      propertyId: property.id,
      name: { notIn: unitNames },
    },
  });

  for (const [index, unitName] of unitNames.entries()) {
    const unitDetails = getDemoUnitDetails(property, unitName, index, leaseRentByUnit.get(unitName));
    const unit = await prisma.unit.upsert({
      where: {
        propertyId_name: {
          propertyId: property.id,
          name: unitName,
        },
      },
      update: unitDetails,
      create: {
        propertyId: property.id,
        ...unitDetails,
      },
    });

    const utilityLabels = index % 3 === 0 ? ["Water", "Sewer"] : [];
    const amenityLabels = [
      index % 2 === 0 ? "A/C" : null,
      index % 4 === 0 ? "Off-Street Parking" : null,
      index % 6 === 0 ? "Balcony/Deck" : null,
      index % 7 === 0 ? "Pets Allowed" : null,
    ].filter(Boolean);
    const [utilities, amenities] = await Promise.all([
      prisma.utilityType.findMany({
        where: { organizationId: property.organizationId, label: { in: utilityLabels } },
        select: { id: true },
      }),
      prisma.amenityType.findMany({
        where: { organizationId: property.organizationId, label: { in: amenityLabels } },
        select: { id: true },
      }),
    ]);

    await Promise.all([
      prisma.unitUtility.deleteMany({ where: { unitId: unit.id } }),
      prisma.unitAmenity.deleteMany({ where: { unitId: unit.id } }),
    ]);

    await Promise.all([
      utilities.length
        ? prisma.unitUtility.createMany({
            data: utilities.map((option) => ({
              optionId: option.id,
              unitId: unit.id,
            })),
            skipDuplicates: true,
          })
        : Promise.resolve(),
      amenities.length
        ? prisma.unitAmenity.createMany({
            data: amenities.map((option) => ({
              optionId: option.id,
              unitId: unit.id,
            })),
            skipDuplicates: true,
          })
        : Promise.resolve(),
    ]);
  }
}

async function upsertLease(organizationId, rentChargeId, data) {
  const { tenantIds, unitId, rentSchedule, ...leaseData } = data;
  const terms = { ...leaseData, unitId, rentChargeId, termType: "fixed", billingResponsibility: "joint" };

  return prisma.$transaction(async (tx) => {
    const existing = await tx.lease.findFirst({
      where: { organizationId, propertyId: data.propertyId, unitId },
    });
    const lease = existing
      ? await tx.lease.update({ where: { id: existing.id }, data: terms })
      : await tx.lease.create({ data: { ...terms, organizationId } });

    await tx.invoicePayment.deleteMany({ where: { invoice: { leaseId: lease.id } } });
    await tx.invoice.deleteMany({ where: { leaseId: lease.id } });
    await tx.leaseTenant.deleteMany({ where: { leaseId: lease.id } });
    await tx.leaseTenant.createMany({
      data: tenantIds.map((tenantId) => ({ organizationId, leaseId: lease.id, tenantId })),
      skipDuplicates: true,
    });
    if (rentSchedule) {
      await seedRentSchedule(tx, { ...rentSchedule, lease, tenantId: tenantIds[0] });
      if (leaseData.depositTerms?.length) {
        await seedDepositInvoices(tx, { ...rentSchedule, lease, tenantIds });
      }
    } else if (lease.rentGeneratedThrough !== null) {
      await tx.lease.update({ where: { id: lease.id }, data: { rentGeneratedThrough: null } });
    }
  });
}

async function recordSeedInvoiceReceipt(tx, invoice, tenantId, receipt) {
  const paidOn = new Date(receipt.date);
  const amountCents = Math.min(receipt.amountCents, invoice.amountCents);
  const balanceCents = invoice.amountCents - amountCents;
  await tx.invoice.update({
    where: { id: invoice.id },
    data: {
      balanceCents,
      ...(balanceCents === 0 && {
        status: "paid",
        paidOn,
        paidByTenantId: tenantId,
        paymentMethod: receipt.method,
      }),
      payments: {
        create: {
          organizationId: invoice.organizationId,
          tenantId,
          amountCents,
          paidOn,
          paymentMethod: receipt.method,
        },
      },
    },
  });
}

async function seedRentSchedule(tx, { lease, charge, tenantId, currencyCode, today, receipts = {}, paid = false }) {
  const charges = planLeaseRentCharges({
    startsOn: lease.startsOn.toISOString().slice(0, 10),
    endsOn: lease.endsOn.toISOString().slice(0, 10),
    monthlyRentCents: lease.monthlyRentCents,
    rentDueDay: lease.rentDueDay,
    billingResponsibility: lease.billingResponsibility,
    tenantIds: [tenantId],
    tenantAllocations: [],
  });

  const invoices = await createLeaseRentInvoices(tx, {
    organizationId: lease.organizationId,
    leaseId: lease.id,
    propertyId: lease.propertyId,
    currencyCode,
    item: charge.name,
    description: charge.description,
    billingRevision: 1,
    today,
    charges,
  });

  for (const invoice of invoices) {
    const receipt = paid
      ? { amountCents: invoice.amountCents, method: "check", date: invoice.dueOn.toISOString().slice(0, 10) }
      : receipts[invoice.periodStartsOn.toISOString().slice(0, 10)];
    if (!receipt || receipt.date > today) continue;
    await recordSeedInvoiceReceipt(tx, invoice, tenantId, receipt);
  }

  await tx.lease.update({
    where: { id: lease.id },
    data: { rentGeneratedThrough: new Date(charges.at(-1).periodEndsOn), rentGenerationFailure: null },
  });
}

async function seedDepositInvoices(tx, { lease, tenantIds, currencyCode, today }) {
  const charges = planLeaseDeposits({ ...lease, tenantIds, tenantAllocations: [] }, today);
  const invoices = await createLeaseDepositInvoices(tx, {
    organizationId: lease.organizationId,
    leaseId: lease.id,
    propertyId: lease.propertyId,
    currencyCode,
    billingRevision: 1,
    today,
    charges,
  });

  for (const [index, invoice] of invoices.entries()) {
    const payment = charges[index].payment;
    if (!payment) continue;
    await recordSeedInvoiceReceipt(tx, invoice, payment.paidByTenantId, {
      amountCents: payment.amountCents,
      date: payment.paidOn,
      method: payment.paymentMethod,
    });
  }
}

async function provisionBootstrap(environment) {
  const administratorEmail =
    process.env.SEED_ADMIN_EMAIL?.trim() || (environment === "development" ? "admin@parcelis.dev" : undefined);
  if (!administratorEmail) {
    throw new Error("SEED_ADMIN_EMAIL must be set to the bootstrap administrator email.");
  }
  if (administratorEmail.toLowerCase() === "admin@parcelis.dev" && environment !== "development") {
    throw new Error("SEED_ADMIN_EMAIL may use admin@parcelis.dev only in the development environment.");
  }

  const organizationName = process.env.SEED_ORGANIZATION_NAME?.trim();
  if (!organizationName) {
    throw new Error("SEED_ORGANIZATION_NAME must be set to the bootstrap organization name.");
  }

  const existingAdministrator = await prisma.user.findUnique({
    where: { email: administratorEmail },
    select: { id: true },
  });
  let administratorPasswordHash = null;
  if (!existingAdministrator) {
    const administratorPassword = process.env.SEED_ADMIN_PASSWORD;
    if (!administratorPassword || administratorPassword.length < 12) {
      throw new Error("SEED_ADMIN_PASSWORD must be set to at least 12 characters to create the seed administrator.");
    }
    administratorPasswordHash = await hashSeedPassword(administratorPassword);
  }

  return provisionSeedOrganization(prisma, {
    administratorEmail,
    administratorPasswordHash,
    organizationName,
  });
}

async function main() {
  const seedDemoData = process.argv.includes("--demo") || process.env.SEED_DEMO_DATA === "true";
  const environment = process.env.ENVIRONMENT?.trim() || process.env.NODE_ENV;
  const existingOrganization = seedDemoData
    ? await prisma.organization.findUnique({ where: { seedKey: seedOrganizationKey } })
    : null;
  const { organization, seededAdministrator } = existingOrganization
    ? {
        organization: existingOrganization,
        seededAdministrator: await prisma.user.findFirstOrThrow({
          where: {
            role: "administrator",
            organizationMemberships: { some: { organizationId: existingOrganization.id, role: "owner" } },
          },
          orderBy: { id: "asc" },
          select: { id: true, name: true },
        }),
      }
    : await provisionBootstrap(environment);
  const { defaultInvoiceCharge, applicationStatusByLabel } = await seedOrganizationBootstrapData(
    prisma,
    organization.id,
  );

  if (!seedDemoData) {
    return;
  }

  await seedApiTokens(prisma, organization, seededAdministrator);

  for (const property of properties) {
    const existing = await prisma.property.findFirst({
      where: { organizationId: organization.id, name: property.name },
    });

    if (existing) {
      await prisma.property.update({
        where: { id: existing.id },
        data: { ...property, organizationId: organization.id },
      });
    } else {
      await prisma.property.create({
        data: { ...property, organizationId: organization.id },
      });
    }
  }

  const hawthorne = await prisma.property.findFirstOrThrow({
    where: { organizationId: organization.id, name: "Hawthorne Flats" },
  });
  const mariner = await prisma.property.findFirstOrThrow({
    where: { organizationId: organization.id, name: "Mariner Court" },
  });
  const juniper = await prisma.property.findFirstOrThrow({
    where: { organizationId: organization.id, name: "Juniper Row" },
  });

  await Promise.all([
    seedRequiredUnits(hawthorne, ["4B", "8A", "11D"]),
    seedRequiredUnits(mariner, ["2A", "5C", "3B"]),
    seedRequiredUnits(juniper, ["7C"]),
  ]);

  const tenant = await prisma.tenant.upsert({
    where: { organizationId_email: { organizationId: organization.id, email: "maya.ellis@example.com" } },
    update: {
      firstName: "Maya",
      lastName: "Ellis",
      phone: "615-555-0148",
      accountStatus: "activated",
      insuranceStatus: "active",
    },
    create: {
      organizationId: organization.id,
      firstName: "Maya",
      lastName: "Ellis",
      email: "maya.ellis@example.com",
      phone: "615-555-0148",
      accountStatus: "activated",
      insuranceStatus: "active",
    },
  });
  const portalPassword = process.env.SEED_TENANT_PORTAL_PASSWORD;
  if (environment === "development" && portalPassword && !tenant.portalAccountId) {
    const credentials = authLoginInputSchema.safeParse({ email: tenant.email, password: portalPassword });
    if (!credentials.success) throw new Error("SEED_TENANT_PORTAL_PASSWORD must be between 12 and 1024 characters.");
    const passwordHash = await hashSeedPassword(credentials.data.password);
    await prisma.tenant.update({
      where: { id: tenant.id, portalAccountId: null },
      data: {
        portalAccount: {
          create: {
            email: credentials.data.email,
            name: `${tenant.firstName} ${tenant.lastName}`,
            passwordHash,
            accountStatus: "active",
          },
        },
      },
    });
  }
  const secondTenant = await prisma.tenant.upsert({
    where: { organizationId_email: { organizationId: organization.id, email: "calvin.brooks@example.com" } },
    update: {
      firstName: "Calvin",
      lastName: "Brooks",
      phone: "843-555-0182",
      accountStatus: "invitation_pending",
      insuranceStatus: "not_on_file",
    },
    create: {
      organizationId: organization.id,
      firstName: "Calvin",
      lastName: "Brooks",
      email: "calvin.brooks@example.com",
      phone: "843-555-0182",
      accountStatus: "invitation_pending",
      insuranceStatus: "not_on_file",
    },
  });
  await prisma.emergencyContact.deleteMany({ where: { tenantId: secondTenant.id } });
  await prisma.emergencyContact.create({
    data: {
      tenantId: secondTenant.id,
      firstName: "Denise",
      lastName: "Brooks",
      phone: "843-555-0167",
      isPrimary: true,
    },
  });

  const thirdTenant = await prisma.tenant.upsert({
    where: { organizationId_email: { organizationId: organization.id, email: "nora.patel@example.com" } },
    update: {
      firstName: "Nora",
      lastName: "Patel",
      phone: "512-555-0135",
      accountStatus: "activated",
      insuranceStatus: "expired",
    },
    create: {
      organizationId: organization.id,
      firstName: "Nora",
      lastName: "Patel",
      email: "nora.patel@example.com",
      phone: "512-555-0135",
      accountStatus: "activated",
      insuranceStatus: "expired",
    },
  });
  const fourthTenant = await prisma.tenant.upsert({
    where: { organizationId_email: { organizationId: organization.id, email: "elena.morris@example.com" } },
    update: {
      firstName: "Elena",
      lastName: "Morris",
      phone: "615-555-0176",
      accountStatus: "activated",
      insuranceStatus: "active",
    },
    create: {
      organizationId: organization.id,
      firstName: "Elena",
      lastName: "Morris",
      email: "elena.morris@example.com",
      phone: "615-555-0176",
      accountStatus: "activated",
      insuranceStatus: "active",
    },
  });
  const pastTenant = await prisma.tenant.upsert({
    where: { organizationId_email: { organizationId: organization.id, email: "darius.wright@example.com" } },
    update: {
      firstName: "Darius",
      lastName: "Wright",
      phone: "843-555-0151",
      accountStatus: "activated",
      insuranceStatus: "not_on_file",
      archivedAt: null,
    },
    create: {
      organizationId: organization.id,
      firstName: "Darius",
      lastName: "Wright",
      email: "darius.wright@example.com",
      phone: "843-555-0151",
      accountStatus: "activated",
      insuranceStatus: "not_on_file",
    },
  });
  const archivedTenant = await prisma.tenant.upsert({
    where: { organizationId_email: { organizationId: organization.id, email: "simone.bell@example.com" } },
    update: {
      firstName: "Simone",
      lastName: "Bell",
      phone: "615-555-0124",
      accountStatus: "disabled",
      insuranceStatus: "expired",
      archivedAt: new Date("2026-01-15"),
    },
    create: {
      organizationId: organization.id,
      firstName: "Simone",
      lastName: "Bell",
      email: "simone.bell@example.com",
      phone: "615-555-0124",
      accountStatus: "disabled",
      insuranceStatus: "expired",
      archivedAt: new Date("2026-01-15"),
    },
  });

  const units = await prisma.unit.findMany({
    where: { propertyId: { in: [hawthorne.id, mariner.id, juniper.id] } },
    select: { id: true, propertyId: true, name: true },
  });
  const getUnitId = (propertyId, name) => {
    const unit = units.find((item) => item.propertyId === propertyId && item.name === name);
    if (!unit) throw new Error(`Missing demo unit ${name} for property ${propertyId}`);
    return unit.id;
  };

  const today = getBillingCalendarDate(organization.timeZone);
  const currentMonth = new Date(`${today.slice(0, 7)}-01`);
  const nextMonthEnd = new Date(Date.UTC(currentMonth.getUTCFullYear(), currentMonth.getUTCMonth() + 2, 0));
  const activeLeaseEnd = (date) => new Date(Math.max(new Date(date).getTime(), nextMonthEnd.getTime()));

  const rentScheduleOptions = { charge: defaultInvoiceCharge, currencyCode: organization.currencyCode, today };
  const historicalDepositCents = 150000;
  const mayaUnitId = getUnitId(hawthorne.id, "4B");
  await Promise.all([
    upsertLease(organization.id, defaultInvoiceCharge.id, {
      propertyId: hawthorne.id,
      tenantIds: [tenant.id],
      unitId: mayaUnitId,
      monthlyRentCents: 184500,
      startsOn: new Date("2026-02-01"),
      endsOn: activeLeaseEnd("2027-01-31"),
      status: "active",
      rentSchedule: {
        ...rentScheduleOptions,
        receipts: { "2026-07-01": { amountCents: 184500, method: "other", date: "2026-07-01" } },
      },
    }),
    upsertLease(organization.id, defaultInvoiceCharge.id, {
      propertyId: mariner.id,
      tenantIds: [tenant.id],
      unitId: getUnitId(mariner.id, "3B"),
      currencyCode: organization.currencyCode,
      monthlyRentCents: 167500,
      rentDueDay: 5,
      startsOn: new Date("2025-08-01"),
      endsOn: new Date("2026-01-31"),
      status: "ended",
      securityDepositCents: historicalDepositCents,
      depositTerms: [
        {
          tenantId: null,
          dueOn: "2025-08-01",
          payment: {
            paidByTenantId: tenant.id,
            amountCents: historicalDepositCents,
            paidOn: "2025-08-01",
            paymentMethod: "check",
          },
        },
      ],
      rentSchedule: { ...rentScheduleOptions, paid: true },
    }),
    upsertLease(organization.id, defaultInvoiceCharge.id, {
      propertyId: hawthorne.id,
      tenantIds: [fourthTenant.id],
      unitId: getUnitId(hawthorne.id, "8A"),
      monthlyRentCents: 197500,
      startsOn: new Date("2026-06-01"),
      endsOn: activeLeaseEnd("2027-05-31"),
      status: "active",
      rentSchedule: {
        ...rentScheduleOptions,
        receipts: { "2026-08-01": { amountCents: 165000, method: "other", date: "2026-08-03" } },
      },
    }),
    upsertLease(organization.id, defaultInvoiceCharge.id, {
      propertyId: mariner.id,
      tenantIds: [secondTenant.id],
      unitId: getUnitId(mariner.id, "2A"),
      monthlyRentCents: 216000,
      startsOn: new Date("2025-10-01"),
      endsOn: new Date("2026-09-15"),
      status: "active",
      rentSchedule: {
        ...rentScheduleOptions,
        receipts: { "2026-08-01": { amountCents: 133500, method: "other", date: "2026-08-02" } },
      },
    }),
    upsertLease(organization.id, defaultInvoiceCharge.id, {
      propertyId: juniper.id,
      tenantIds: [thirdTenant.id],
      unitId: getUnitId(juniper.id, "7C"),
      monthlyRentCents: 239500,
      startsOn: new Date("2025-09-01"),
      endsOn: new Date("2026-08-20"),
      status: "notice",
      rentSchedule: {
        ...rentScheduleOptions,
        receipts: { "2026-08-01": { amountCents: 114500, method: "check", date: "2026-08-04" } },
      },
    }),
    upsertLease(organization.id, defaultInvoiceCharge.id, {
      propertyId: mariner.id,
      tenantIds: [pastTenant.id],
      unitId: getUnitId(mariner.id, "5C"),
      monthlyRentCents: 189500,
      startsOn: new Date("2024-03-01"),
      endsOn: new Date("2025-02-28"),
      status: "ended",
    }),
    upsertLease(organization.id, defaultInvoiceCharge.id, {
      propertyId: hawthorne.id,
      tenantIds: [archivedTenant.id],
      unitId: getUnitId(hawthorne.id, "11D"),
      monthlyRentCents: 176500,
      startsOn: new Date("2023-06-01"),
      endsOn: new Date("2024-05-31"),
      status: "ended",
    }),
  ]);

  await Promise.all([
    seedUnitsForProperty(hawthorne, ["4B", "8A", "11D"]),
    seedUnitsForProperty(mariner, ["2A", "5C", "3B"]),
    seedUnitsForProperty(juniper, ["7C"]),
  ]);

  await Promise.all([
    prisma.landlord.upsert({
      where: {
        organizationId_email: { organizationId: organization.id, email: "avery.mitchell@hawthorneflats.example" },
      },
      update: { firstName: "Avery", lastName: "Mitchell", phone: "615-555-0194" },
      create: {
        organizationId: organization.id,
        firstName: "Avery",
        lastName: "Mitchell",
        email: "avery.mitchell@hawthorneflats.example",
        phone: "615-555-0194",
      },
    }),
    prisma.landlord.upsert({
      where: { organizationId_email: { organizationId: organization.id, email: "jordan.reyes@marinercourt.example" } },
      update: { firstName: "Jordan", lastName: "Reyes", phone: "843-555-0127" },
      create: {
        organizationId: organization.id,
        firstName: "Jordan",
        lastName: "Reyes",
        email: "jordan.reyes@marinercourt.example",
        phone: "843-555-0127",
      },
    }),
    prisma.landlord.upsert({
      where: { organizationId_email: { organizationId: organization.id, email: "priya.shah@juniperrow.example" } },
      update: { firstName: "Priya", lastName: "Shah", phone: "512-555-0169" },
      create: {
        organizationId: organization.id,
        firstName: "Priya",
        lastName: "Shah",
        email: "priya.shah@juniperrow.example",
        phone: "512-555-0169",
      },
    }),
  ]);

  const maintenanceCategories = await prisma.maintenanceCategory.findMany({
    where: { organizationId: organization.id, label: { in: ["Plumbing", "Electrical"] } },
    select: { id: true, label: true },
  });
  const categoryIds = new Map(maintenanceCategories.map(({ label, id }) => [label, id]));
  const tickets = [
    {
      propertyId: hawthorne.id,
      unitId: mayaUnitId,
      unitLabel: "4B",
      requestedByType: "tenant",
      requestedByTenantId: tenant.id,
      categoryId: categoryIds.get("Plumbing"),
      title: "Kitchen faucet drips",
      description: "The kitchen faucet drips after the handle is fully closed.",
      status: "new",
      priority: "medium",
      consentToEnter: true,
      openedOn: new Date("2026-12-29"),
      dueOn: new Date("2027-01-05"),
    },
    {
      propertyId: hawthorne.id,
      unitId: mayaUnitId,
      unitLabel: "4B",
      requestedByType: "tenant",
      requestedByTenantId: tenant.id,
      categoryId: categoryIds.get("Electrical"),
      title: "Hallway light flickers",
      description: "The ceiling light in the unit hallway flickers while it is on.",
      status: "in_progress",
      priority: "medium",
      openedOn: new Date("2026-12-27"),
      dueOn: new Date("2027-01-04"),
    },
    {
      propertyId: hawthorne.id,
      unitLabel: null,
      title: "Replace lobby entry sensor",
      description: "Intermittent access sensor failure reported by residents.",
      status: "in_progress",
      priority: "medium",
      openedOn: new Date("2026-07-08"),
      dueOn: new Date("2026-07-24"),
    },
    {
      propertyId: mariner.id,
      unitLabel: "2A",
      title: "Unit 2A water heater inspection",
      description: "Tenant reports inconsistent hot water.",
      status: "new",
      priority: "high",
      openedOn: new Date("2026-07-16"),
      dueOn: new Date("2026-07-21"),
    },
    {
      propertyId: juniper.id,
      unitLabel: null,
      title: "Common area lighting replacement",
      description: "Replace fixtures near rear stairwell.",
      status: "pending",
      priority: "urgent",
      openedOn: new Date("2026-07-12"),
      dueOn: new Date("2026-07-20"),
    },
  ];

  for (const { unitId, ...ticket } of tickets) {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.maintenanceTicket.findFirst({
        where: {
          organizationId: organization.id,
          propertyId: ticket.propertyId,
          title: ticket.title,
          ...(ticket.requestedByTenantId !== undefined && {
            requestedByTenantId: ticket.requestedByTenantId,
            openedOn: ticket.openedOn,
          }),
        },
      });
      const { id: ticketId } = existing
        ? await tx.maintenanceTicket.update({ where: { id: existing.id }, data: ticket })
        : await tx.maintenanceTicket.create({ data: { ...ticket, organizationId: organization.id } });
      if (unitId !== undefined) {
        await tx.maintenanceTicketUnit.upsert({
          where: { ticketId_unitId: { ticketId, unitId } },
          create: { ticketId, unitId },
          update: {},
        });
      }
    });
  }

  const applications = [
    {
      propertyId: hawthorne.id,
      statusLabel: "For Review",
      annualIncomeCents: 7800000,
      submittedOn: new Date("2026-08-10T09:00:00.000Z"),
      requestedMoveInDate: new Date("2026-09-01"),
      applicant: {
        firstName: "Devon",
        lastName: "Kingsley",
        email: "devon.kingsley@example.com",
        phone: "615-555-0142",
        addressLine1: "412 Willow Street",
        city: "Nashville",
        region: "TN",
        postalCode: "37203",
      },
    },
    {
      propertyId: hawthorne.id,
      statusLabel: "Approved",
      annualIncomeCents: 9200000,
      submittedOn: new Date("2026-07-28T10:15:00.000Z"),
      requestedMoveInDate: new Date("2026-08-15"),
      applicant: {
        firstName: "Marisol",
        lastName: "Ibarra",
        email: "marisol.ibarra@example.com",
        phone: "615-555-0198",
        addressLine1: "89 Cedar Lane",
        city: "Nashville",
        region: "TN",
        postalCode: "37206",
      },
    },
    {
      propertyId: mariner.id,
      statusLabel: "Pending",
      annualIncomeCents: 6600000,
      submittedOn: new Date("2026-08-02T14:30:00.000Z"),
      requestedMoveInDate: new Date("2026-09-15"),
      applicant: {
        firstName: "Theo",
        lastName: "Whitfield",
        email: "theo.whitfield@example.com",
        phone: "843-555-0163",
        addressLine1: "27 Harbor Row",
        city: "Charleston",
        region: "SC",
        postalCode: "29401",
      },
    },
    {
      propertyId: mariner.id,
      statusLabel: "Lease Created",
      annualIncomeCents: 8400000,
      submittedOn: new Date("2026-07-12T11:00:00.000Z"),
      requestedMoveInDate: new Date("2026-08-01"),
      applicant: {
        firstName: "Priya",
        lastName: "Anand",
        email: "priya.anand@example.com",
        phone: "843-555-0111",
        addressLine1: "150 Battery Street",
        city: "Charleston",
        region: "SC",
        postalCode: "29403",
      },
    },
    {
      propertyId: juniper.id,
      statusLabel: "Rejected",
      annualIncomeCents: 4800000,
      submittedOn: new Date("2026-08-05T13:45:00.000Z"),
      requestedMoveInDate: new Date("2026-08-20"),
      applicant: {
        firstName: "Grant",
        lastName: "Osei",
        email: "grant.osei@example.com",
        phone: "512-555-0176",
        addressLine1: "76 Congress Ave",
        city: "Austin",
        region: "TX",
        postalCode: "78701",
      },
    },
    {
      propertyId: juniper.id,
      statusLabel: "Expired",
      annualIncomeCents: 7100000,
      submittedOn: new Date("2026-06-18T08:30:00.000Z"),
      requestedMoveInDate: new Date("2026-07-01"),
      applicant: {
        firstName: "Lena",
        lastName: "Vogel",
        email: "lena.vogel@example.com",
        phone: "512-555-0159",
        addressLine1: "230 South Lamar",
        city: "Austin",
        region: "TX",
        postalCode: "78704",
      },
    },
  ];

  for (const application of applications) {
    const existing = await prisma.application.findFirst({
      where: {
        organizationId: organization.id,
        propertyId: application.propertyId,
        submittedOn: application.submittedOn,
      },
    });
    const applicant = existing
      ? await prisma.applicant.update({ where: { id: existing.applicantId }, data: application.applicant })
      : await prisma.applicant.create({ data: { organizationId: organization.id, ...application.applicant } });
    const status = applicationStatusByLabel[application.statusLabel];

    if (existing) {
      await prisma.application.update({
        where: { id: existing.id },
        data: {
          statusId: status.id,
          annualIncomeCents: application.annualIncomeCents,
          submittedOn: application.submittedOn,
          requestedMoveInDate: application.requestedMoveInDate,
        },
      });
    } else {
      await prisma.application.create({
        data: {
          organizationId: organization.id,
          propertyId: application.propertyId,
          applicantId: applicant.id,
          statusId: status.id,
          annualIncomeCents: application.annualIncomeCents,
          submittedOn: application.submittedOn,
          requestedMoveInDate: application.requestedMoveInDate,
        },
      });
    }
  }
}

main()
  .then(async () => {
    const seedDemoData = process.argv.includes("--demo") || process.env.SEED_DEMO_DATA === "true";
    if (seedDemoData) {
      console.log("Seeded Parcelis bootstrap and demo data.");
    } else {
      console.log("Seeded Parcelis bootstrap data.");
    }
    await prisma.$disconnect();
  })
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
