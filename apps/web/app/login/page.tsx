"use client";

import Image from "next/image";
import { signIn, signOut } from "next-auth/react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Layers3, LockKeyhole, LockOpen, Mail, UsersRound } from "lucide-react";
import * as React from "react";
import { flushSync } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { Button, Input, RadioGroup, RadioGroupItem } from "@parcelis/ui";
import { authenticationUnavailableMessage, setupModeSchema, type SetupMode } from "@parcelis/schemas";
import { apiClient, queryKeys } from "../../components/api-client";
import { ThemeSelector } from "../../components/theme-selector";
import { TrpcProvider } from "../../components/trpc-provider";
import { hasPendingDemoReady, markDemoReadyPending, showPendingDemoReady } from "../../lib/demo-ready";

const benefits = [
  { icon: LockOpen, title: "Open Source", description: "Built transparently. Owned by the community." },
  {
    icon: Layers3,
    title: "All-in-One Platform",
    description: "Manage properties, tenants, leases, payments, and more in one place.",
  },
  {
    icon: UsersRound,
    title: "Built for Everyone",
    description: "Whether you manage one unit or hundreds, Parcelis scales with you.",
  },
];

const verificationDestinationKey = "parcelis-verification-destination";
const demoLoginEmail = process.env.NEXT_PUBLIC_DEMO_LOGIN_EMAIL?.trim();
const demoLoginPassword = process.env.NEXT_PUBLIC_DEMO_LOGIN_PASSWORD;

function getVerificationDestination() {
  try {
    return window.localStorage.getItem(verificationDestinationKey);
  } catch {
    return null;
  }
}

function setVerificationDestination(destination: string) {
  try {
    window.localStorage.setItem(verificationDestinationKey, destination);
  } catch {
    return;
  }
}

function clearVerificationDestination() {
  try {
    window.localStorage.removeItem(verificationDestinationKey);
  } catch {
    return;
  }
}

type LoginMode = "sign-in" | "register" | "forgot-password" | "reset-password" | "verify-email";
type RegisterStep = "welcome" | "account";

function LoginForm() {
  const [showPassword, setShowPassword] = React.useState(false);
  const [loginMode, setLoginMode] = React.useState<LoginMode>("sign-in");
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [isLoadingApp, setIsLoadingApp] = React.useState(false);
  const [isPasswordResetRequested, setIsPasswordResetRequested] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [passwordConfirmationError, setPasswordConfirmationError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [resetToken, setResetToken] = React.useState<string | null>(null);
  const [isEmailVerified, setIsEmailVerified] = React.useState(false);
  const [pendingVerificationEmail, setPendingVerificationEmail] = React.useState<string | null>(null);
  const [destination, setDestination] = React.useState("/");
  const [setupMode, setSetupMode] = React.useState<SetupMode>("fresh");
  const [registerStep, setRegisterStep] = React.useState<RegisterStep>("welcome");
  const router = useRouter();
  const passwordConfirmationErrorId = React.useId();
  const verificationAttempted = React.useRef(false);
  const verificationRequestActive = React.useRef(false);

  React.useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.has("error")) {
      setError(authenticationUnavailableMessage);
    }
    if (searchParams.get("reason") === "session-ended") {
      setNotice("Please sign in to continue.");
    }
    const nextPath = searchParams.get("next");
    if (nextPath?.startsWith("/") && !nextPath.startsWith("//") && !nextPath.includes("\\")) {
      setDestination(nextPath);
    }

    const mode = searchParams.get("mode");
    if (mode === "reset") {
      const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
      setLoginMode("reset-password");
      setResetToken((current) => token ?? current);
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }
    if (mode === "verify") {
      const storedDestination = getVerificationDestination();
      if (
        !(nextPath?.startsWith("/") && !nextPath.startsWith("//") && !nextPath.includes("\\")) &&
        storedDestination?.startsWith("/") &&
        !storedDestination.startsWith("//") &&
        !storedDestination.includes("\\")
      ) {
        setDestination(storedDestination);
      }
      const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
      setLoginMode("verify-email");
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
      if (verificationAttempted.current) return;
      if (!token) {
        setError("This email verification link is invalid or has expired.");
        return;
      }
      verificationAttempted.current = true;
      verificationRequestActive.current = true;
      setIsSubmitting(true);
      void apiClient.auth.verifyEmail
        .mutate({ token })
        .then(() => {
          if (!verificationRequestActive.current) return;
          const verifiedParams = new URLSearchParams(window.location.search);
          verifiedParams.delete("mode");
          const query = verifiedParams.toString();
          window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
          setIsEmailVerified(true);
        })
        .catch((cause: unknown) => {
          if (!verificationRequestActive.current) return;
          setError(cause instanceof Error ? cause.message : "Unable to verify your email. Please try again.");
        })
        .finally(() => {
          if (verificationRequestActive.current) setIsSubmitting(false);
        });
    }
  }, []);

  const isRegistering = loginMode === "register";
  const isSignIn = loginMode === "sign-in";
  const isForgotPassword = loginMode === "forgot-password";
  const isResetPassword = loginMode === "reset-password";
  const isVerifyingEmail = loginMode === "verify-email";
  const queryClient = useQueryClient();
  const setupStatus = useQuery({
    enabled: isSignIn,
    queryKey: queryKeys.auth.setupStatus,
    queryFn: () => apiClient.auth.setupStatus.query(),
    retry: false,
  });

  function selectLoginMode(mode: LoginMode) {
    setLoginMode(mode);
    setRegisterStep(mode === "register" ? "welcome" : "account");
    setError(null);
    setPasswordConfirmationError(null);
    setNotice(null);
    setIsPasswordResetRequested(false);
    setIsEmailVerified(false);
    setPendingVerificationEmail(null);
    setShowPassword(false);
  }

  function returnToSignIn() {
    verificationRequestActive.current = false;
    selectLoginMode("sign-in");
    setResetToken(null);
    router.replace("/login");
  }

  async function resendVerificationEmail() {
    if (!pendingVerificationEmail) return;
    setError(null);
    setIsSubmitting(true);
    try {
      await apiClient.auth.requestEmailVerification.mutate({ email: pendingVerificationEmail });
      setLoginMode("sign-in");
      setNotice("If your account needs verification, a new link will arrive shortly.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to send a verification email. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const email = String(formData.get("email") ?? "");

    setError(null);
    setPasswordConfirmationError(null);
    if (isResetPassword) {
      const password = String(formData.get("password") ?? "");
      const reenterPassword = String(formData.get("reenterPassword") ?? "");
      if (password !== reenterPassword) {
        setPasswordConfirmationError("New passwords do not match.");
        return;
      }
    }
    setIsSubmitting(true);
    try {
      if (isForgotPassword) {
        await apiClient.auth.requestPasswordReset.mutate({ email });
        setIsPasswordResetRequested(true);
        return;
      }

      if (isResetPassword) {
        if (!resetToken) throw new Error("This password reset link is invalid or has expired.");
        await apiClient.auth.resetPassword.mutate({
          password: String(formData.get("password") ?? ""),
          reenterPassword: String(formData.get("reenterPassword") ?? ""),
          token: resetToken,
        });
        await signOut({ redirect: false }).catch(() => null);
        selectLoginMode("sign-in");
        setResetToken(null);
        setNotice("Your password has been reset. Sign in with your new password.");
        router.replace("/login");
        return;
      }

      const input = { email, password: String(formData.get("password") ?? "") };
      if (isRegistering) {
        const { user } = await apiClient.auth.register.mutate({ ...input, setupMode });
        queryClient.setQueryData(queryKeys.auth.setupStatus, { available: false });
        setVerificationDestination(destination);
        if (setupMode === "demo") markDemoReadyPending(user.id);
        selectLoginMode("sign-in");
        setNotice(
          setupMode === "demo"
            ? "Demo setup is ready. Check your email for a link to verify your account."
            : "Fresh setup is ready. Check your email for a link to verify your account.",
        );
        return;
      }
      const providers = await fetch("/api/auth/providers", { cache: "no-store" }).catch(() => {
        throw new Error(authenticationUnavailableMessage);
      });
      if (!providers.ok) throw new Error(authenticationUnavailableMessage);
      const result = await signIn("credentials", { ...input, redirect: false, callbackUrl: destination });
      if (!result || result.error || !result.ok) {
        throw new Error(result?.error ?? "Unable to sign in. Please try again.");
      }
      const account = hasPendingDemoReady() ? await apiClient.auth.me.query().catch(() => null) : null;
      const showDemoReady = account && showPendingDemoReady(account.user.id);
      clearVerificationDestination();
      flushSync(() => setIsLoadingApp(true));
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await new Promise<void>((resolve) => window.setTimeout(resolve, 5000));
      router.replace(showDemoReady ? "/setup/demo-ready" : destination);
      router.refresh();
    } catch (cause) {
      setIsLoadingApp(false);
      if (isRegistering && cause instanceof TRPCClientError && cause.data?.code === "CONFLICT") {
        queryClient.setQueryData(queryKeys.auth.setupStatus, { available: false });
        selectLoginMode("sign-in");
      }
      if (
        isRegistering &&
        cause instanceof Error &&
        cause.message === "Your account was created, but we could not send a verification email. Please resend it."
      ) {
        setPendingVerificationEmail(email);
      }
      if (cause instanceof Error && cause.message === "Please verify your email before signing in.") {
        setPendingVerificationEmail(email);
      }
      setError(cause instanceof Error ? cause.message : "Unable to sign in. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <main className="relative min-h-[100dvh] overflow-hidden bg-parcelis-porcelain text-parcelis-charcoal dark:bg-[#071b2f] dark:text-white">
      <div className="absolute inset-0 bg-[url('/brand/parcelis-light-background.svg')] bg-cover bg-center dark:bg-[url('/brand/parcelis-dark-background.svg')]" />
      <div className="absolute inset-0 bg-gradient-to-r from-white/80 via-white/55 to-white/30 dark:from-[#041220]/80 dark:via-[#041220]/55 dark:to-[#041220]/30" />
      <div className="relative mx-auto flex min-h-[100dvh] w-full max-w-[100rem] flex-col px-6 py-4 sm:px-10 lg:px-12">
        <header className="flex shrink-0 items-center justify-end lg:justify-between">
          <Image
            alt="Parcelis"
            className="hidden h-auto w-56 lg:block dark:hidden"
            height={2500}
            src="/brand/parcelis-fullmark-light.svg"
            width={9792}
          />
          <Image
            alt="Parcelis"
            className="hidden h-auto w-56 lg:dark:block"
            height={2500}
            src="/brand/parcelis-fullmark-dark.svg"
            width={9792}
          />
          <ThemeSelector />
        </header>

        <div className="flex flex-1 items-center justify-between gap-8 lg:gap-[7vw]">
          <section className="hidden max-w-xl flex-1 pb-12 lg:block" aria-labelledby="login-page-title">
            <h1
              id="login-page-title"
              className="m-0 text-[clamp(2.4rem,4.2vw,3.7rem)] font-bold leading-[1.04] tracking-[-0.055em]"
            >
              Open-source{" "}
              <span className="block whitespace-nowrap text-[clamp(2.4rem,4.2vw,3.7rem)] text-parcelis-green">
                property management.
              </span>
            </h1>
            <p className="mt-6 max-w-lg text-lg leading-relaxed text-parcelis-charcoal/90 dark:text-white/95">
              Parcelis is the modern, open-source platform for property management.
            </p>
            <ul className="mt-14 flex list-none flex-col gap-6 p-0">
              {benefits.map(({ icon: Icon, title, description }) => (
                <li key={title} className="flex items-start gap-4">
                  <Icon aria-hidden="true" className="h-8 w-8 shrink-0 stroke-parcelis-green stroke-[1.6]" />
                  <div>
                    <h2 className="m-0 text-base font-semibold">{title}</h2>
                    <p className="mt-1 text-sm leading-relaxed text-parcelis-gray dark:text-white/80">{description}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section
            className="w-full max-w-[33rem] flex-[0_1_33rem] rounded-xl border border-white/55 bg-white/[.98] p-6 text-parcelis-charcoal shadow-2xl dark:border-parcelis-border dark:bg-parcelis-slate dark:text-parcelis-porcelain"
            aria-labelledby="sign-in-title"
          >
            <Image
              alt="Parcelis"
              className="mx-auto mb-6 h-auto w-full max-w-[12rem] dark:hidden"
              height={2500}
              src="/brand/parcelis-fullmark-light.svg"
              width={9792}
            />
            <Image
              alt="Parcelis"
              className="mx-auto mb-6 hidden h-auto w-full max-w-[12rem] dark:block"
              height={2500}
              src="/brand/parcelis-fullmark-dark.svg"
              width={9792}
            />
            <div className="text-center">
              <h2 id="sign-in-title" className="m-0 text-2xl font-semibold tracking-[-0.035em]">
                {isForgotPassword
                  ? "Reset your password"
                  : isResetPassword
                    ? "Choose a new password"
                    : isVerifyingEmail
                      ? isEmailVerified
                        ? "Email verified"
                        : "Verifying your email"
                      : isRegistering && registerStep === "welcome"
                        ? "Welcome to Parcelis"
                        : isRegistering
                          ? "Create your administrator account"
                          : "Welcome back"}
              </h2>
              <p className="mb-9 mt-2 text-sm text-parcelis-gray">
                {isForgotPassword
                  ? "Enter your email and we’ll send a reset link."
                  : isResetPassword
                    ? "Use a strong password with at least 12 characters."
                    : isVerifyingEmail
                      ? isEmailVerified
                        ? "Your account is active. You can now sign in."
                        : "Please wait while we verify your email address."
                      : isRegistering && registerStep === "welcome"
                        ? "Choose how you want to start, then continue to account creation."
                        : isRegistering
                          ? "This account will manage your Parcelis installation."
                          : "Sign in to access your account"}
              </p>
            </div>
            {notice ? (
              <p className="mb-6 text-center text-sm text-parcelis-green" role="status">
                {notice}
              </p>
            ) : null}
            {isVerifyingEmail ? (
              <div className="text-center">
                {error ? (
                  <p className="m-0 text-sm leading-6 text-red-700 dark:text-red-300" role="alert">
                    {error}
                  </p>
                ) : isEmailVerified ? (
                  <Button className="mt-6 min-w-40" onClick={returnToSignIn} type="button">
                    Sign in
                  </Button>
                ) : (
                  <p className="m-0 text-sm leading-6 text-parcelis-gray" role="status">
                    Verifying your email address…
                  </p>
                )}
              </div>
            ) : isPasswordResetRequested ? (
              <div className="text-center">
                <p className="m-0 text-sm leading-6 text-parcelis-gray">
                  If an account matches that email address, a password reset link will arrive shortly.
                </p>
              </div>
            ) : isRegistering && registerStep === "welcome" ? (
              <div>
                <fieldset className="rounded-lg border border-parcelis-border/70 bg-white/55 p-3 dark:bg-parcelis-charcoal/35">
                  <legend className="px-1 text-sm font-semibold text-parcelis-charcoal dark:text-parcelis-porcelain">
                    Setup type
                  </legend>
                  <RadioGroup
                    className="gap-2"
                    onValueChange={(value) => {
                      const mode = setupModeSchema.safeParse(value);
                      if (mode.success) setSetupMode(mode.data);
                    }}
                    value={setupMode}
                  >
                    <label
                      className="flex cursor-pointer items-start gap-3 rounded-md border border-transparent p-2 transition hover:border-parcelis-border/80 hover:bg-white/70 dark:hover:border-parcelis-border dark:hover:bg-parcelis-charcoal/40"
                      htmlFor="setup-fresh"
                    >
                      <RadioGroupItem id="setup-fresh" value="fresh" />
                      <span className="flex flex-col">
                        <span className="text-sm font-medium text-parcelis-charcoal dark:text-parcelis-porcelain">
                          Fresh install
                        </span>
                        <span className="text-xs text-parcelis-gray">
                          Start with only required setup data (recommended).
                        </span>
                      </span>
                    </label>
                    <label
                      className="flex cursor-pointer items-start gap-3 rounded-md border border-transparent p-2 transition hover:border-parcelis-border/80 hover:bg-white/70 dark:hover:border-parcelis-border dark:hover:bg-parcelis-charcoal/40"
                      htmlFor="setup-demo"
                    >
                      <RadioGroupItem id="setup-demo" value="demo" />
                      <span className="flex flex-col">
                        <span className="text-sm font-medium text-parcelis-charcoal dark:text-parcelis-porcelain">
                          Demo install
                        </span>
                        <span className="text-xs text-parcelis-gray">
                          Create your account for evaluation with guided demo data setup next.
                        </span>
                      </span>
                    </label>
                  </RadioGroup>
                </fieldset>
                <Button
                  className="mt-6 w-full text-white"
                  onClick={() => setRegisterStep("account")}
                  size="lg"
                  type="button"
                >
                  Continue to account
                </Button>
              </div>
            ) : (
              <form onSubmit={handleSubmit}>
                {isSignIn && demoLoginEmail && demoLoginPassword ? (
                  <section
                    aria-labelledby="demo-login-title"
                    className="mb-6 rounded-xl border border-parcelis-green/25 bg-parcelis-green/5 px-4 py-3.5 dark:bg-parcelis-green/10"
                  >
                    <h3 id="demo-login-title" className="flex items-center gap-2 text-sm font-semibold">
                      <LockKeyhole aria-hidden="true" className="size-4 shrink-0 text-parcelis-green" />
                      Demo account
                    </h3>
                    <dl className="mt-3 divide-y divide-parcelis-green/20 border-t border-parcelis-green/20 text-sm">
                      <div className="flex items-baseline gap-3 py-2.5">
                        <dt className="w-20 shrink-0 font-medium">Email</dt>
                        <dd className="min-w-0 break-all font-mono text-xs">{demoLoginEmail}</dd>
                      </div>
                      <div className="flex items-baseline gap-3 pt-2.5">
                        <dt className="w-20 shrink-0 font-medium">Password</dt>
                        <dd className="min-w-0 break-all font-mono text-xs whitespace-pre-wrap">
                          {demoLoginPassword}
                        </dd>
                      </div>
                    </dl>
                  </section>
                ) : null}
                {!isResetPassword ? (
                  <>
                    {isRegistering ? (
                      <div className="mb-5 flex items-center justify-between rounded-lg border border-parcelis-border/70 bg-white/55 px-3 py-2 text-xs dark:bg-parcelis-charcoal/35">
                        <div className="flex flex-col">
                          <span className="font-semibold text-parcelis-charcoal dark:text-parcelis-porcelain">
                            {setupMode === "fresh" ? "Fresh install" : "Demo install"}
                          </span>
                          <span className="text-parcelis-gray">
                            {setupMode === "fresh"
                              ? "Required setup data only."
                              : "Guided demo data setup after account creation."}
                          </span>
                        </div>
                        <button
                          className="text-xs font-semibold text-parcelis-green-hover"
                          type="button"
                          onClick={() => setRegisterStep("welcome")}
                        >
                          Change
                        </button>
                      </div>
                    ) : null}
                    <label className="mb-2 block text-sm font-semibold" htmlFor="email">
                      Email address
                    </label>
                    <div className="relative">
                      <Mail
                        aria-hidden="true"
                        className="pointer-events-none absolute left-3.5 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-parcelis-gray"
                      />
                      <Input
                        autoComplete="email"
                        className="h-12 pl-11 text-[.94rem]"
                        id="email"
                        name="email"
                        placeholder="you@example.com"
                        required
                        type="email"
                      />
                    </div>
                  </>
                ) : null}
                {!isForgotPassword ? (
                  <>
                    <div className="mt-6">
                      <label className="mb-0 block text-sm font-semibold" htmlFor="password">
                        {isResetPassword ? "New password" : "Password"}
                      </label>
                    </div>
                    <div className="relative">
                      <LockKeyhole
                        aria-hidden="true"
                        className="pointer-events-none absolute left-3.5 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-parcelis-gray"
                      />
                      <Input
                        autoComplete={isRegistering || isResetPassword ? "new-password" : "current-password"}
                        className="h-12 pl-11 pr-12 text-[.94rem]"
                        id="password"
                        minLength={12}
                        name="password"
                        placeholder={isResetPassword ? "Create a new password" : "Enter your password"}
                        required
                        type={showPassword ? "text" : "password"}
                      />
                      <button
                        className="absolute right-0 top-0 flex h-full w-12 items-center justify-center border-0 bg-transparent text-parcelis-gray"
                        type="button"
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        onClick={() => setShowPassword((visible) => !visible)}
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    {isResetPassword ? (
                      <>
                        <label className="mb-2 mt-6 block text-sm font-semibold" htmlFor="reenterPassword">
                          Confirm new password
                        </label>
                        <Input
                          autoComplete="new-password"
                          className="h-12 text-[.94rem]"
                          id="reenterPassword"
                          aria-describedby={passwordConfirmationError ? passwordConfirmationErrorId : undefined}
                          aria-invalid={passwordConfirmationError ? true : undefined}
                          minLength={12}
                          name="reenterPassword"
                          onChange={() => setPasswordConfirmationError(null)}
                          placeholder="Re-enter your new password"
                          required
                          type={showPassword ? "text" : "password"}
                        />
                        {passwordConfirmationError ? (
                          <p
                            className="mt-2 text-sm text-red-700 dark:text-red-300"
                            id={passwordConfirmationErrorId}
                            role="alert"
                          >
                            {passwordConfirmationError}
                          </p>
                        ) : null}
                      </>
                    ) : null}
                  </>
                ) : null}
                {error ? (
                  <p className="mt-4 text-sm text-red-700 dark:text-red-300" role="alert">
                    {error}
                  </p>
                ) : null}
                {pendingVerificationEmail ? (
                  <button
                    className="mt-3 w-full text-center text-xs font-semibold text-parcelis-green-hover"
                    disabled={isSubmitting}
                    type="button"
                    onClick={() => void resendVerificationEmail()}
                  >
                    Resend verification email
                  </button>
                ) : null}
                <Button className="mt-6 w-full text-white" disabled={isSubmitting} size="lg" type="submit">
                  {isSubmitting
                    ? "Please wait…"
                    : isForgotPassword
                      ? "Send reset link"
                      : isResetPassword
                        ? "Reset password"
                        : isRegistering
                          ? "Create account"
                          : "Sign in"}
                </Button>
                {isSignIn ? (
                  <button
                    className="mt-4 w-full text-center text-xs font-semibold text-parcelis-green-hover"
                    type="button"
                    onClick={() => selectLoginMode("forgot-password")}
                  >
                    Forgot your password?
                  </button>
                ) : null}
              </form>
            )}
            {isForgotPassword || isResetPassword || isVerifyingEmail ? (
              <p className="mb-0 mt-10 text-center text-sm text-parcelis-gray">
                <button
                  className="text-xs font-semibold text-parcelis-green-hover"
                  disabled={isSubmitting}
                  type="button"
                  onClick={returnToSignIn}
                >
                  Back to sign in
                </button>
              </p>
            ) : isRegistering || (isSignIn && setupStatus.data?.available) ? (
              <p className="mb-0 mt-10 text-center text-sm text-parcelis-gray">
                {isRegistering ? "Already have an account?" : "Setting up Parcelis?"}{" "}
                <button
                  className="text-xs font-semibold text-parcelis-green-hover"
                  type="button"
                  onClick={() => selectLoginMode(isRegistering ? "sign-in" : "register")}
                >
                  {isRegistering ? "Sign in" : "Set up Parcelis"}
                </button>
              </p>
            ) : isSignIn && setupStatus.isError ? (
              <p className="mb-0 mt-10 text-center text-sm text-parcelis-gray">
                Couldn’t check setup availability.{" "}
                <button
                  className="text-xs font-semibold text-parcelis-green-hover"
                  disabled={setupStatus.isFetching}
                  type="button"
                  onClick={() => void setupStatus.refetch()}
                >
                  Retry
                </button>
              </p>
            ) : null}
          </section>
        </div>
        <footer className="mt-4 w-full max-w-[33rem] self-end text-center text-xs text-parcelis-gray dark:text-white/70">
          © 2026 <span className="text-parcelis-green">Parcelis.</span> Open source. Open future.
        </footer>
      </div>
      {isLoadingApp ? (
        <div
          aria-busy="true"
          aria-live="polite"
          className="fixed inset-0 z-50 grid place-items-center overflow-hidden bg-parcelis-porcelain text-parcelis-charcoal dark:bg-[#071b2f] dark:text-white"
          role="status"
        >
          <div className="absolute inset-0 bg-[url('/brand/parcelis-light-background.svg')] bg-cover bg-center dark:bg-[url('/brand/parcelis-dark-background.svg')]" />
          <div className="absolute inset-0 bg-white/80 dark:bg-[#041220]/80" />
          <div className="relative flex flex-col items-center px-6 text-center">
            <Image
              alt=""
              aria-hidden="true"
              className="h-64 w-auto sm:h-80 dark:hidden"
              height={320}
              src="/brand/parcelis-fullmark-reveal-light.svg"
              unoptimized
              width={226}
            />
            <Image
              alt=""
              aria-hidden="true"
              className="hidden h-64 w-auto sm:h-80 dark:block"
              height={320}
              src="/brand/parcelis-fullmark-reveal-dark.svg"
              unoptimized
              width={226}
            />
            <p className="mt-8 text-lg font-medium text-parcelis-gray dark:text-white/80">Preparing your workspace…</p>
          </div>
        </div>
      ) : null}
    </main>
  );
}

export default function LoginPage() {
  return (
    <TrpcProvider>
      <LoginForm />
    </TrpcProvider>
  );
}
