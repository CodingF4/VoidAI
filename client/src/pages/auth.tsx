import { z } from "zod";
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { ArrowRight, Loader2, X } from "lucide-react";
import { insertUserSchema, adminRegistrationSchema } from "@shared/schema";
import { useAuth } from "@/hooks/use-auth";
import { VoidOrb, VoidOrbMini } from "@/components/brand/void-orb";
import { cn } from "@/lib/utils";

type Tab = "login" | "register" | "admin";

function readTab(): Tab | null {
  const tab = new URLSearchParams(window.location.search).get("tab");
  return tab === "login" || tab === "register" || tab === "admin" ? tab : null;
}

export default function AuthPage() {
  const [, setLocation] = useLocation();
  const { user, guestLoginMutation } = useAuth();
  // The sign-in sheet opens straight away for links like /auth?tab=login. The Admin form is only
  // reachable at /auth?tab=admin, so normal visitors never see it.
  const [sheet, setSheet] = useState<Tab | null>(() => readTab());

  // Signed-in members go straight to the chat. Guests may stay here to sign in or create an account.
  const isMember = !!user && !user.isGuest;
  // After signing in we wait until the new user is in the app state before going to the chat,
  // otherwise the chat page can briefly think nobody is signed in and bounce back here.
  const [goToChat, setGoToChat] = useState(false);
  useEffect(() => {
    if (isMember || (goToChat && user)) setLocation("/");
  }, [isMember, goToChat, user]);

  const openSheet = (tab: Tab | null) => {
    setSheet(tab);
    window.history.replaceState(null, "", tab ? `/auth?tab=${tab}` : "/auth");
  };

  const continueAsGuest = async () => {
    if (user?.isGuest) return setLocation("/");
    try {
      await guestLoginMutation.mutateAsync();
      setGoToChat(true);
    } catch (error) {
      console.error("Guest login error:", error);
    }
  };

  if (isMember) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-void-900" role="status" aria-label="Loading">
        <Loader2 className="h-8 w-8 animate-spin text-glow" />
      </div>
    );
  }

  const guestPending = guestLoginMutation?.isPending;

  return (
    <div className="bg-void-glow relative min-h-[100dvh] overflow-hidden text-ink">
      <div className="mx-auto flex min-h-[100dvh] max-w-[1440px] flex-col md:flex-row">
        {/* Welcome */}
        <div className="flex flex-1 flex-col px-6 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(3rem,env(safe-area-inset-top))] md:justify-center md:px-16 md:py-16">
          <div className="flex flex-1 flex-col items-center justify-center text-center md:flex-none md:items-start md:text-left">
            <VoidOrb size={136} className="md:hidden" />
            <VoidOrb size={152} className="hidden md:ml-9 md:block" />
            <h1 className="mt-8 text-[30px] font-bold tracking-[0.16em] md:text-[22px] md:font-semibold">
              VOID <span className="text-glow">CHAT</span>
            </h1>
            <p className="mt-4 max-w-[300px] text-[17px] leading-relaxed text-ink-soft md:hidden">
              A free AI chat for anything you are curious about.
            </p>
            <h2 className="mt-5 hidden text-[56px] font-bold leading-[1.05] tracking-tight md:block">
              Ask anything.
              <br />
              <span className="bg-gradient-to-r from-glow to-[#B7ADFF] bg-clip-text text-transparent">Free, always.</span>
            </h2>
            <p className="mt-6 hidden max-w-[520px] text-[20px] leading-relaxed text-ink-soft md:block">
              VOID CHAT is a free AI chat for homework, ideas, stories and everyday questions. No card. No catch.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-2 text-[13px] text-ink-soft md:hidden">
              <span className="rounded-full border border-void-600 bg-void-800 px-3 py-1.5">100% free</span>
              <span className="rounded-full border border-void-600 bg-void-800 px-3 py-1.5">No sign-up needed</span>
            </div>
          </div>

          <div className="mt-10 w-full space-y-3 md:flex md:max-w-[520px] md:items-center md:gap-3 md:space-y-0">
            <button
              type="button"
              onClick={continueAsGuest}
              disabled={guestPending}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-b from-glow-strong to-glow-deep py-4 text-[17px] font-semibold text-white shadow-glow transition hover:brightness-110 disabled:opacity-70 md:w-auto md:px-8"
            >
              {guestPending ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin" /> Starting…
                </>
              ) : (
                <>
                  Continue as guest <ArrowRight className="h-5 w-5" />
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => openSheet("login")}
              className="w-full rounded-2xl border border-void-500 bg-void-800 py-4 text-[17px] font-medium transition hover:bg-void-700 md:w-auto md:px-8"
            >
              Sign in
            </button>
          </div>
          <p className="pt-5 text-center text-[14px] text-ink-mute md:text-left">
            New here?{" "}
            <button type="button" onClick={() => openSheet("register")} className="inline-flex min-h-11 items-center px-1 font-medium text-glow hover:underline">
              Create a free account
            </button>
            <span className="block text-[12px] md:inline md:text-[14px]">
              <span className="hidden md:inline"> </span>to use the same name on every device
            </span>
          </p>
        </div>

        {/* Desktop preview */}
        <div className="relative hidden flex-1 items-center justify-center p-16 md:flex">
          <div className="absolute h-[520px] w-[520px] rounded-full bg-glow-strong/20 blur-[120px]" />
          <div
            className="relative w-full max-w-[560px] space-y-4 rounded-[28px] border border-void-600 bg-void-850/90 p-7 shadow-[0_40px_120px_-30px_rgba(0,0,0,.9)] backdrop-blur"
            aria-hidden="true"
          >
            <div className="flex justify-end">
              <div className="rounded-[22px] rounded-br-md bg-gradient-to-b from-glow-strong to-glow-deep px-4 py-3 text-[16px] text-white">
                Explain black holes like I'm 10
              </div>
            </div>
            <div className="flex items-start gap-3">
              <VoidOrbMini className="mt-1" />
              <div className="rounded-[22px] rounded-tl-md border border-void-600/70 bg-void-800 px-4 py-3.5 text-[16px] leading-[1.65]">
                Imagine a space vacuum cleaner so strong that even light cannot escape. That is a black hole
                <span className="stream-cursor" />
              </div>
            </div>
            <div className="flex items-center rounded-full border border-void-500 bg-void-800 px-4 py-3 text-[15px] text-ink-mute">
              Message VOID CHAT
            </div>
          </div>
        </div>
      </div>

      {sheet && (
        <AuthSheet
          tab={sheet}
          onTab={openSheet}
          onClose={() => openSheet(null)}
          onGuest={continueAsGuest}
          guestPending={!!guestPending}
          onDone={() => setGoToChat(true)}
        />
      )}
    </div>
  );
}

function AuthSheet({
  tab,
  onTab,
  onClose,
  onGuest,
  guestPending,
  onDone,
}: {
  tab: Tab;
  onTab: (t: Tab) => void;
  onClose: () => void;
  onGuest: () => void;
  guestPending: boolean;
  onDone: () => void;
}) {
  const { loginMutation, registerMutation, adminRegisterMutation } = useAuth();
  const form = useForm({
    resolver: zodResolver(insertUserSchema.extend({
      adminCode: tab === "admin" ? adminRegistrationSchema.shape.adminCode : z.string().optional(),
      rememberMe: z.boolean().optional(),
    })),
    defaultValues: { username: "", password: "", adminCode: "", rememberMe: false },
  });
  const errors = form.formState.errors as Record<string, { message?: string } | undefined>;

  useEffect(() => {
    form.clearErrors();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab]);

  const mutation = tab === "login" ? loginMutation : tab === "admin" ? adminRegisterMutation : registerMutation;

  const onSubmit = async (data: any) => {
    try {
      if (tab === "login") {
        await loginMutation.mutateAsync({ username: data.username, password: data.password, rememberMe: data.rememberMe });
      } else if (tab === "admin") {
        await adminRegisterMutation.mutateAsync({ username: data.username, password: data.password, adminCode: data.adminCode });
      } else {
        await registerMutation.mutateAsync({ username: data.username, password: data.password });
      }
      onDone();
    } catch (error) {
      console.error("Auth error:", error); // the auth hook already shows a message
    }
  };

  const heading = tab === "login" ? "Welcome back" : tab === "admin" ? "Admin account" : "Create your free account";
  const sub =
    tab === "login"
      ? "Sign in to pick up where you left off."
      : tab === "admin"
        ? "For the site owner only."
        : "Free forever. No card needed.";
  const submitLabel = tab === "login" ? "Sign in" : "Create account";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center" role="dialog" aria-modal="true" aria-label={heading}>
      <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative max-h-[92dvh] w-full overflow-y-auto rounded-t-[28px] border-t border-void-500 bg-void-850 px-6 pb-[max(2.25rem,env(safe-area-inset-bottom))] pt-3 shadow-[0_-20px_60px_rgba(0,0,0,.6)] animate-fade-up md:max-w-[440px] md:rounded-[28px] md:border md:p-8">
        <div className="mx-auto mb-5 h-1.5 w-10 rounded-full bg-void-500 md:hidden" />
        <div className="flex items-center justify-between">
          <h2 className="text-[22px] font-bold">{heading}</h2>
          <button
            type="button"
            onClick={onClose}
            className="grid h-11 w-11 place-items-center rounded-full bg-void-700 text-ink-soft hover:text-ink"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1 text-[15px] text-ink-soft">{sub}</p>

        {tab !== "admin" && (
          <div className="mt-5 grid grid-cols-2 rounded-xl bg-void-800 p-1 text-center text-[14px] font-medium" role="tablist">
            {(["login", "register"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={tab === t}
                onClick={() => onTab(t)}
                className={cn("min-h-11 rounded-lg py-2.5 transition", tab === t ? "bg-void-600 text-ink" : "text-ink-mute hover:text-ink")}
              >
                {t === "login" ? "Sign in" : "Create account"}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={form.handleSubmit(onSubmit)} className="mt-5 space-y-4" noValidate>
          <Field label="Username" error={errors.username?.message}>
            <input
              {...form.register("username")}
              autoComplete="username"
              autoCapitalize="none"
              placeholder={tab === "login" ? "Your username" : "Pick a username (3+ characters)"}
              className="input-void"
            />
          </Field>
          <Field label="Password" error={errors.password?.message}>
            <input
              {...form.register("password")}
              type="password"
              autoComplete={tab === "login" ? "current-password" : "new-password"}
              placeholder={tab === "login" ? "Your password" : "6+ characters"}
              className="input-void"
            />
          </Field>
          {tab === "admin" && (
            <Field label="Admin code" error={errors.adminCode?.message}>
              <input {...form.register("adminCode")} type="password" placeholder="Admin code" className="input-void" />
            </Field>
          )}
          {tab === "login" && (
            <label className="flex min-h-11 items-center gap-3 text-[14px] text-ink-soft">
              <input type="checkbox" {...form.register("rememberMe")} className="h-5 w-5 rounded accent-[#6F5CF6]" />
              Keep me signed in for 30 days
            </label>
          )}
          <button
            type="submit"
            disabled={mutation.isPending}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-b from-glow-strong to-glow-deep py-4 text-[17px] font-semibold text-white shadow-glow transition hover:brightness-110 disabled:opacity-70"
          >
            {mutation.isPending && <Loader2 className="h-5 w-5 animate-spin" />}
            {submitLabel}
          </button>
        </form>

        <div className="my-5 flex items-center gap-3 text-[12px] uppercase tracking-widest text-ink-mute">
          <div className="h-px flex-1 bg-void-600" />
          or
          <div className="h-px flex-1 bg-void-600" />
        </div>
        <button
          type="button"
          onClick={onGuest}
          disabled={guestPending}
          className="w-full rounded-2xl border border-void-500 py-3.5 text-[16px] font-medium transition hover:bg-void-700 disabled:opacity-70"
        >
          Continue as guest
        </button>
        <p className="mt-4 text-center text-[12px] text-ink-mute">Always free. No card needed.</p>
      </div>
    </div>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13px] font-medium text-ink-soft">{label}</span>
      {children}
      {error && (
        <span role="alert" className="mt-1.5 block text-[13px] text-destructive">
          {error}
        </span>
      )}
    </label>
  );
}
