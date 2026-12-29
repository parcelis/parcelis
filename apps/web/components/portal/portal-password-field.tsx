"use client";

import { PasswordInput } from "@parcelis/ui";
import { LockKeyhole } from "lucide-react";

export function PortalPasswordField({
  isNewPassword = false,
  className = "flex flex-col gap-2",
}: {
  isNewPassword?: boolean;
  className?: string;
}) {
  return (
    <div className={className}>
      <label htmlFor="password" className="block text-sm font-semibold">
        {isNewPassword ? "Create a password" : "Password"}
      </label>
      <div className="relative">
        <LockKeyhole
          aria-hidden="true"
          className="pointer-events-none absolute left-3.5 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-parcelis-gray"
        />
        <PasswordInput
          id="password"
          name="password"
          autoComplete={isNewPassword ? "new-password" : "current-password"}
          className="h-12 pl-11 pr-12 text-[.94rem]"
          placeholder={isNewPassword ? "Create a new password" : "Enter your password"}
          minLength={isNewPassword ? 12 : undefined}
          maxLength={1024}
          required
        />
      </div>
    </div>
  );
}
