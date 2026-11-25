"use client";
import React, { useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Lock,
  Mail,
  UserPlus,
  Waves,
} from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { fetchSessionInfoApi } from "@/lib/customer-client";
import { Button } from "./ui/button";

function safeRelativeNext(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  return trimmed;
}

function AuthShell({
  title,
  subtitle,
  icon,
  children,
}: {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="app">
      <header className="appbar">
        <Link href="/" className="brand" style={{ textDecoration: "none" }}>
          <span className="brandmark">
            <Waves aria-hidden />
          </span>
          <span>
            Heaters &amp; Controls Co.<small>Quote Desk</small>
          </span>
        </Link>
        <div className="bar-right">
          <Button asChild size="sm" variant="outline">
            <Link href="/">
              <ArrowLeft size={14} />
              Request a quote
            </Link>
          </Button>
        </div>
      </header>
      <main className="shell">
        <section className="owner-gate-card card auth-card">
          <div className="owner-gate-head">
            <span className="assistant-icon" aria-hidden>
              {icon}
            </span>
            <div>
              <h1>{title}</h1>
              <p>{subtitle}</p>
            </div>
          </div>
          {children}
        </section>
      </main>
    </div>
  );
}

export function UnifiedAuthView({
  initialMode = "signin",
  nextPath,
  prefillEmail = "",
  verifiedNotice = false,
}: {
  initialMode?: "signin" | "signup";
  nextPath?: string | null;
  prefillEmail?: string;
  verifiedNotice?: boolean;
}) {
  const [mode, setMode] = useState<"signin" | "signup">(initialMode);
  const [email, setEmail] = useState(prefillEmail);
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [notice, setNotice] = useState(
    verifiedNotice
      ? "Your email is verified. Sign in to continue."
      : "",
  );

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password || busy) return;
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const res = await authClient.signIn.email({
        email: email.trim().toLowerCase(),
        password,
      });
      if (res.error) {
        const msg = res.error.message || "Invalid email or password.";
        setErr(
          /verif/i.test(msg)
            ? "Please verify your email address before signing in. Check your inbox for the verification link."
            : msg,
        );
        return;
      }

      // Ask the server for the authoritative role-based destination.
      const info = await fetchSessionInfoApi();
      const safeNext = safeRelativeNext(nextPath);
      let target: string = info.destination;

      if (info.user?.role === "owner" && !info.publicIntakeOnly) {
        target = safeNext && safeNext.startsWith("/owner") ? safeNext : "/owner";
      } else if (safeNext && !safeNext.startsWith("/owner")) {
        target = safeNext;
      } else {
        target = "/";
      }

      window.location.assign(target);
    } catch {
      setErr("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSignUp(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password || !name.trim() || busy) return;
    setBusy(true);
    setErr("");
    setNotice("");
    try {
      const safeNext = safeRelativeNext(nextPath);
      const callbackURL = safeNext && !safeNext.startsWith("/owner")
        ? safeNext
        : "/sign-in?verified=1";
      const res = await authClient.signUp.email({
        email: email.trim().toLowerCase(),
        password,
        name: name.trim(),
        callbackURL,
      });
      if (res.error) {
        setErr(res.error.message || "Could not create account.");
        return;
      }
      setPassword("");
      setNotice(
        `We sent a verification link to ${email.trim().toLowerCase()}. Open that link to activate your customer account.`,
      );
    } catch {
      setErr("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title={mode === "signin" ? "Sign in" : "Create customer account"}
      subtitle={
        mode === "signin"
          ? "Sign in with your email and password to view your saved requests or open the quoting desk."
          : "Create a free customer account to track your quote requests and reuse details on any device."
      }
      icon={mode === "signin" ? <Lock size={19} /> : <UserPlus size={19} />}
    >
      <div className="auth-tabs" role="tablist" aria-label="Account mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "signin"}
          className={mode === "signin" ? "active" : ""}
          onClick={() => {
            setMode("signin");
            setErr("");
          }}
        >
          Sign in
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "signup"}
          className={mode === "signup" ? "active" : ""}
          onClick={() => {
            setMode("signup");
            setErr("");
          }}
        >
          Create account
        </button>
      </div>

      {notice && (
        <div className="rfq-notice" role="status">
          <CheckCircle2 size={15} />
          <span>{notice}</span>
        </div>
      )}

      {mode === "signin" ? (
        <form className="form" onSubmit={handleSignIn}>
          <label>
            Email address
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
            />
          </label>
          <label>
            Password
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
            />
          </label>
          {err && (
            <p className="error" role="alert">
              {err}
            </p>
          )}
          <Button
            type="submit"
            disabled={busy || !email.trim() || !password}
          >
            {busy ? "Signing in…" : "Sign in"}
          </Button>
          <div className="auth-links-row">
            <Link className="rfq-inline-link" href="/forgot-password">
              Forgot password?
            </Link>
            <Link className="rfq-inline-link" href="/">
              Continue as guest
            </Link>
          </div>
        </form>
      ) : (
        <form className="form" onSubmit={handleSignUp}>
          <label>
            Full name
            <input
              type="text"
              required
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
            />
          </label>
          <label>
            Email address
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
            />
          </label>
          <label>
            Password (minimum 8 characters)
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Create a password"
            />
          </label>
          {err && (
            <p className="error" role="alert">
              {err}
            </p>
          )}
          <Button
            type="submit"
            disabled={busy || !name.trim() || !email.trim() || password.length < 8}
          >
            {busy ? "Creating account…" : "Create account"}
          </Button>
          <div className="auth-links-row">
            <span className="rfq-muted-line">
              You’ll verify your email before signing in.
            </span>
          </div>
        </form>
      )}
    </AuthShell>
  );
}

export function ForgotPasswordView() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sent, setSent] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await authClient.requestPasswordReset({
        email: email.trim().toLowerCase(),
        redirectTo: "/reset-password",
      });
      if (res.error) {
        setErr(res.error.message || "Could not send password reset email.");
        return;
      }
      setSent(true);
    } catch {
      setErr("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Reset your password"
      subtitle="Enter your account email and we’ll send a password reset link."
      icon={<Mail size={19} />}
    >
      {sent ? (
        <div className="rfq-notice" role="status">
          <CheckCircle2 size={15} />
          <span>
            If an account exists for <strong>{email.trim().toLowerCase()}</strong>,
            a password reset link has been sent.
          </span>
        </div>
      ) : (
        <form className="form" onSubmit={onSubmit}>
          <label>
            Email address
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@company.com"
            />
          </label>
          {err && (
            <p className="error" role="alert">
              {err}
            </p>
          )}
          <Button type="submit" disabled={busy || !email.trim()}>
            {busy ? "Sending link…" : "Send reset link"}
          </Button>
        </form>
      )}
      <div className="auth-links-row" style={{ marginTop: "14px" }}>
        <Link className="rfq-inline-link" href="/sign-in">
          Back to sign in
        </Link>
      </div>
    </AuthShell>
  );
}

export function ResetPasswordView({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !password || busy) return;
    if (password.length < 8) {
      setErr("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setErr("Passwords do not match.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const res = await authClient.resetPassword({
        newPassword: password,
        token,
      });
      if (res.error) {
        setErr(
          res.error.message ||
            "This reset link is invalid or expired. Request a new link.",
        );
        return;
      }
      setDone(true);
    } catch {
      setErr("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      title="Choose a new password"
      subtitle="Enter a new password for your Quote Desk account."
      icon={<KeyRound size={19} />}
    >
      {!token ? (
        <p className="error" role="alert">
          Reset token is missing or invalid. Please request a new password reset
          link.
        </p>
      ) : done ? (
        <div className="form">
          <div className="rfq-notice" role="status">
            <CheckCircle2 size={15} />
            <span>Your password has been updated. You can now sign in.</span>
          </div>
          <Button asChild>
            <Link href="/sign-in">Go to sign in</Link>
          </Button>
        </div>
      ) : (
        <form className="form" onSubmit={onSubmit}>
          <label>
            New password (minimum 8 characters)
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="New password"
            />
          </label>
          <label>
            Confirm new password
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Confirm new password"
            />
          </label>
          {err && (
            <p className="error" role="alert">
              {err}
            </p>
          )}
          <Button
            type="submit"
            disabled={busy || password.length < 8 || !confirm}
          >
            {busy ? "Updating password…" : "Update password"}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}
