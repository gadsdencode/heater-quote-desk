"use client";
import { useState } from "react";
import { Lock, Waves } from "lucide-react";
import { Button } from "./ui/button";

export function OwnerSignInGate() {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token.trim() || busy) return;
    setBusy(true);
    setErr("");
    try {
      const res = await fetch("/api/owner-auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(data.error || "Sign-in failed.");
        return;
      }
      window.location.reload();
    } catch {
      setErr("Could not reach the server. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="app">
      <header className="appbar">
        <div className="brand">
          <span className="brandmark">
            <Waves aria-hidden />
          </span>
          <span>
            Quote Desk<small>Heaters &amp; Controls Co.</small>
          </span>
        </div>
      </header>
      <main className="shell">
        <section className="owner-gate-card card">
          <div className="owner-gate-head">
            <span className="assistant-icon" aria-hidden>
              <Lock size={19} />
            </span>
            <div>
              <h1>Owner sign-in</h1>
              <p>
                Enter the owner access token to open the internal quoting
                workspace.
              </p>
            </div>
          </div>
          <form className="form" onSubmit={onSubmit}>
            <label>
              Owner access token
              <input
                type="password"
                required
                autoComplete="current-password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Enter access token"
              />
            </label>
            {err && (
              <p className="error" role="alert">
                {err}
              </p>
            )}
            <Button type="submit" disabled={busy || !token.trim()}>
              {busy ? "Verifying…" : "Sign in"}
            </Button>
          </form>
        </section>
      </main>
    </div>
  );
}
