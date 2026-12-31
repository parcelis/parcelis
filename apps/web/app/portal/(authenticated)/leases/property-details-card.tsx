import { Card, CardContent, CardHeader } from "@parcelis/ui";
import { Building2, House, Mail, Phone, Users } from "lucide-react";
import Image from "next/image";
import type { TenantPortalLease } from "../tenant-details";

export function PropertyDetailsCard({ lease: { property, unit, coTenants } }: { lease: TenantPortalLease }) {
  const locality = property && [property.region, property.postalCode].filter(Boolean).join(" ");
  const address =
    property &&
    [property.line1, property.line2, [property.city, locality].filter(Boolean).join(", ")].filter(Boolean).join(", ");

  return (
    <Card aria-labelledby="lease-property-title" className="min-w-0 flex-1">
      <CardHeader className="flex min-h-16 items-center">
        <h2 className="flex items-center gap-2 font-semibold text-parcelis-charcoal" id="lease-property-title">
          <House aria-hidden="true" className="size-5 shrink-0 text-parcelis-green" />
          Property Details
        </h2>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {property ? (
          <>
            <div className="flex items-center gap-3">
              {property.imageUrl ? (
                <Image
                  alt=""
                  className="size-14 shrink-0 rounded-md object-cover"
                  height={56}
                  src={property.imageUrl}
                  unoptimized
                  width={56}
                />
              ) : (
                <div className="flex size-14 shrink-0 items-center justify-center rounded-md bg-parcelis-porcelain text-parcelis-green">
                  <Building2 aria-hidden="true" className="size-6" />
                </div>
              )}
              <div className="min-w-0 break-words">
                <p className="font-semibold text-parcelis-charcoal">{property.name}</p>
                {unit?.name && <p className="text-sm text-parcelis-gray">Unit {unit.name}</p>}
                <p className="text-sm text-parcelis-gray">{address}</p>
              </div>
            </div>
            {(property.contactName || property.contactEmail || property.contactPhone) && (
              <div className="flex flex-col gap-1 border-t border-parcelis-border pt-3">
                <h3 className="text-sm font-semibold text-parcelis-charcoal">Property contact</h3>
                {property.contactName && (
                  <p className="break-words text-sm text-parcelis-gray">{property.contactName}</p>
                )}
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {property.contactPhone && (
                    <a
                      className="flex items-center gap-2 text-sm text-parcelis-gray hover:text-parcelis-green"
                      href={`tel:${property.contactPhone}`}
                    >
                      <Phone aria-hidden="true" className="size-4 shrink-0" />
                      {property.contactPhone}
                    </a>
                  )}
                  {property.contactEmail && (
                    <a
                      className="flex min-w-0 items-center gap-2 text-sm text-parcelis-gray hover:text-parcelis-green"
                      href={`mailto:${property.contactEmail}`}
                    >
                      <Mail aria-hidden="true" className="size-4 shrink-0" />
                      <span className="min-w-0 break-words">{property.contactEmail}</span>
                    </a>
                  )}
                </div>
              </div>
            )}
            {coTenants.length > 0 && (
              <div className="flex flex-col gap-1 border-t border-parcelis-border pt-3">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-parcelis-charcoal">
                  <Users aria-hidden="true" className="size-4 shrink-0 text-parcelis-green" />
                  Co-tenants
                </h3>
                <ul className="flex flex-col gap-1 text-sm text-parcelis-gray">
                  {coTenants.map((name, index) => (
                    <li key={index} className="break-words">
                      {name}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-parcelis-gray">Property details are unavailable for this lease.</p>
        )}
      </CardContent>
    </Card>
  );
}
