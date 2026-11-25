"use client";
import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardList,
  Loader2,
  Waves,
} from "lucide-react";
import {
  attachClaimApi,
  type ClaimAttachResponse,
  type ClientAuthUser,
} from "@/lib/customer-client";
import { Button } from "./ui/button";

export function ClaimView({
  token,
  user,
}: {
  token: string;
  user: ClientAuthUser | null;
}) {
  const [status, setStatus] = useState<"idle" | "claiming" | "done" | "error">(
    token && user && user.emailVerified ? "claiming" : "idle",
  );
  const [result, setResult] = useState<ClaimAttachResponse | null>(null);
  const [err, setErr] = useState("");
  const startedRef = useRef(false);

  useEffect(() => {
    if (!token || !user || !user.emailVerified || startedRef.current) return;
    startedRef.current = true;
    let active = true;
    setStatus("claiming");
    setErr("");
    attachClaimApi({ token })
      .then((res) => {
        if (!active) return;
        setResult(res);
        setStatus("done");
      })
      .catch((e) => {
        if (!active) return;
        setErr(
          e instanceof Error
            ? e.message
            : "We could not save this quote request to your account.",
        );
        setStatus("error");
      });
    return () => {
      active = false;
    };
  }, [token, user]);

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
          {user && user.role === "customer" && (
            <Button asChild size="sm" variant="outline">
              <Link href="/my-requests">
                <ClipboardList size={14} />
                My requests
              </Link>
            </Button>
          )}
        </div>
      </header>
      <main className="shell">
        <section className="owner-gate-card card auth-card">
          {!token ? (
            <>
              <div className="owner-gate-head">
                <span className="assistant-icon" aria-hidden>
                  <AlertTriangle size={19} />
                </span>
                <div>
                  <h1>Claim link missing</h1>
                  <p>
                    Open the verification link from your email to save your quote
                    request.
                  </p>
                </div>
              </div>
              <div className="dialog-actions">
                <Button asChild>
                  <Link href="/">Go to quote request</Link>
                </Button>
              </div>
            </>
          ) : !user ? (
            <>
              <div className="owner-gate-head">
                <span className="assistant-icon" aria-hidden>
                  <ClipboardList size={19} />
                </span>
                <div>
                  <h1>Sign in to finish saving your request</h1>
                  <p>
                    Sign in with the email address you used on your quote
                    request to link it to your account.
                  </p>
                </div>
              </div>
              <div className="dialog-actions">
                <Button asChild>
                  <Link
                    href={`/sign-in?next=${encodeURIComponent(`/claim?token=${token}`)}`}
                  >
                    Sign in to continue
                  </Link>
                </Button>
              </div>
            </>
          ) : status === "claiming" ? (
            <div className="owner-gate-head" role="status">
              <span className="assistant-icon" aria-hidden>
                <Loader2 size={19} className="spin" />
              </span>
              <div>
                <h1>Saving your quote request…</h1>
                <p>Verifying your email and linking your quote request.</p>
              </div>
            </div>
          ) : status === "done" && result ? (
            <div data-claim-status="saved" data-claim-reference={result.reference}>
              <div className="owner-gate-head">
                <span className="assistant-icon" aria-hidden>
                  <CheckCircle2 size={19} />
                </span>
                <div>
                  <h1>Request {result.reference} saved</h1>
                  <p>
                    {result.alreadyClaimed
                      ? `Request ${result.reference} is already saved to ${user.email}.`
                      : `Your email is verified and request ${result.reference} is now saved to ${user.email}.`}
                  </p>
                </div>
              </div>
              <div className="dialog-actions" style={{ marginTop: "14px" }}>
                <Button asChild>
                  <Link href={result.requestUrl}>
                    View request {result.reference}
                    <ArrowRight size={14} />
                  </Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href="/my-requests">My requests</Link>
                </Button>
                <Button asChild variant="outline">
                  <Link href="/">New quote request</Link>
                </Button>
              </div>
            </div>
          ) : (
            <div data-claim-status="error">
              <div className="owner-gate-head">
                <span className="assistant-icon" aria-hidden>
                  <AlertTriangle size={19} />
                </span>
                <div>
                  <h1>Could not save quote request</h1>
                  <p role="alert">{err || "This claim link cannot be used."}</p>
                </div>
              </div>
              <div className="dialog-actions" style={{ marginTop: "14px" }}>
                <Button asChild variant="outline">
                  <Link href="/my-requests">My requests</Link>
                </Button>
                <Button asChild>
                  <Link href="/">Back to quote request</Link>
                </Button>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
