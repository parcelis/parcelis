"use client";

import * as React from "react";
import { Ellipsis, X } from "lucide-react";
import { Button } from "./button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./dropdown-menu";
import { cn } from "../lib/utils";

type DrawerContextValue = {
  open: boolean;
  drawerId: symbol;
  onOpenChange: (open: boolean) => void;
};

type DrawerSize = "sm" | "md" | "lg";

const drawerSizeClasses: Record<DrawerSize, string> = {
  sm: "max-w-full sm:max-w-md",
  md: "max-w-2xl",
  lg: "max-w-full sm:max-w-xl md:max-w-3xl lg:max-w-5xl",
};

const DrawerContext = React.createContext<DrawerContextValue | null>(null);
const openDrawerIds: symbol[] = [];
let initialBodyOverflow: string | undefined;

function useDrawer() {
  const context = React.useContext(DrawerContext);
  if (!context) {
    throw new Error("Drawer components must be used within Drawer");
  }
  return context;
}

export function Drawer({
  children,
  onOpenChange,
  open,
}: {
  children: React.ReactNode;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const drawerId = React.useRef(Symbol("drawer")).current;
  const onOpenChangeRef = React.useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  React.useEffect(() => {
    if (!open) {
      return;
    }

    if (openDrawerIds.length === 0) {
      initialBodyOverflow = document.body.style.overflow;
    }
    openDrawerIds.push(drawerId);
    document.body.style.overflow = "hidden";

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented && openDrawerIds.at(-1) === drawerId) {
        onOpenChangeRef.current(false);
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      const drawerIndex = openDrawerIds.indexOf(drawerId);
      if (drawerIndex >= 0) openDrawerIds.splice(drawerIndex, 1);
      if (openDrawerIds.length === 0) {
        document.body.style.overflow = initialBodyOverflow ?? "";
        initialBodyOverflow = undefined;
      }
    };
  }, [open, drawerId]);

  return <DrawerContext.Provider value={{ open, onOpenChange, drawerId }}>{children}</DrawerContext.Provider>;
}

export function DrawerTrigger({
  asChild = false,
  children,
}: {
  asChild?: boolean;
  children: React.ReactElement<{ onClick?: (event: React.MouseEvent) => void }>;
}) {
  const { onOpenChange } = useDrawer();

  if (asChild) {
    return React.cloneElement(children, {
      onClick: (event: React.MouseEvent) => {
        children.props.onClick?.(event);
        if (!event.defaultPrevented) {
          onOpenChange(true);
        }
      },
    });
  }

  return (
    <Button type="button" onClick={() => onOpenChange(true)}>
      {children}
    </Button>
  );
}

function getDrawerFocusableElements(content: HTMLDivElement | null) {
  const selector =
    "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe:not([tabindex='-1']), [tabindex]:not([tabindex='-1'])";
  return Array.from(content?.querySelectorAll<HTMLElement>(selector) ?? []).filter(
    (element) =>
      element.getClientRects().length > 0 &&
      !element.closest("[inert]") &&
      !element.hasAttribute("data-drawer-focus-boundary"),
  );
}

export function DrawerContent({
  children,
  className,
  size = "md",
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { size?: DrawerSize }) {
  const { onOpenChange, open, drawerId } = useDrawer();
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const [isPresent, setIsPresent] = React.useState(false);

  function wrapFocus(fromStart: boolean) {
    if (openDrawerIds.at(-1) !== drawerId) return;
    const elements = getDrawerFocusableElements(contentRef.current);
    (elements.at(fromStart ? -1 : 0) ?? contentRef.current)?.focus();
  }

  React.useEffect(() => {
    if (open) {
      setIsPresent(true);
      return;
    }

    const timeout = window.setTimeout(() => setIsPresent(false), 300);
    return () => window.clearTimeout(timeout);
  }, [open]);

  React.useEffect(() => {
    if (!open || !isPresent) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusableElements = () => getDrawerFocusableElements(contentRef.current);
    const frame = window.requestAnimationFrame(() => {
      if (openDrawerIds.at(-1) === drawerId) (focusableElements()[0] ?? contentRef.current)?.focus();
    });
    function containFocus(event: KeyboardEvent) {
      if (event.key !== "Tab" || event.defaultPrevented || openDrawerIds.at(-1) !== drawerId) return;
      const activeElement = document.activeElement;
      const focusedModal = activeElement?.closest('[aria-modal="true"]');
      if (focusedModal && focusedModal !== contentRef.current) return;
      if (activeElement?.closest('[data-radix-popper-content-wrapper], [role="menu"]')) return;
      const elements = focusableElements();
      const first = elements[0];
      const last = elements.at(-1);
      if (!first || !last) {
        event.preventDefault();
        contentRef.current?.focus();
      } else if (!contentRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", containFocus, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", containFocus, true);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [open, isPresent, drawerId]);

  if (!isPresent) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50">
      <button
        aria-label="Close drawer"
        className={cn(
          "absolute inset-0 h-full w-full cursor-default bg-black/20",
          open ? "parcelis-drawer-overlay-opening" : "pointer-events-none parcelis-drawer-overlay-closing",
        )}
        onClick={() => onOpenChange(false)}
        type="button"
      />
      <div
        {...props}
        ref={contentRef}
        tabIndex={-1}
        aria-modal="true"
        aria-hidden={!open}
        className={cn(
          "fixed inset-y-0 right-0 flex w-full flex-col border-l border-parcelis-border bg-parcelis-porcelain shadow-xl dark:bg-parcelis-charcoal",
          drawerSizeClasses[size],
          open ? "parcelis-drawer-opening" : "pointer-events-none parcelis-drawer-closing",
          className,
        )}
        role="dialog"
      >
        <span data-drawer-focus-boundary className="sr-only" tabIndex={open ? 0 : -1} onFocus={() => wrapFocus(true)} />
        {children}
        <span data-drawer-focus-boundary className="sr-only" tabIndex={open ? 0 : -1} onFocus={() => wrapFocus(false)} />
      </div>
    </div>
  );
}

export function DrawerHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("border-b border-parcelis-border bg-white px-4 py-4 dark:bg-parcelis-slate md:px-6", className)}
      {...props}
    />
  );
}

export function DrawerTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h2 className={cn("text-2xl font-bold text-parcelis-charcoal", className)} {...props} />;
}

export function DrawerClose({ className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const { onOpenChange } = useDrawer();

  return (
    <button
      aria-label="Close drawer"
      className={cn(
        "inline-grid h-8 w-8 place-items-center rounded-md border border-parcelis-border text-parcelis-gray transition hover:bg-parcelis-porcelain hover:text-parcelis-charcoal disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      onClick={(event) => {
        props.onClick?.(event);
        if (!event.defaultPrevented) {
          onOpenChange(false);
        }
      }}
      type="button"
      {...props}
    >
      <X className="h-5 w-5" />
    </button>
  );
}

export function DrawerFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "border-t border-parcelis-border bg-white px-4 py-4 dark:bg-parcelis-slate md:px-6 max-sm:gap-2 max-sm:[&>button]:min-w-0",
        className,
      )}
      {...props}
    />
  );
}

type DrawerSecondaryAction = {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  icon?: React.ReactNode;
};

export function DrawerSecondaryActions({ actions }: { actions: DrawerSecondaryAction[] }) {
  return (
    <>
      {actions.map(({ label, onSelect, disabled, icon }, index) => (
        <Button
          key={label}
          className={cn("min-w-40", index === 0 && "mr-auto", actions.length > 1 && "hidden sm:inline-flex")}
          disabled={disabled}
          onClick={onSelect}
          type="button"
          variant="secondary"
        >
          {icon}
          {label}
        </Button>
      ))}
      {actions.length > 1 ? (
        <div className="shrink-0 sm:hidden">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button aria-label="Actions" className="w-10 px-0" type="button" variant="secondary">
                <Ellipsis aria-hidden="true" className="size-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" portalled={false} side="top">
              {actions.map(({ label, onSelect, disabled }) => (
                <DropdownMenuItem key={label} disabled={disabled} onSelect={onSelect}>
                  {label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
    </>
  );
}
