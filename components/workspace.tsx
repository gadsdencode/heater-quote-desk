"use client";
import { useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Archive,
  ArrowUpRight,
  Box,
  Check,
  ChevronRight,
  ClipboardList,
  FileCheck2,
  FileText,
  Inbox,
  Layers3,
  Mail,
  MessageSquare,
  Paperclip,
  Phone,
  Plus,
  ScanLine,
  Search,
  Sparkles,
  Waves,
} from "lucide-react";
import { Button } from "./ui/button";
import { BlurFade } from "./ui/blur-fade";
import { Dialog } from "./dialog";
import { Intake } from "./intake";
import { RecordImport } from "./records";
import { api, readableDate, type Workspace } from "@/lib/client";
import {
  clarificationText,
  matchesFor,
  needsClarification,
  money,
  quoteNo,
  stateName,
  type Draft,
  type Quote,
} from "@/lib/domain";
const Chat = dynamic(() => import("./copilot"), {
  ssr: false,
  loading: () => <p role="status">Opening quote copilot…</p>,
});
type Panel =
  | "new"
  | "scan"
  | "clarification"
  | "pricing"
  | "sources"
  | "draft"
  | "reply"
  | null;
export function WorkspaceView({ initial }: { initial: Workspace }) {
  const [data, setData] = useState(initial),
    [id, setId] = useState(initial.quotes[0].id),
    [tab, setTab] = useState<"Workbench" | "Quote queue" | "Source library">(
      "Workbench",
    );
  const [chatOpen, setChatOpen] = useState(true),
    [panel, setPanel] = useState<Panel>(null),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [note, setNote] = useState("");
  const chatRef = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState(""),
    [cost, setCost] = useState(""),
    [markup, setMarkup] = useState("25"),
    [price, setPrice] = useState(""),
    [draft, setDraft] = useState<Draft | null>(null);
  const q = data.quotes.find((x) => x.id === id)!,
    matches = useMemo(() => matchesFor(q, data.records), [q, data.records]);
  const uniqueParts = [...new Set(matches.map((m) => m.part))].length;
  const unresolved = needsClarification(q, matches);
  const state = stateName(q),
    sources = matches.filter((m) => !m.id.startsWith("catalog-"));
  function changeQuote(next: Quote) {
    setData((d) => ({
      ...d,
      quotes: [next, ...d.quotes.filter((v) => v.id !== next.id)],
    }));
    setId(next.id);
  }
  function switchQuote(next: Quote) {
    setId(next.id);
    setTab("Workbench");
    setErr("");
    setPanel(null);
    setChatOpen(true);
  }
  function focusCopilot() {
    setChatOpen(true);
    requestAnimationFrame(() => {
      const region = chatRef.current;
      if (!region) return;
      region.scrollIntoView({ behavior: "smooth", block: "nearest" });
      const input = region.querySelector<HTMLElement>(
        "textarea, input[type='text'], [contenteditable='true']",
      );
      input?.focus();
    });
  }
  function open(p: Panel) {
    setErr("");
    setPanel(p);
    if (p === "clarification") setNote(clarificationText(q, matches));
    if (p === "pricing") {
      setCost(q.costCents === null ? "" : (q.costCents / 100).toFixed(2));
      setPrice(q.priceCents === null ? "" : (q.priceCents / 100).toFixed(2));
      setMarkup(String(q.markup));
    }
    if (p === "reply") setNote("");
  }
  async function act(
    action: string,
    body: Record<string, unknown> = {},
  ): Promise<Quote | null> {
    if (busy) return null;
    setBusy(true);
    setErr("");
    try {
      const result = await api<Quote>({
        action,
        id: q.id,
        rev: q.rev,
        ...body,
      });
      changeQuote(result);
      if (action === "approve") setData(await api<Workspace>());
      return result;
    } catch (e) {
      setErr((e as Error).message);
      try {
        setData(await api<Workspace>());
      } catch {}
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function confirm(match: string) {
    const result = await act("confirm", { match });
    if (result) setPanel(null);
    return !!result;
  }
  function showDraft(d: Draft) {
    setDraft(d);
    setPanel("draft");
  }
  async function deliver() {
    const r = await act("deliver");
    if (r?.delivery) showDraft(r.delivery);
  }
  const phase = q.confirmed
    ? q.costCents === null
      ? 1
      : q.approved
        ? 3
        : 2
    : 0;
  const nextLabel = q.delivery
    ? "View prepared draft"
    : q.approved
      ? "Prepare Outlook draft"
      : q.confirmed
        ? q.costCents === null
          ? "Confirm current cost"
          : "Review quote price"
        : q.clarification && !q.replies.length
          ? "Check customer reply"
          : q.replies.length
            ? "Review matching parts"
            : uniqueParts > 1
              ? "Draft clarification"
              : uniqueParts
                ? "Review suggested part"
                : "Request more details";
  function nextStep() {
    if (q.delivery) return showDraft(q.delivery);
    if (q.approved) {
      void deliver();
      return;
    }
    if (q.confirmed) return open("pricing");
    if (q.clarification && !q.replies.length) return open("reply");
    open(q.replies.length || uniqueParts === 1 ? "sources" : "clarification");
  }
  const insight = q.delivery
    ? "The approved quote and customer summary are ready for the owner’s final email review."
    : q.approved
      ? "Your approved price is saved. Prepare the customer’s email with the branded quote attached."
      : q.confirmed
        ? q.costCents === null
          ? "The part is confirmed. Verify today’s supplier cost to calculate a suggested selling price."
          : "Review the suggested unit price. You can adjust it before approving the quote."
        : q.replies.length
          ? "The customer’s reply is in. Compare it with the original order before confirming the part."
          : q.clarification
            ? "The quote is pending while you wait for the customer to clarify the request."
            : q.sample
              ? "Two prior orders match this request. Both heaters are 240 V. Their lengths differ, and the photo doesn’t confirm which one the customer needs."
              : uniqueParts
                ? "Review the source documents and check any missing specifications before confirming a part."
                : "No verified match yet. Ask for the missing specifications or digitize the original order.";
  const stepLabels = [
    "Identify part",
    "Confirm cost",
    "Review price",
    "Prepare draft",
  ];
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
        <nav aria-label="Workspace">
          {(["Workbench", "Quote queue", "Source library"] as const).map(
            (t, i) => {
              const Icon = [Layers3, Inbox, Archive][i];
              return (
                <button
                  className={t === tab ? "selected" : ""}
                  key={t}
                  onClick={() => {
                    setTab(t);
                    setQuery("");
                    setErr("");
                  }}
                >
                  <Icon size={16} />
                  {t}
                </button>
              );
            },
          )}
        </nav>
        <div className="owner">
          <i />
          Owner workspace
        </div>
      </header>
      <main className="shell">
        <div className="crumb">
          Quote Desk <ChevronRight /> {tab}{" "}
          {tab === "Workbench" && (
            <>
              <ChevronRight />
              {quoteNo(q)}
            </>
          )}
        </div>
        <div className="pagehead">
          <div>
            <h1>{tab === "Workbench" ? q.title : tab}</h1>
            {tab === "Workbench" && (
              <p>
                {q.customer}
                <span> / </span>
                {quoteNo(q)}
                <span> / </span>
                {q.sample ? "Sample request" : q.channel + " request"}
              </p>
            )}
          </div>
          <Button
            onClick={() => open(tab === "Source library" ? "scan" : "new")}
          >
            <Plus />
            {tab === "Source library" ? "Import records" : "New quote"}
          </Button>
        </div>
        {err && !panel && (
          <p className="error" role="alert">
            {err}
          </p>
        )}
        {tab === "Workbench" ? (
          <>
            <div className="stages" aria-label="Quote progress">
              {stepLabels.map((s, i) => (
                <div
                  key={s}
                  className={i === phase ? "active" : i < phase ? "done" : ""}
                >
                  <span>{i < phase ? <Check size={12} /> : i + 1}</span>
                  {s}
                </div>
              ))}
            </div>
            <div className="workgrid">
              <section className="copilot-col" aria-label="Quote copilot workspace">
                <div className={chatOpen ? "copilot-stage" : "copilot-stage collapsed"}>
                  <article className="copanel">
                    <div className="cohead">
                      <div className="copicon">
                        <Sparkles />
                      </div>
                      <div className="cotitle">
                        <h2>Quote copilot</h2>
                        <div className="status">
                          <span />
                          {state}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="cotoggle"
                        aria-expanded={chatOpen}
                        onClick={() => setChatOpen((openNow) => !openNow)}
                      >
                        {chatOpen ? "Minimize" : "Expand chat"}
                      </button>
                    </div>
                    <BlurFade
                      key={state + q.replies.length}
                      blur="1px"
                      duration={0.2}
                    >
                      <h3>
                        {q.confirmed
                          ? q.approved
                            ? "Quote approved"
                            : q.costCents === null
                              ? "Current cost needed"
                              : "Price ready for review"
                          : q.replies.length
                            ? "Reply received"
                            : q.clarification
                              ? "Waiting for clarification"
                              : uniqueParts > 1
                                ? "A detail needs clarification"
                                : uniqueParts
                                  ? "A possible match"
                                  : "More information needed"}
                      </h3>
                      <p>{insight}</p>
                    </BlurFade>
                    <div className="coactions">
                      <Button
                        className="accent"
                        disabled={busy}
                        onClick={nextStep}
                      >
                        {q.confirmed ? <FileCheck2 /> : <MessageSquare />}
                        {nextLabel}
                      </Button>
                      <button
                        type="button"
                        className="ask"
                        aria-expanded={chatOpen}
                        onClick={focusCopilot}
                      >
                        <Sparkles size={15} />
                        Ask copilot about this quote
                        <ChevronRight size={15} />
                      </button>
                    </div>
                  </article>
                  {chatOpen && (
                    <section
                      ref={chatRef}
                      className="chatcard"
                      aria-label="Quote conversation"
                    >
                      {data.ai ? (
                        <Chat
                          key={q.id}
                          q={q}
                          matches={matches}
                          open={open}
                          confirm={confirm}
                        />
                      ) : (
                        <p className="chat-empty">
                          Set QUOTE_LLM_BASE_URL and QUOTE_MODEL in .env.local
                          and restart the app to connect your model server.
                        </p>
                      )}
                    </section>
                  )}
                </div>
              </section>
              <aside className="context-col">
                <article className="card summary">
                  <div className="summary-head">
                    <div className="sectitle">
                      <ClipboardList size={18} />
                      <h2>Quote details</h2>
                    </div>
                    {q.clarification && (
                      <button
                        className="textlink"
                        onClick={() => showDraft(q.clarification!)}
                      >
                        View clarification draft
                      </button>
                    )}
                  </div>
                  <dl>
                    <div>
                      <dt>Requested quantity</dt>
                      <dd>{q.quantity} units</dd>
                    </div>
                    <div>
                      <dt>Source records</dt>
                      <dd>{sources.length}</dd>
                    </div>
                    <div>
                      <dt>Current unit price</dt>
                      <dd>
                        {q.priceCents === null ? "—" : money(q.priceCents)}
                      </dd>
                    </div>
                    <div>
                      <dt>Quote total</dt>
                      <dd>
                        {q.priceCents === null
                          ? "—"
                          : money(q.priceCents * q.quantity)}
                      </dd>
                    </div>
                  </dl>
                </article>
                {q.confirmed && (
                  <article className="card">
                    <div className="cardhead">
                      <div className="sectitle">
                        <span className="iconbox">
                          <ClipboardList />
                        </span>
                        <h2>Quote line</h2>
                      </div>
                      <span className="chip good">
                        <Check />
                        Confirmed
                      </span>
                    </div>
                    <div className="lineitem">
                      <b>{q.confirmed.part}</b>
                      <span>Qty {q.quantity}</span>
                      <span>
                        Unit price{" "}
                        <strong>
                          {q.priceCents === null ? "—" : money(q.priceCents)}
                        </strong>
                      </span>
                    </div>
                    <p className="muted">
                      Last quoted unit price ·{" "}
                      {q.confirmed.lastCents === null
                        ? "Unavailable"
                        : money(q.confirmed.lastCents)}{" "}
                      (reference)
                    </p>
                    {q.approved && (
                      <a
                        href={"/api/quotes/" + q.id + "/pdf"}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open branded quote PDF <ArrowUpRight size={14} />
                      </a>
                    )}
                  </article>
                )}
                <article className="card">
                  <div className="cardhead">
                    <div className="sectitle">
                      <span className="iconbox">
                        <Mail />
                      </span>
                      <h2>Customer request</h2>
                    </div>
                    <span className="chip">
                      {q.channel === "Outlook" ? <Mail /> : <Phone />}
                      {q.channel}
                    </span>
                  </div>
                  <div className="mailmeta">
                    <div className="avatar">
                      {q.customer
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((s) => s[0])
                        .join("")}
                    </div>
                    <div>
                      <b>{q.customer}</b>
                      <small>{q.email}</small>
                    </div>
                  </div>
                  <p className="request">{q.notes}</p>
                  {q.evidence && (
                    <div className="reply">
                      <b>Reviewed product details</b>
                      <p className="preserve">{q.evidence}</p>
                    </div>
                  )}
                  {q.files.length > 0 && (
                    <div className="attachments">
                      {q.files.map((f) => (
                        <a
                          className="attachment"
                          key={f.url}
                          href={f.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {f.mime.startsWith("image/") ? (
                            <img
                              src={f.url}
                              alt="Customer attachment thumbnail"
                            />
                          ) : (
                            <FileText />
                          )}
                          <span>
                            {f.name}
                            <small>View original attachment</small>
                          </span>
                          <ArrowUpRight />
                        </a>
                      ))}
                    </div>
                  )}
                  {q.replies.map((r) => (
                    <div className="reply" key={r.id}>
                      <b>Customer reply</b>
                      <p>{r.text}</p>
                    </div>
                  ))}
                </article>
                <article className="card">
                  <div className="cardhead">
                    <div className="sectitle">
                      <span className="iconbox">
                        <ScanLine />
                      </span>
                      <h2>Product matches</h2>
                    </div>
                    <span className="muted">{matches.length} candidates</span>
                  </div>
                  <div className="matchlist">
                    {matches.map((m) => (
                      <div key={m.id} className="matchrow">
                        <div className="particon">
                          <Box />
                        </div>
                        <div className="matchinfo">
                          <b>{m.part}</b>
                          <p>{m.description}</p>
                          <small>{m.specs}</small>
                          <a href={m.url} target="_blank" rel="noreferrer">
                            <FileText />
                            {m.source}
                            <ArrowUpRight />
                          </a>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => open("sources")}
                        >
                          Review
                        </Button>
                      </div>
                    ))}
                    {!matches.length && (
                      <p>
                        No matching source found. Import an original order or
                        request specifications.
                      </p>
                    )}
                  </div>
                </article>
              </aside>
            </div>
          </>
        ) : (
          <section className="card">
            <label className="search">
              <Search />
              <input
                placeholder={
                  tab === "Quote queue"
                    ? "Search quotes…"
                    : "Search verified records…"
                }
                aria-label="Search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {tab === "Quote queue"
              ? data.quotes
                  .filter((v) =>
                    (v.title + " " + v.customer + " " + quoteNo(v))
                      .toLowerCase()
                      .includes(query.toLowerCase()),
                  )
                  .map((v) => (
                    <button
                      key={v.id}
                      className="listrow"
                      onClick={() => switchQuote(v)}
                    >
                      <span>
                        <b>{v.title}</b>
                        <small>
                          {quoteNo(v)} · {v.customer}
                          {v.sample ? " · Sample" : ""}
                        </small>
                      </span>
                      <span>{stateName(v)}</span>
                      <ChevronRight />
                    </button>
                  ))
              : data.records
                  .filter((r) =>
                    (
                      r.customer +
                      " " +
                      r.reference +
                      " " +
                      r.part +
                      " " +
                      r.specs
                    )
                      .toLowerCase()
                      .includes(query.toLowerCase()),
                  )
                  .map((r) => (
                    <a
                      className="listrow"
                      href={r.original.url}
                      key={r.id}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <FileText />
                      <span>
                        <b>
                          {r.reference} · {r.part}
                        </b>
                        <small>
                          {r.customer} · {readableDate(r.date)}
                          {r.sample ? " · Sample" : ""}
                        </small>
                      </span>
                      <ArrowUpRight />
                    </a>
                  ))}
          </section>
        )}
      </main>
      {panel && (
        <Dialog
          key={panel}
          wide={panel === "scan"}
          title={
            {
              new: "Start a quote",
              scan: "Review paper records",
              clarification: "Clarification draft",
              pricing: "Quote pricing",
              sources: "Review product matches",
              draft: "Prepared email",
              reply: "Customer clarification",
            }[panel]
          }
          close={() => {
            if (!busy) setPanel(null);
          }}
        >
          {panel === "new" && (
            <Intake
              data={data}
              done={(r) => {
                changeQuote(r);
                switchQuote(r);
              }}
            />
          )}
          {panel === "scan" && (
            <RecordImport
              ai={data.ai}
              saved={(r) =>
                setData((d) => ({
                  ...d,
                  records: [r, ...d.records.filter((v) => v.id !== r.id)],
                }))
              }
            />
          )}
          {panel === "sources" && (
            <div className="stack">
              {q.replies.length > 0 && (
                <div className="reply">
                  <b>Customer reply</b>
                  <p>{q.replies.at(-1)?.text}</p>
                </div>
              )}
              {matches.map((m) => (
                <div className="sourcecard" key={m.id}>
                  <b>{m.part}</b>
                  <p>{m.specs}</p>
                  <div className="actions">
                    <a href={m.url} target="_blank" rel="noreferrer">
                      {m.source} ↗
                    </a>
                    {m.catalogUrl !== m.url && m.catalogUrl && (
                      <a href={m.catalogUrl} target="_blank" rel="noreferrer">
                        Watlow catalog ↗
                      </a>
                    )}
                  </div>
                  <Button
                    disabled={
                      busy ||
                      !!q.confirmed ||
                      unresolved ||
                      (!!q.clarification && !q.replies.length)
                    }
                    onClick={() => confirm(m.id)}
                  >
                    {q.confirmed?.id === m.id
                      ? "Confirmed"
                      : "Confirm " + m.part}
                  </Button>
                </div>
              ))}
              {!q.confirmed &&
                !q.clarification &&
                (unresolved || !matches.length) && (
                  <Button onClick={() => open("clarification")}>
                    Draft clarification
                  </Button>
                )}
            </div>
          )}
          {panel === "clarification" && (
            <div className="form">
              <p>
                To <b>{q.email}</b>
              </p>
              <label>
                Reply text
                <textarea
                  rows={7}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <Button
                disabled={busy || !note.trim()}
                onClick={async () => {
                  const r = await act("clarify", { body: note });
                  if (r?.clarification) showDraft(r.clarification);
                }}
              >
                {q.sample
                  ? "Save sample clarification draft"
                  : "Create Outlook clarification draft"}
              </Button>
            </div>
          )}
          {panel === "reply" && (
            <div className="form">
              {q.sample ? (
                <p>
                  Load the sample customer’s 6-inch clarification to continue
                  the walkthrough.
                </p>
              ) : q.conversationId ? (
                <p>
                  Check this Outlook conversation for a reply from {q.email}.
                </p>
              ) : (
                <label>
                  Customer’s reply
                  <textarea
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
              )}
              <Button
                disabled={
                  busy || (!q.sample && !q.conversationId && !note.trim())
                }
                onClick={async () => {
                  const r = await act("reply", { text: note });
                  if (r?.replies.length) setPanel("sources");
                  else if (r)
                    setErr("No customer reply in this conversation yet.");
                }}
              >
                {q.sample
                  ? "Load sample reply"
                  : q.conversationId
                    ? "Check Outlook thread"
                    : "Record reply"}
              </Button>
            </div>
          )}
          {panel === "pricing" &&
            (q.confirmed ? (
              <div className="form">
                <p>
                  {q.confirmed.part} · Quantity {q.quantity}
                </p>
                <p>
                  Last quoted price (reference){" "}
                  <b>
                    {q.confirmed.lastCents === null
                      ? "Unavailable"
                      : money(q.confirmed.lastCents)}
                  </b>
                </p>
                {!q.approved && (
                  <form
                    className="form"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const r = await act("cost", {
                        costCents: Math.round(Number(cost) * 100),
                        markup: Number(markup),
                      });
                      if (r) setPrice((r.priceCents! / 100).toFixed(2));
                    }}
                  >
                    <div className="two">
                      <label>
                        Current supplier unit cost ($)
                        <input
                          required
                          type="number"
                          min=".01"
                          step=".01"
                          value={cost}
                          onChange={(e) => setCost(e.target.value)}
                        />
                      </label>
                      <label>
                        Markup (%)
                        <input
                          required
                          type="number"
                          min="0"
                          max="1000"
                          step=".01"
                          value={markup}
                          onChange={(e) => setMarkup(e.target.value)}
                        />
                      </label>
                    </div>
                    <Button variant="outline" disabled={busy}>
                      Confirm cost and suggest price
                    </Button>
                  </form>
                )}
                {q.costCents !== null && !q.approved && (
                  <form
                    className="form"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const r = await act("approve", {
                        priceCents: Math.round(Number(price) * 100),
                      });
                      if (r) {
                        setPanel(null);
                      }
                    }}
                  >
                    <label>
                      Quoted unit price ($)
                      <input
                        required
                        type="number"
                        min=".01"
                        step=".01"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                      />
                    </label>
                    <p>
                      Quote total{" "}
                      <b>
                        {money(Math.round(Number(price) * 100) * q.quantity)}
                      </b>
                    </p>
                    <Button
                      disabled={
                        busy ||
                        Math.round(Number(cost) * 100) !== q.costCents ||
                        Number(markup) !== q.markup
                      }
                    >
                      Approve quote
                    </Button>
                  </form>
                )}
              </div>
            ) : (
              <p>Confirm the part before setting a price.</p>
            ))}
          {panel === "draft" && draft && (
            <div className="form">
              <span className="chip">
                {draft.sample ? "Sample mailbox draft" : "Outlook draft"}
              </span>
              <p>
                To <b>{q.email}</b>
              </p>
              <p className="preserve">{draft.body}</p>
              {draft.kind === "quote" && (
                <a
                  href={"/api/quotes/" + q.id + "/pdf"}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Paperclip size={14} /> {quoteNo(q)}.pdf
                </a>
              )}
              {draft.url && (
                <a
                  className="primarylink"
                  href={draft.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  Edit in Outlook
                </a>
              )}
              {draft.sample && (
                <small>
                  The sample is stored in this workspace. Live drafts open in
                  the owner’s Outlook mailbox for editing and sending.
                </small>
              )}
            </div>
          )}

          {busy && <p role="status">Saving…</p>}
          {err && (
            <p role="alert" className="error">
              {err}
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}
