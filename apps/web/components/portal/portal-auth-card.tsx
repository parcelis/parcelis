import type { ReactNode } from "react";
import { House, MailCheck, Wrench } from "lucide-react";
import { SignInCard, SignInLayout } from "../sign-in-layout";

const tenantBenefits = [
  {
    icon: MailCheck,
    title: "Access your portal",
    description: "Sign in with your existing account, or open your property manager’s invitation to get started.",
  },
  {
    icon: House,
    title: "View your rental profiles",
    description: "See the rental profiles your property managers have linked to your account.",
  },
  {
    icon: Wrench,
    title: "Submit maintenance requests",
    description: "Send repair requests to your property manager and track their status in the portal.",
  },
];

export function PortalAuthCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <SignInLayout
      benefits={tenantBenefits}
      description="Your Rental, in one place"
      heading={
        <>
          Tenant <span className="text-parcelis-green">Portal</span>
        </>
      }
    >
      <SignInCard titleId="portal-auth-title">
        <div className="text-center">
          <h2 id="portal-auth-title" className="m-0 text-2xl font-semibold tracking-[-0.035em]">
            {title}
          </h2>
          {description ? <p className="mb-9 mt-2 text-sm text-parcelis-gray">{description}</p> : null}
        </div>
        {description ? children : <div className="mt-6 flex flex-col gap-4">{children}</div>}
      </SignInCard>
    </SignInLayout>
  );
}
