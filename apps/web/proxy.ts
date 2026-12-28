import { getToken } from "next-auth/jwt";
import { NextResponse, type NextRequest } from "next/server";
import { isDisabledPortalPath } from "./lib/portal-feature-flag";

const organizationCookieName = "parcelis-organization-slug";
function redirectToLogin(request: NextRequest, loginPath = "/login", defaultDestination?: string) {
  const loginUrl = new URL(loginPath, request.url);
  const destination = `${request.nextUrl.pathname}${request.nextUrl.search}`;
  if (destination !== defaultDestination) loginUrl.searchParams.set("next", destination);
  return NextResponse.redirect(loginUrl);
}

async function hasOrganizationAccess(request: NextRequest, slug: string) {
  const cookie = request.headers.get("cookie");
  if (!cookie) return false;
  try {
    const apiUrl = process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:40010";
    const response = await fetch(`${apiUrl}/trpc/organizations.active?input=${encodeURIComponent('{"json":null}')}`, {
      headers: { cookie, "x-parcelis-organization-slug": slug },
      cache: "no-store",
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function readToken(request: NextRequest) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret?.trim()) return null;
  return getToken({ req: request, secret });
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isDisabledPortalPath(pathname, process.env)) {
    return NextResponse.rewrite(new URL("/_not-found", request.url));
  }
  if (pathname.startsWith("/admin/jobs/") && pathname !== "/admin/jobs/") {
    return NextResponse.next();
  }
  if (/^\/o\/[^/]+\/portal(?:\/|$)/.test(pathname)) {
    return NextResponse.redirect(new URL("/portal", request.url));
  }
  if (pathname === "/portal" || pathname.startsWith("/portal/")) {
    if (pathname === "/portal/login" || pathname === "/portal/login/") return NextResponse.next();
    const token = await readToken(request);
    if (token?.kind === "tenant") return NextResponse.next();
    return redirectToLogin(request, "/portal/login", "/portal");
  }
  const token = await readToken(request);
  if (!token || (token.kind !== undefined && token.kind !== "staff")) return redirectToLogin(request);

  if (request.headers.get("x-parcelis-internal-rewrite") === "1") return NextResponse.next();

  if (pathname === "/admin/jobs" || pathname === "/admin/jobs/") {
    if (request.nextUrl.searchParams.get("embedded") !== "1") {
      return NextResponse.redirect(new URL("/settings/jobs", request.url));
    }
    return NextResponse.next();
  }

  if (pathname.startsWith("/o/")) {
    const [, , slug, ...path] = pathname.split("/");
    if (!slug) return NextResponse.redirect(new URL("/", request.url));
    if (!(await hasOrganizationAccess(request, slug))) {
      const response = NextResponse.redirect(new URL("/", request.url));
      response.cookies.delete(organizationCookieName);
      return response;
    }

    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-parcelis-internal-rewrite", "1");
    const rewriteUrl = new URL(`/${path.join("/")}`, request.url);
    rewriteUrl.search = request.nextUrl.search;
    const response = NextResponse.rewrite(rewriteUrl, {
      request: { headers: requestHeaders },
    });
    response.cookies.set(organizationCookieName, slug, { path: "/", sameSite: "lax" });
    return response;
  }

  const organizationSlug = request.cookies.get(organizationCookieName)?.value;
  if (organizationSlug) {
    if (!(await hasOrganizationAccess(request, organizationSlug))) {
      const response = NextResponse.next();
      response.cookies.delete(organizationCookieName);
      return response;
    }
    const redirectUrl = new URL(`/o/${organizationSlug}${pathname === "/" ? "" : pathname}`, request.url);
    redirectUrl.search = request.nextUrl.search;
    return NextResponse.redirect(redirectUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/",
    "/applications/:path*",
    "/admin/jobs/:path*",
    "/o/:path*",
    "/portal/:path*",
    "/income/:path*",
    "/maintenance/:path*",
    "/properties/:path*",
    "/settings/:path*",
    "/tenants/:path*",
  ],
};
