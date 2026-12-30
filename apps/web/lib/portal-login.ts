export function getPortalLoginDestination(nextPath: string | null) {
  if (!nextPath?.startsWith("/") || nextPath.startsWith("//") || nextPath.includes("\\")) {
    return "/portal";
  }

  const base = "https://parcelis.invalid";
  try {
    const { origin, pathname, search } = new URL(nextPath, base);
    const isPortalPath = pathname === "/portal" || pathname.startsWith("/portal/");
    const isLoginPath = pathname === "/portal/login" || pathname.startsWith("/portal/login/");
    return origin === base && isPortalPath && !isLoginPath ? `${pathname}${search}` : "/portal";
  } catch {
    return "/portal";
  }
}
