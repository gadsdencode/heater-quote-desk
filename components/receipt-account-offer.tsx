"use client";
import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  BookmarkCheck,
  CheckCircle2,
  Lock,
  Mail,
  UserPlus,
} from "lucide-react";
import { authClient } from "@/lib/auth-client";
import {
  ApiClientError,
  attachClaimApi,
  fetchSessionInfoApi,
  startClaimAccountApi,
  type ClientAuthUser,
} from "@/lib/customer-client";
import type { CustomerReceipt } from "@/lib/customer-rfq";
import { Button } from "./ui/button";

export function ReceiptAccountOffer({
  draftId,
  receipt,
  user,
  linkedRequestId,
  onClaimed,
  onUserUpdated,
}: {
  draftId: string;
  receipt: CustomerReceipt;
  user: ClientAuthUser | null;
  linkedRequestId: string | null;
  onClaimed: (info: {
    linkedRequestId: string;
    user: ClientAuthUser | null;
  }) => void;
  onUserUpdated: (user: ClientAuthUser | null) => void;
}) {
  const dismissKey = `rfq_dismissed_offer_${draftId}`;
  const [dismissed, setDismissed] = useState(false);
  const [panel, setPanel] = useState<"offer" | "signup" | "signin" | "sent">(
    "offer",
  );
  const [name, setName] = useState(receipt.contactName || "");
  const [email, setEmail] = useState(receipt.contactEmail || "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sentMessage, setSentMessage] = useState("");

  useEffect(() => {
    setName(receipt.contactName || "");
    setEmail(receipt.contactEmail || "");
    try {
      setDismissed(window.sessionStorage.getItem(dismissKey) === "1");
    } catch {
      setDismissed(false);
    }
  }, [dismissKey, receipt.contactEmail, receipt.contactName]);

  // Signed-in verified customer with linked request
  if (user && user.role === "customer" && user.emailVerified && linkedRequestId) {
    return (
      <section
        className="rfq-section-card rfq-account-saved-card"
        aria-label="Saved to account"
        data-account-saved="true"
      >
        <div className="rfq-account-head">
          <BookmarkCheck size={18} />
          <div>
            <h4>Saved to your account</h4>
            <p>
              Request <strong>{receipt.reference}</strong> is linked to{" "}
              <strong>{user.email}</strong>. You can view it anytime or ask our
              assistant to quote more of these items later.
            </p>
          </div>
        </div>
        <div className="dialog-actions">
          <Button asChild size="sm">
            <Link href={`/my-requests/${encodeURIComponent(linkedRequestId)}`}>
              View saved request
              <ArrowRight size={14} />
            </Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href="/my-requests">My requests</Link>
          </Button>
        </div>
      </section>
    );
  }

  // Signed-in verified customer who hasn't linked this guest receipt yet
  if (user && user.role === "customer" && user.emailVerified && !linkedRequestId) {
    const emailMatches =
      user.email.trim().toLowerCase() ===
      receipt.contactEmail.trim().toLowerCase();

    async function handleAttachExistingSession() {
      if (busy) return;
      setBusy(true);
      setErr("");
      try {
        const res = await attachClaimApi({ draftId });
        onClaimed({ linkedRequestId: res.quoteId, user });
      } catch (e) {
        setErr(
          e instanceof Error
            ? e.message
            : "Could not save this quote request to your account.",
        );
      } finally {
        setBusy(false);
      }
    }

    return (
      <section
        className="rfq-section-card rfq-account-offer-card"
        aria-label="Save request to account"
      >
        <div className="rfq-account-head">
          <BookmarkCheck size={18} />
          <div>
            <h4>Save {receipt.reference} to your account</h4>
            {emailMatches ? (
              <p>
                Signed in as <strong>{user.email}</strong>. Save this quote
                request so you can track it in My requests and reference it in
                future quotes.
              </p>
            ) : (
              <p>
                Signed in as <strong>{user.email}</strong>, while this request
                was submitted for <strong>{receipt.contactEmail}</strong>.
              </p>
            )}
          </div>
        </div>
        {err && (
          <p className="error" role="alert">
            {err}
          </p>
        )}
        <div className="dialog-actions">
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => void handleAttachExistingSession()}
          >
            {busy ? "Saving…" : "Save to my account"}
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href="/my-requests">My requests</Link>
          </Button>
        </div>
      </section>
    );
  }

  // Guest visitor dismissed the offer
  if (dismissed) {
    return null;
  }

  function handleDismiss() {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(dismissKey, "1");
    } catch {}
  }

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !email.trim() || !name.trim() || password.length < 8) return;
    setBusy(true);
    setErr("");
    try {
      const res = await startClaimAccountApi({
        draftId,
        email: email.trim(),
        name: name.trim(),
        password,
      });
      setPassword("");
      setSentMessage(res.message);
      setPanel("sent");
    } catch (e) {
      if (e instanceof ApiClientError && e.code === "ACCOUNT_EXISTS") {
        setErr(e.message);
        setPanel("signin");
      } else {
        setErr(
          e instanceof Error
            ? e.message
            : "We could not start account creation right now. Your quote request and receipt remain saved.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSignInAndClaim(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !email.trim() || !password) return;
    setBusy(true);
    setErr("");
    try {
      const signInRes = await authClient.signIn.email({
        email: email.trim().toLowerCase(),
        password,
      });
      if (signInRes.error) {
        setErr(
          /verif/i.test(signInRes.error.message || "")
            ? "Please verify your email address first before signing in."
            : signInRes.error.message || "Invalid email or password.",
        );
        return;
      }

      const info = await fetchSessionInfoApi();
      onUserUpdated(info.user);

      try {
        const claimed = await attachClaimApi({ draftId });
        setPassword("");
        onClaimed({ linkedRequestId: claimed.quoteId, user: info.user });
      } catch (claimErr) {
        setPassword("");
        setErr(
          claimErr instanceof Error
            ? claimErr.message
            : "Signed in, but this receipt could not be linked to that account.",
        );
      }
    } catch {
      setErr("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="rfq-section-card rfq-account-offer-card"
      aria-label="Save this request to an account"
      data-account-offer="true"
    >
      <div className="rfq-account-head">
        <BookmarkCheck size={18} />
        <div>
          <h4>Save this request to an account (optional)</h4>
          <p>
            Track request <strong>{receipt.reference}</strong> from any device
            and ask our assistant to quote more of these parts later. Your
            request is already submitted either way.
          </p>
        </div>
      </div>

      {panel === "offer" && (
        <div className="dialog-actions">
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setErr("");
              setPanel("signup");
            }}
          >
            <UserPlus size={14} />
            Create account
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setErr("");
              setPanel("signin");
            }}
          >
            <Lock size={14} />
            Sign in
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleDismiss}
          >
            Maybe later
          </Button>
        </div>
      )}

      {panel === "signup" && (
        <form className="form rfq-account-form" onSubmit={handleCreateAccount}>
          <div className="two">
            <label>
              Full name
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Submitted email
              <input
                type="email"
                required
                value={email}
                readOnly
                aria-readonly="true"
              />
            </label>
          </div>
          <label>
            Create a password (minimum 8 characters)
            <input
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Choose a password"
            />
          </label>
          {err && (
            <div className="rfq-mail-error" role="alert">
              <AlertTriangle size={15} />
              <span>{err}</span>
            </div>
          )}
          <div className="dialog-actions">
            <Button
              type="submit"
              size="sm"
              disabled={busy || password.length < 8 || !name.trim()}
            >
              <Mail size={14} />
              {busy ? "Sending verification…" : "Create account & send verification"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setErr("");
                setPanel("signin");
              }}
            >
              Already have an account? Sign in
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={handleDismiss}
            >
              Maybe later
            </Button>
          </div>
        </form>
      )}

      {panel === "signin" && (
        <form className="form rfq-account-form" onSubmit={handleSignInAndClaim}>
          <div className="two">
            <label>
              Email address
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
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
          </div>
          {err && (
            <div className="rfq-mail-error" role="alert">
              <AlertTriangle size={15} />
              <span>{err}</span>
            </div>
          )}
          <div className="dialog-actions">
            <Button
              type="submit"
              size="sm"
              disabled={busy || !email.trim() || !password}
            >
              {busy ? "Signing in…" : "Sign in & save request"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setErr("");
                setEmail(receipt.contactEmail);
                setPanel("signup");
              }}
            >
              Create account instead
            </Button>
            <Link className="rfq-inline-link" href="/forgot-password">
              Forgot password?
            </Link>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={handleDismiss}
            >
              Maybe later
            </Button>
          </div>
        </form>
      )}

      {panel === "sent" && (
        <div className="rfq-notice" role="status" data-verification-sent="true">
          <CheckCircle2 size={16} />
          <span>{sentMessage}</span>
        </div>
      )}
    </section>
  );
}
