import { getFeatureFlags } from "@parcelis/schemas";

export function isDisabledPortalPath(pathname: string, env: Record<string, string | undefined>) {
  const isPortal = /^\/(?:o\/[^/]+\/)?portal(?:\/|$)/.test(pathname);
  return isPortal && !getFeatureFlags(env).portal;
}
