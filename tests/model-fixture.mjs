import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const port = Number(process.env.PORT || 3188);

// Instrumentation only: records inference count & raw outbound message arrays for test assertions.
// Never used to answer prompts — every reply is computed strictly from the current HTTP request.
let inferenceCalls = 0;
let recordedRequests = [];
let chunkDelayMs = 0;
let extractOverride = null;
let customerMisbehave = null;

function sleepAbortable(ms, req) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.off("close", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    req.once("close", done);
  });
}

function messageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join(" ");
  }
  return "";
}

function extractNicknameFromMessage(text) {
  const patterns = [
    /internal job nickname(?:\s+for\s+this\s+quote)?\s*(?:is|:)\s*[“"']?([A-Za-z0-9][A-Za-z0-9 -]{2,48}?)[”"']?(?:[.!?\n]|$)/i,
    /job nickname(?:\s+for\s+this\s+quote)?\s*(?:is|:)\s*[“"']?([A-Za-z0-9][A-Za-z0-9 -]{2,48}?)[”"']?(?:[.!?\n]|$)/i,
    /nickname\s+(?:is|:)\s*[“"']?([A-Za-z0-9][A-Za-z0-9 -]{2,48}?)[”"']?(?:[.!?\n]|$)/i,
  ];
  for (const re of patterns) {
    const match = text.match(re);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function isNicknameRecallQuestion(text) {
  return /\bwhat\b.*\bnickname\b/i.test(text);
}

function isNicknameStatement(text) {
  return !isNicknameRecallQuestion(text) && extractNicknameFromMessage(text) !== null;
}

function buildSearchArgs(userText) {
  const args = { query: userText };
  if (
    /\b(?:check|search|look\s*up|in|from)\s+(?:the\s+)?(?:watlow\s+)?catalog\b|\bcatalog\s+only\b|\bexplicit\s+catalog\b/i.test(
      userText,
    )
  ) {
    args.scope = "catalog";
  } else if (/\bhistory\s+only\b/i.test(userText)) {
    args.scope = "history_only";
  } else if (/\bboth\s+history\s+and\s+catalog\b/i.test(userText)) {
    args.scope = "all";
  } else {
    args.scope = "history_first";
  }

  const partMatch = userText.match(
    /\b([A-Z]{1,4}\d[A-Z0-9]*-[A-Z0-9]+|[A-Z]{2,4}-\d{3,})\b/,
  );
  if (partMatch && !/^(?:NLM|Q)-\d+/i.test(partMatch[1])) {
    args.partNumber = partMatch[1];
  }

  const voltMatch = userText.match(/\b(\d{2,4})\s*(?:v(?:ac|dc)?|volts?)\b/i);
  if (voltMatch) {
    args.voltage = Number(voltMatch[1]);
    args.voltageCertainty =
      /\b(?:i\s+think|think|thought|maybe|probably|might|unsure|not\s+sure|approx)\b/i.test(
        userText,
      )
        ? "clue"
        : "firm";
  }

  return args;
}

function extractAppContext(messages) {
  for (const m of messages) {
    if (m.role !== "system" && m.role !== "developer") continue;
    const text = messageText(m.content);
    const marker = text.indexOf('{"quoteId"');
    if (marker === -1) continue;
    const slice = text.slice(marker);
    let depth = 0;
    let inStr = false;
    let escape = false;
    for (let i = 0; i < slice.length; i++) {
      const ch = slice[i];
      if (inStr) {
        if (escape) escape = false;
        else if (ch === "\\") escape = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            try {
              return JSON.parse(slice.slice(0, i + 1));
            } catch {
              break;
            }
          }
        }
      }
    }
  }
  return null;
}

function extractCustomerContext(messages) {
  for (const m of messages) {
    if (m.role !== "system" && m.role !== "developer") continue;
    const text = messageText(m.content);
    const marker = text.indexOf('{"currentDraft"');
    if (marker === -1) continue;
    const slice = text.slice(marker);
    let depth = 0;
    let inStr = false;
    let escape = false;
    for (let i = 0; i < slice.length; i++) {
      const ch = slice[i];
      if (inStr) {
        if (escape) escape = false;
        else if (ch === "\\") escape = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            try {
              return JSON.parse(slice.slice(0, i + 1));
            } catch {
              break;
            }
          }
        }
      }
    }
  }
  return null;
}

function parseCustomerQuantity(text) {
  const numMatch = text.match(
    /\b(\d+)\s+(?:of\s+(?:those|these|the)\s+)?(?:more|units?|heaters?|pieces?|cartridge|watlow|mpi|melt|pressure|transmitters?|transducers?|sensors?)\b/i,
  );
  if (numMatch) return Number(numMatch[1]);
  const words = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
  };
  for (const [word, num] of Object.entries(words)) {
    if (
      new RegExp(
        `\\b(?:need|quote\\s+me|want|order|buy|save)\\s+${word}\\b|\\b${word}\\s+(?:of\\s+(?:those|these|the)\\s+)?(?:more|units?|heaters?|watlow|cartridge|mpi|melt|pressure|transmitters?|transducers?|sensors?)\\b`,
        "i",
      ).test(text)
    ) {
      return num;
    }
  }
  return null;
}

function buildCustomerDraftUpdateArgs(text) {
  const suggestOnlyMatch = text.match(
    /\bsuggest\s+only\s+(G\d[A-Z]\d{2}-[A-Z0-9]+)\b/i,
  );
  if (suggestOnlyMatch) {
    return { suggestedCatalogPart: suggestOnlyMatch[1].toUpperCase() };
  }

  const suggestWithLengthMatch = text.match(
    /\bsuggest\s+(G\d[A-Z]\d{2}-[A-Z0-9]+)\s+with\s+length\s+(4|6)\s*(?:-?\s*(?:inch(?:es)?|in\b))/i,
  );
  if (suggestWithLengthMatch) {
    return {
      length: {
        value: `${suggestWithLengthMatch[2]} in`,
        certainty: "confirmed",
      },
      suggestedCatalogPart: suggestWithLengthMatch[1].toUpperCase(),
    };
  }

  const args = {};
  const qty = parseCustomerQuantity(text);
  if (qty !== null) args.quantity = qty;

  if (/\bmpi\b/i.test(text)) args.manufacturer = "MPI";
  else if (/\bwatlow\b/i.test(text)) args.manufacturer = "Watlow";

  const skuMatch = text.match(
    /\b(?:part(?:\s+number)?|p\/n|sku)\s*[:#-]?\s*([A-Z0-9][A-Z0-9./-]{3,})\b/i,
  );
  if (
    skuMatch &&
    /\d/.test(skuMatch[1]) &&
    !/^Q-\d+/i.test(skuMatch[1])
  ) {
    args.partNumber = skuMatch[1].replace(/[.,;!?]+$/, "");
  }

  if (/\bmolding\s+press\b/i.test(text)) args.machine = "Molding press";
  if (/\bworn\s+off|unreadable|can['’]?t\s+read\s+(?:the\s+)?part\b/i.test(text)) {
    args.partNumberUnknown = true;
  }
  if (/\blast\s+year|last\s+time|bought\s+.*before|previous\s+order\b/i.test(text)) {
    args.earlierOrderRef = "Previous molding press heater order from last year";
  }

  const voltMatch = text.match(/\b(\d{2,4})\s*v(?:ac|dc|olts?)?\b/i);
  if (voltMatch) {
    const uncertain =
      /\b(?:i\s+think|think|thought|probably|maybe|not\s+sure|believe|guess)\b/i.test(
        text,
      );
    args.voltage = {
      value: `${voltMatch[1]} V`,
      certainty: uncertain ? "uncertain" : "confirmed",
      ...(uncertain ? { note: `Customer said: I think they were ${voltMatch[1]}V` } : {}),
    };
  }

  if (/\b(?:i['’]?m\s+)?not\s+sure\b|\bunsure\b|\bdon['’]?t\s+know\b/i.test(text)) {
    args.length = {
      value: "Unknown",
      certainty: "unknown",
      note: "Customer not sure of heater length",
    };
    args.suggestedCatalogPart = null;
  } else {
    const lenMatch = text.match(/\b(4|6)\s*-?\s*(?:inch(?:es)?|in\b)/i);
    if (lenMatch) {
      args.length = {
        value: `${lenMatch[1]} in`,
        certainty: "confirmed",
      };
      args.suggestedCatalogPart = lenMatch[1] === "6" ? "G6A92-L12" : "G4A87-L12";
    }
  }

  const emailMatch = text.match(/\b([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b/i);
  if (emailMatch) args.contactEmail = emailMatch[1];

  const nameMatch = text.match(/\bmy\s+name\s+is\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i);
  if (nameMatch) args.contactName = nameMatch[1].trim();

  if (/\band\s+also\s+(?:a|some|two|three)\b|\bthermocouple\b.*\bheater\b|\bheater\b.*\bthermocouple\b/i.test(text)) {
    args.multipleItemsFlagged = true;
    args.additionalItemsNote = text;
  }

  if (
    /\bcartridge|firerod|transmitter|transducer|melt\s+pressure\b/i.test(text) &&
    text.length > 35 &&
    !/^it was the (?:4|6)-inch heater\.?$/i.test(text.trim())
  ) {
    args.description = text;
  }

  if (customerMisbehave && typeof customerMisbehave === "object") {
    Object.assign(args, customerMisbehave);
  }

  return args;
}

function isReviewPartPrompt(userText) {
  return (
    userText.includes("Use review_part to show the owner") ||
    /\bshow me the part the customer chose\b/i.test(userText) ||
    /\b(?:confirm the (?:part|customer['’]?s choice)|so i can confirm it)\b/i.test(
      userText,
    )
  );
}

function isClarificationDraftPrompt(userText) {
  return /\b(?:draft\s+(?:that|the|a)\s+(?:question|clarification|email|reply|message)|draft\s+clarification|open\s+(?:the\s+)?clarification\s+draft)\b/i.test(
    userText,
  );
}

function isPricingOpenPrompt(userText) {
  return /\b(?:open\s+(?:the\s+)?pricing|open\s+quote\s+pricing)\b/i.test(
    userText,
  );
}

function isComparePrompt(userText) {
  return (
    userText.includes("Compare the candidate parts") ||
    /\b(?:show\s+me\s+(?:both\s+orders|the\s+matching\s+parts?)|compare\s+the\s+(?:matching\s+parts?|matches)|both\s+orders)\b/i.test(
      userText,
    )
  );
}

function isMissingInfoPrompt(userText) {
  return /\b(?:what\s+is\s+missing|what\s+information\s+is\s+still\s+needed|what\s+pricing\s+or\s+delivery|what\s+details\s+do\s+we\s+still\s+need|what\s+do\s+we\s+need\s+to\s+ask|what\s+should\s+i\s+do\s+next)\b/i.test(
    userText,
  );
}

function isSearchPrompt(userText) {
  if (
    isComparePrompt(userText) ||
    isReviewPartPrompt(userText) ||
    isClarificationDraftPrompt(userText) ||
    isPricingOpenPrompt(userText) ||
    isMissingInfoPrompt(userText)
  ) {
    return false;
  }
  if (isNicknameRecallQuestion(userText) || isNicknameStatement(userText)) {
    return false;
  }
  return (
    /\b(?:did we sell|search|find|look\s*up|other orders?|prior orders?|order history|approved quotes?|catalog|catalogue|handwritten|another\b|sold\b|history|records?|480\s*v|120\s*v|immersion)\b/i.test(
      userText,
    ) ||
    /\b(?:G4A87-L12|G6A92-L12|[A-Z]{2,4}-\d{3,})\b/.test(userText)
  );
}

function summarizeNextStepReply(appCtx) {
  const candidates = Array.isArray(appCtx?.candidates) ? appCtx.candidates : [];
  const nextBtn = appCtx?.primaryNextStepButton || "Draft clarification";
  const partsDesc = candidates
    .map((c) => `${c.part} (${c.source}${c.specs ? `, ${c.specs}` : ""})`)
    .join(" and ");
  const lengths = [
    ...new Set(
      candidates
        .map((c) => c.specs?.match(/(\d+(?:\.\d+)?)\s*in long/i)?.[1])
        .filter(Boolean),
    ),
  ].sort((a, b) => Number(a) - Number(b));
  const voltages = [
    ...new Set(
      candidates
        .map((c) => c.specs?.match(/(\d+)\s*V/i)?.[1])
        .filter(Boolean),
    ),
  ];

  if (appCtx?.confirmed) {
    if (appCtx.confirmedCostCents === null) {
      return `${appCtx.confirmed.part} (Qty ${appCtx.quantity}) is confirmed, and the selling price is still blank. Use ${nextBtn} to enter today's supplier unit cost.`;
    }
    return `${appCtx.confirmed.part} is priced. Use ${nextBtn} when ready.`;
  }

  if (appCtx?.conflict?.summary) {
    return `${appCtx.conflict.summary} Click ${nextBtn} to inspect the original document and resolve the discrepancy.`;
  }

  if (appCtx?.resolvedPart && !appCtx?.needsClarification) {
    const resolvedCandidate = candidates.find(
      (c) => c.part === appCtx.resolvedPart,
    );
    const ref = resolvedCandidate?.source
      ? ` (${resolvedCandidate.source})`
      : "";
    const lead =
      appCtx?.resolvedOrigin === "customer_selection"
        ? `The customer selected ${appCtx.resolvedPart}${ref}`
        : `The customer's reply points to ${appCtx.resolvedPart}${ref}`;
    return `${lead}. Click Review the customer’s choice or ${nextBtn} to confirm this part for Qty ${appCtx.quantity} (leaving the selling price blank until current cost is confirmed).`;
  }

  const sharedVoltNote =
    voltages.length === 1 && candidates.length > 1
      ? ` Both prior orders (${partsDesc}) list ${voltages[0]} V.`
      : partsDesc
        ? ` Matching sources: ${partsDesc}.`
        : "";
  const lengthQuestion =
    lengths.length === 2
      ? ` We still need to confirm whether the customer needs the ${lengths[0]}-inch or ${lengths[1]}-inch heater.`
      : " We still need the missing heater specifications to confirm the exact part.";

  if (appCtx?.awaitingCustomerReply) {
    const hasReplies =
      Array.isArray(appCtx.replies) && appCtx.replies.length > 0;
    const pendingNote = hasReplies
      ? "The customer's latest reply still leaves the part pending identification."
      : "A clarification draft has already been saved and we are waiting for the customer's reply.";
    return `${pendingNote}${sharedVoltNote}${lengthQuestion} Use ${nextBtn} when a reply arrives (or View clarification draft to review the saved message).`;
  }

  return `Identification is still pending.${sharedVoltNote}${lengthQuestion} Click ${nextBtn} to open the editable clarification draft — you stay in control of editing, creating the Outlook draft, and sending it.`;
}

function summarizeSearchToolResult(rawContent) {
  let parsed;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    return "Source search failed: unreadable server response.";
  }
  if (!parsed || parsed.ok === false || parsed.status === "error") {
    return (
      "Source search failed: " +
      (parsed?.error || "Could not search sources.")
    );
  }
  if (!Array.isArray(parsed.results) || parsed.results.length === 0) {
    return `No matching sources found for ${parsed.customer}. ${parsed.note || ""}`.trim();
  }
  const lines = parsed.results.map((item) => {
    const bits = [
      item.originalLabel,
      item.part || "part number unlisted",
    ];
    if (typeof item.historicalUnitPriceCents === "number") {
      bits.push(
        `historical price $${(item.historicalUnitPriceCents / 100).toFixed(2)} (ref only)`,
      );
    }
    if (Array.isArray(item.conflicts) && item.conflicts.length > 0) {
      bits.push(item.conflicts[0]);
    }
    if (Array.isArray(item.missingSpecs) && item.missingSpecs.length > 0) {
      bits.push(`missing ${item.missingSpecs.join(", ")}`);
    }
    return `- ${bits.join(" · ")}`;
  });
  return `Found ${parsed.results.length} source(s) for ${parsed.customer}:\n${lines.join("\n")}`;
}

// Only the inference server is simulated. Requests, CopilotKit tools and the UI are real.
const server = createServer(async (req, res) => {
  if (req.url === "/health") return void res.end("ready");
  if (req.method === "GET" && req.url === "/stats") {
    return void res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(
        JSON.stringify({
          inferenceCalls,
          requests: recordedRequests,
        }),
      );
  }
  if (req.method === "POST" && req.url === "/reset-stats") {
    inferenceCalls = 0;
    recordedRequests = [];
    chunkDelayMs = 0;
    extractOverride = null;
    customerMisbehave = null;
    return void res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ ok: true }));
  }
  if (req.method === "POST" && req.url === "/config") {
    const bodyChunks = [];
    for await (const chunk of req) bodyChunks.push(chunk);
    const cfg = JSON.parse(Buffer.concat(bodyChunks).toString() || "{}");
    if (typeof cfg.chunkDelayMs === "number" && cfg.chunkDelayMs >= 0) {
      chunkDelayMs = cfg.chunkDelayMs;
    }
    if ("extractOverride" in cfg) {
      extractOverride = cfg.extractOverride ?? null;
    }
    if ("customerMisbehave" in cfg) {
      customerMisbehave = cfg.customerMisbehave ?? null;
    }
    return void res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(
        JSON.stringify({
          ok: true,
          chunkDelayMs,
          extractOverride,
          customerMisbehave,
        }),
      );
  }
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    return void res.writeHead(404).end();
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString());
  if (
    request.model !== "quote-fixture" ||
    req.headers.authorization !== "Bearer fixture-key"
  ) {
    return void res.writeHead(401).end("Expected this server's model and key.");
  }

  inferenceCalls += 1;
  recordedRequests.push({
    timestamp: new Date().toISOString(),
    stream: Boolean(request.stream),
    tools: Array.isArray(request.tools)
      ? request.tools.map((t) => t.function?.name).filter(Boolean)
      : [],
    messages: request.messages,
  });

  const context = JSON.stringify(request.messages);
  if (!request.stream) {
    if (
      request.response_format?.json_schema?.name === "customer_upload_extract"
    ) {
      const userContent = request.messages
        .filter((m) => m.role === "user")
        .map((m) => messageText(m.content))
        .join("\n");
      const hasG4 = /G4A87-L12/i.test(userContent);
      const has240 = /240\s*V/i.test(userContent);
      const fields = {
        manufacturer: /watlow/i.test(userContent) ? "Watlow" : "",
        partNumber: hasG4 ? "G4A87-L12" : "",
        description: /cartridge|firerod/i.test(userContent)
          ? "Watlow FIREROD cartridge heater"
          : "",
        machine: /molding\s+press/i.test(userContent) ? "Molding press" : "",
        voltage: has240 ? "240 V" : "",
        wattage: /250\s*W/i.test(userContent) ? "250 W" : "",
        length: /4\s*in/i.test(userContent)
          ? "4 in"
          : /6\s*in/i.test(userContent)
            ? "6 in"
            : "",
        diameter: /0\.375|3\/8/i.test(userContent) ? "0.375 in" : "",
        earlierOrderRef: /NLM-1041/i.test(userContent) ? "NLM-1041" : "",
        quantity: "",
        uncertainNote: hasG4
          ? ""
          : "No clearly readable part number found; blurry details remain unknown.",
      };
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: "customer-extract",
          object: "chat.completion",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: JSON.stringify(fields) },
            },
          ],
        }),
      );
      return;
    }

    if (request.messages.some((m) => typeof m.content !== "string")) {
      return void res
        .writeHead(400)
        .end("Expected locally transcribed source text.");
    }
    const userText = request.messages
      .filter((m) => m.role === "user")
      .map((m) => messageText(m.content))
      .join("\n");

    let fields;
    if (context.includes("NLM-1041") && context.includes("G4A87-L12")) {
      fields = {
        customer: "Northline Molding",
        manufacturer: "Watlow",
        part: "G4A87-L12",
        description: "Cartridge heater",
        machine: "Molding press",
        specs: "240 V",
        reference: "NLM-1041",
        date: "2025-11-06",
        // A malformed model value should still resolve to the labeled historical price in the PDF.
        lastPrice: "https://example.invalid/product",
        quantity: "2",
        title: "Molding press heaters",
        notes: "",
      };
    } else if (userText.trim()) {
      const partMatch = userText.match(
        /\b(G\d[A-Z]\d{2}-[A-Z0-9]+|PT\d{3,}[A-Z0-9./-]*|MPI-[A-Z0-9./-]+)\b/i,
      );
      const customerMatch = userText.match(
        /^([A-Z][A-Za-z0-9 &.-]{2,48}?)\s+called\b/i,
      );
      const pressMatch = userText.match(/\b(press\s*#?\s*\d+)\b/i);
      const specsBits = [];
      const vMatch = userText.match(/\b(\d{2,4}\s*V(?:AC|DC)?)\b/i);
      const wMatch = userText.match(/\b(\d{2,5}\s*W)\b/i);
      if (vMatch) specsBits.push(vMatch[1]);
      if (wMatch) specsBits.push(wMatch[1]);
      fields = {
        customer: customerMatch ? customerMatch[1].trim() : "",
        manufacturer: /\bmpi\b/i.test(userText)
          ? "MPI"
          : /\bwatlow\b/i.test(userText)
            ? "Watlow"
            : "",
        part: partMatch ? partMatch[1] : "",
        description: /cartridge\s+heaters?/i.test(userText)
          ? "Cartridge heaters"
          : /transmitter/i.test(userText)
            ? "Melt pressure transmitter"
            : /heaters?/i.test(userText)
              ? "Heater"
              : "",
        machine: pressMatch ? pressMatch[1] : "",
        specs: specsBits.join(", "),
        reference: "",
        date: "",
        lastPrice: "",
        // Simulate live rehearsal failures unless overridden: blank for word counts, wrong "2" for press 2.
        quantity: pressMatch && /\b3\b/.test(userText) ? "2" : "",
        title: partMatch
          ? `${/\bwatlow\b/i.test(userText) ? "Watlow " : ""}${partMatch[1]} cartridge heaters`
          : "Phone quote request",
        notes: userText,
      };
    } else {
      return void res
        .writeHead(400)
        .end("Expected locally transcribed source text.");
    }
    if (extractOverride && typeof extractOverride === "object") {
      Object.assign(fields, extractOverride);
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        id: "extract",
        object: "chat.completion",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: { role: "assistant", content: JSON.stringify(fields) },
          },
        ],
      }),
    );
    return;
  }

  const hasCustomerUpdateTool = request.tools?.some(
    (t) => t.function?.name === "update_request_draft",
  );
  const hasPublicCatalogTool = request.tools?.some(
    (t) => t.function?.name === "lookup_public_catalog",
  );
  const hasCustomerHistoryTool = request.tools?.some(
    (t) => t.function?.name === "lookup_customer_requests",
  );

  if (hasCustomerUpdateTool) {
    const customerCtxPrecheck = extractCustomerContext(request.messages);
    const uploadedNames = (
      customerCtxPrecheck?.currentDraft?.attachments ?? []
    ).map((a) => String(a?.name ?? ""));
    const customerUploadedSamplePdf = uploadedNames.some((n) =>
      /NLM-1041|NLM-1086/i.test(n),
    );
    // Enforce zero owner-only field leakage into customer model input.
    const ownerLeakPattern = customerUploadedSamplePdf
      ? /\b(?:confirmedCostCents|markupPercent|quotedUnitCents|costCents|priceCents|history-NLM-|lastCents|search_quote_sources|review_part|compare_parts)\b/
      : /\b(?:confirmedCostCents|markupPercent|quotedUnitCents|costCents|priceCents|history-NLM-|NLM-1041|NLM-1086|lastCents|search_quote_sources|review_part|compare_parts)\b/;
    if (ownerLeakPattern.test(context)) {
      return void res
        .writeHead(422)
        .end("Owner-only field leaked into customer model request.");
    }

    let lastUserIdx = -1;
    for (let i = request.messages.length - 1; i >= 0; i--) {
      if (request.messages[i].role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    const lastUserText =
      lastUserIdx >= 0 ? messageText(request.messages[lastUserIdx].content) : "";
    const turnMessages =
      lastUserIdx >= 0 ? request.messages.slice(lastUserIdx + 1) : [];
    const toolMessagesInTurn = turnMessages.filter((m) => m.role === "tool");
    const customerCtx = extractCustomerContext(request.messages);
    const currentDraft = customerCtx?.currentDraft ?? {};
    const liveQty =
      typeof currentDraft.quantity === "number" ? currentDraft.quantity : 1;

    const id = randomUUID();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (chunkDelayMs > 0) {
      await sleepAbortable(chunkDelayMs, req);
      if (res.destroyed || res.writableEnded) return;
    }
    function emitCustomer(delta, finish_reason = null) {
      res.write(
        "data: " +
          JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created: 1,
            model: request.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    }

    const calledTools = [];
    const toolResultByName = {};
    const toolCallIdToName = {};
    for (const msg of turnMessages) {
      if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (tc.function?.name) {
            calledTools.push(tc.function.name);
            toolCallIdToName[tc.id] = tc.function.name;
          }
        }
      }
      if (msg.role === "tool" && msg.tool_call_id && toolCallIdToName[msg.tool_call_id]) {
        toolResultByName[toolCallIdToName[msg.tool_call_id]] = messageText(msg.content);
      }
    }

    const isPastRequestPrompt =
      hasCustomerHistoryTool &&
      /\b(?:from\s+my\b.*\b(?:request|quote)|(?:look\s*up|check|find|show)\s+my\s+(?:[\w-]+\s+){0,3}(?:request|quote)|my\s+(?:molding\s+press|previous|earlier|last|saved|mpi|watlow)\s+(?:[\w-]+\s+){0,3}(?:request|quote)|previous\s+(?:quote|request)|earlier\s+(?:quote|request)|saved\s+(?:requests?|quotes?)|quote\s+me\s+.*from\s+my|like\s+my\s+previous|Q-\d{4})\b/i.test(
        lastUserText,
      );

    if (toolMessagesInTurn.length === 0) {
      if (isPastRequestPrompt) {
        emitCustomer({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_hist_" + id,
              type: "function",
              function: {
                name: "lookup_customer_requests",
                arguments: JSON.stringify({
                  query: lastUserText,
                  ...(/\bmolding\s+press\b/i.test(lastUserText)
                    ? { machine: "Molding press" }
                    : {}),
                }),
              },
            },
          ],
        });
        emitCustomer({}, "tool_calls");
      } else if (/\breview\b.*\brequest\b|\btake me to review\b|\bopen review\b/i.test(lastUserText)) {
        emitCustomer({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_" + id,
              type: "function",
              function: {
                name: "open_intake_control",
                arguments: JSON.stringify({ target: "review_summary" }),
              },
            },
          ],
        });
        emitCustomer({}, "tool_calls");
      } else if (/\bread\b.*\b(?:photo|attachment|pdf|document)\b|\binspect\b.*\b(?:photo|attachment)\b/i.test(lastUserText)) {
        emitCustomer({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_" + id,
              type: "function",
              function: {
                name: "inspect_customer_uploads",
                arguments: JSON.stringify({}),
              },
            },
          ],
        });
        emitCustomer({}, "tool_calls");
      } else if (
        /\bhow many\b|\bconfirm my (?:quantity|details)\b|\bwhat(?:'s| is) my quantity\b|\bsummarize\b/i.test(
          lastUserText,
        )
      ) {
        const voltNote = currentDraft.voltage?.value
          ? ` with ${currentDraft.voltage.value}${currentDraft.voltage.provenance === "customer_uncertain" ? " (marked uncertain)" : ""}`
          : "";
        const lenNote = currentDraft.lengthValue?.value
          ? currentDraft.lengthValue.provenance === "unknown"
            ? " and length marked for our team to verify"
            : ` and ${currentDraft.lengthValue.value} length`
          : "";
        const diaNote = currentDraft.diameterValue?.value
          ? `, ${currentDraft.diameterValue.value} diameter`
          : "";
        emitCustomer({
          role: "assistant",
          content: `Your request currently has quantity ${liveQty}${voltNote}${lenNote}${diaNote}. Our team will check any earlier order reference and verify final part fit after you submit. Open Review & submit when you’re ready to click Submit quote request.`,
        });
        emitCustomer({}, "stop");
      } else {
        const updateArgs = buildCustomerDraftUpdateArgs(lastUserText);
        if (Object.keys(updateArgs).length > 0) {
          emitCustomer({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_" + id,
                type: "function",
                function: {
                  name: "update_request_draft",
                  arguments: JSON.stringify(updateArgs),
                },
              },
            ],
          });
          emitCustomer({}, "tool_calls");
        } else {
          emitCustomer({
            role: "assistant",
            content: `Thanks — I have your request noted for quantity ${liveQty}. You can share any additional details here, use Add photo or document, or open Enter details directly.`,
          });
          emitCustomer({}, "stop");
        }
      }
    } else if (
      calledTools.includes("lookup_customer_requests") &&
      !calledTools.includes("update_request_draft")
    ) {
      let parsedHist = null;
      try {
        parsedHist = JSON.parse(toolResultByName.lookup_customer_requests || "{}");
      } catch {}
      const firstHit = Array.isArray(parsedHist?.results)
        ? parsedHist.results[0]
        : null;
      if (firstHit) {
        const qtyFromPrompt = parseCustomerQuantity(lastUserText) ?? firstHit.quantity ?? 2;
        const voltSpec = Array.isArray(firstHit.specs)
          ? firstHit.specs.find((s) => s.label === "Voltage")
          : null;
        const draftArgs = {
          quantity: qtyFromPrompt,
          ...(firstHit.manufacturer ? { manufacturer: firstHit.manufacturer } : {}),
          ...(firstHit.machine ? { machine: firstHit.machine } : {}),
          earlierOrderRef: `Based on previous quote request ${firstHit.reference}`,
          ...(voltSpec
            ? {
                voltage: {
                  value: voltSpec.value,
                  certainty:
                    voltSpec.certainty === "uncertain"
                      ? "uncertain"
                      : voltSpec.certainty === "unknown"
                        ? "unknown"
                        : "confirmed",
                },
              }
            : {}),
          ...(firstHit.confirmedPartNumber || firstHit.requestedPartNumber
            ? {
                suggestedCatalogPart:
                  firstHit.confirmedPartNumber || firstHit.requestedPartNumber,
              }
            : {}),
        };
        emitCustomer({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_upd_hist_" + id,
              type: "function",
              function: {
                name: "update_request_draft",
                arguments: JSON.stringify(draftArgs),
              },
            },
          ],
        });
        emitCustomer({}, "tool_calls");
      } else {
        emitCustomer({
          role: "assistant",
          content:
            "I checked your saved quote requests and did not find a matching prior request on this account. Tell me the heater details or attach a photo, and I’ll help prepare your new request.",
        });
        emitCustomer({}, "stop");
      }
    } else if (
      hasPublicCatalogTool &&
      toolMessagesInTurn.length === 1 &&
      calledTools.includes("update_request_draft") &&
      !calledTools.includes("lookup_public_catalog") &&
      /\bwatlow\b|\bcartridge\b|\bfirerod\b/i.test(lastUserText) &&
      !/\b(?:4|6)\s*-?\s*(?:inch(?:es)?|in\b)\b|\bnot\s+sure\b/i.test(lastUserText)
    ) {
      emitCustomer({
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: "call_cat_" + id,
            type: "function",
            function: {
              name: "lookup_public_catalog",
              arguments: JSON.stringify({
                manufacturer: "Watlow",
                query: "Watlow cartridge heater",
                voltage: 240,
                voltageCertainty: "clue",
              }),
            },
          },
        ],
      });
      emitCustomer({}, "tool_calls");
    } else {
      const visibleControls = Array.isArray(customerCtx?.visibleControls)
        ? customerCtx.visibleControls
        : [];
      const hasBrowseParts =
        visibleControls.includes("Browse Parts") ||
        /\bbrowse\s+parts\b/i.test(lastUserText);
      const isMpiDraft =
        String(currentDraft.manufacturer || "").toLowerCase() === "mpi" ||
        /\bmpi\b|melt\s+pressure\s+transmitter/i.test(lastUserText);
      const savedPart =
        currentDraft.partNumber ||
        lastUserText.match(/\b(PT\d{3,}[A-Z0-9./-]*)\b/i)?.[1] ||
        "";
      let reply = isMpiDraft
        ? `I’ve added ${liveQty} MPI melt pressure transmitter${liveQty === 1 ? "" : "s"}${savedPart ? `, ${savedPart}` : ""}, to your request.${hasBrowseParts ? " You can check pricing in Browse Parts whenever you’re ready." : ""}`
        : `I updated Your request (quantity ${liveQty}). When you’re ready, add your contact details in Enter details directly and open Review & submit.`;
      if (calledTools.includes("lookup_customer_requests")) {
        let parsedHist = null;
        try {
          parsedHist = JSON.parse(toolResultByName.lookup_customer_requests || "{}");
        } catch {}
        const firstHit = Array.isArray(parsedHist?.results)
          ? parsedHist.results[0]
          : null;
        if (firstHit) {
          const voltSpec = Array.isArray(firstHit.specs)
            ? firstHit.specs.find((s) => s.label === "Voltage")
            : null;
          const voltPhrase = voltSpec
            ? voltSpec.certainty === "uncertain"
              ? ` with ${voltSpec.value} kept as an uncertain clue`
              : ` (${voltSpec.value})`
            : "";
          const partPhrase = firstHit.confirmedPartNumber
            ? ` (verified part ${firstHit.confirmedPartNumber} on that request)`
            : firstHit.requestedPartNumber
              ? ` (requested part ${firstHit.requestedPartNumber})`
              : "";
          reply = `I found your earlier quote request ${firstHit.reference} ([Open source request ${firstHit.reference}](${firstHit.url})) from ${firstHit.date}, where you previously requested ${firstHit.title}${partPhrase}${voltPhrase}. I prepared your new draft for quantity ${liveQty} referencing ${firstHit.reference}. Note that this reflects what you previously requested (not a confirmed purchase), and final part fit and current pricing still require your selection and our team’s current-cost confirmation. Open Review & submit when you’re ready.`;
        } else {
          reply =
            "I checked your saved quote requests and did not find a matching prior request on this account.";
        }
      } else if (calledTools.includes("lookup_public_catalog")) {
        reply =
          "I added those details to Your request, including quantity 2, molding press, and 240 V marked as an uncertain clue. I cannot look up prior orders here, so our team will check your order from last year after you submit. Here are two public Watlow catalog candidates for reference — our team will verify exact fit before quoting. Was it the 4-inch or the 6-inch heater? If you’re not sure, you can choose I’m not sure and still submit.";
      } else if (calledTools.includes("open_intake_control")) {
        reply =
          "I opened Review & submit so you can double-check your details and click Submit quote request when ready.";
      } else if (calledTools.includes("inspect_customer_uploads")) {
        const lastTool = toolMessagesInTurn.at(-1);
        let parsed = null;
        try {
          parsed = JSON.parse(messageText(lastTool.content));
        } catch {}
        reply =
          parsed?.status === "suggestions_found"
            ? "I found suggested details in your attachment — please review and confirm them beside your original file."
            : "The nameplate text could not be read clearly, which is completely fine. Unreadable digits stay unknown and our team will inspect your original photo directly.";
      } else if (/\b(4|6)\s*-?\s*(?:inch(?:es)?|in\b)/i.test(lastUserText)) {
        const m = lastUserText.match(/\b(4|6)\s*-?\s*(?:inch(?:es)?|in\b)/i);
        reply = `Got it — I recorded ${m[1]} in as a customer-provided detail for quantity ${liveQty}. Final part verification stays with our team. Whenever you’re ready, add your contact details in Enter details directly and open Review & submit.`;
      } else if (/\bnot\s+sure\b|\bunsure\b/i.test(lastUserText)) {
        reply = `No problem at all — I noted that the length is not sure so our team can verify it for you. You can still submit your request for quantity ${liveQty} by adding your contact details in Enter details directly and opening Review & submit.`;
      }
      emitCustomer({ role: "assistant", content: reply });
      emitCustomer({}, "stop");
    }

    res.end("data: [DONE]\n\n");
    return;
  }

  const hasCompareTool = request.tools?.some(
    (t) => t.function?.name === "compare_parts",
  );
  const hasSearchTool = request.tools?.some(
    (t) => t.function?.name === "search_quote_sources",
  );
  if (!context.includes("quoteId") || !hasCompareTool || !hasSearchTool) {
    return void res
      .writeHead(422)
      .end("Missing quote context, compare_parts, or search_quote_sources tool.");
  }

  let lastUserIdx = -1;
  for (let i = request.messages.length - 1; i >= 0; i--) {
    if (request.messages[i].role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  const lastUserText =
    lastUserIdx >= 0 ? messageText(request.messages[lastUserIdx].content) : "";
  const turnMessages =
    lastUserIdx >= 0 ? request.messages.slice(lastUserIdx + 1) : [];
  const toolMessagesInTurn = turnMessages.filter((m) => m.role === "tool");

  const id = randomUUID();
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  if (chunkDelayMs > 0) {
    await sleepAbortable(chunkDelayMs, req);
    if (res.destroyed || res.writableEnded) return;
  }
  function emit(delta, finish_reason = null) {
    res.write(
      "data: " +
        JSON.stringify({
          id,
          object: "chat.completion.chunk",
          created: 1,
          model: request.model,
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n",
    );
  }

  const appCtx = extractAppContext(request.messages);

  if (toolMessagesInTurn.length > 0) {
    const lastToolMsg = toolMessagesInTurn.at(-1);
    const toolCallId = lastToolMsg.tool_call_id;
    let calledToolName = "";
    for (const msg of turnMessages) {
      if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
        const found = msg.tool_calls.find((tc) => tc.id === toolCallId);
        if (found?.function?.name) {
          calledToolName = found.function.name;
          break;
        }
      }
    }
    let reply = "The owner reviewed the result.";
    if (calledToolName === "search_quote_sources") {
      reply = summarizeSearchToolResult(messageText(lastToolMsg.content));
    } else if (calledToolName === "open_review") {
      let parsed = null;
      try {
        parsed = JSON.parse(messageText(lastToolMsg.content));
      } catch {}
      if (parsed?.dialog === "Clarification draft") {
        reply =
          "I opened the Clarification draft dialog so you can review or edit the question, save or create the Outlook draft, and send it when ready.";
      } else if (parsed?.dialog === "Quote pricing") {
        reply =
          "I opened Quote pricing so you can confirm today's supplier cost and review the selling price.";
      } else {
        reply =
          "I opened Review product matches so you can inspect the original orders.";
      }
    } else if (calledToolName === "compare_parts") {
      reply = summarizeNextStepReply(appCtx);
    } else if (calledToolName === "review_part") {
      let parsed = null;
      try {
        parsed = JSON.parse(messageText(lastToolMsg.content));
      } catch {}
      if (parsed?.outcome === "confirmed" && parsed?.part) {
        const qty = parsed.quantity ?? appCtx?.quantity ?? 1;
        reply = `Confirmed ${parsed.part} (Qty ${qty}) with the new unit price left blank. Click Confirm current cost when you have today's supplier cost.`;
      } else if (parsed?.outcome === "declined" && parsed?.part) {
        reply = `Kept ${parsed.part} unconfirmed.`;
      }
    }
    emit({ role: "assistant", content: reply });
    emit({}, "stop");
  } else if (isNicknameRecallQuestion(lastUserText)) {
    // Strictly inspect earlier owner (role === "user") messages in THIS outbound request only.
    let recalled = null;
    for (let i = 0; i < lastUserIdx; i++) {
      const m = request.messages[i];
      if (m.role !== "user") continue;
      const found = extractNicknameFromMessage(messageText(m.content));
      if (found) recalled = found;
    }
    const reply = recalled
      ? `The internal job nickname you gave me for this quote is ${recalled}.`
      : "You have not given me an internal job nickname for this quote.";
    emit({ role: "assistant", content: reply });
    emit({}, "stop");
  } else if (isNicknameStatement(lastUserText)) {
    emit({
      role: "assistant",
      content:
        "Understood — I have noted that internal job nickname for this quote conversation.",
    });
    emit({}, "stop");
  } else if (/^\s*note\s+for\s+this\s+quote\s*:/i.test(lastUserText)) {
    emit({
      role: "assistant",
      content: `Acknowledged: ${lastUserText.replace(/^\s*note\s+for\s+this\s+quote\s*:\s*/i, "").trim()}`,
    });
    emit({}, "stop");
  } else if (isMissingInfoPrompt(lastUserText)) {
    emit({
      role: "assistant",
      content: summarizeNextStepReply(appCtx),
    });
    emit({}, "stop");
  } else {
    let tool;
    let args;
    if (isReviewPartPrompt(lastUserText)) {
      tool = "review_part";
      const explicitMatch = lastUserText.match(/matchId=([A-Za-z0-9._-]+)/);
      const eligible = Array.isArray(appCtx?.eligibleMatchIds)
        ? appCtx.eligibleMatchIds[0]
        : null;
      args = JSON.stringify({
        matchId: explicitMatch
          ? explicitMatch[1]
          : eligible || "history-NLM-1086",
      });
    } else if (isClarificationDraftPrompt(lastUserText)) {
      tool = "open_review";
      args = JSON.stringify({ panel: "clarification" });
    } else if (isPricingOpenPrompt(lastUserText)) {
      tool = "open_review";
      args = JSON.stringify({ panel: "pricing" });
    } else if (isSearchPrompt(lastUserText)) {
      tool = "search_quote_sources";
      args = JSON.stringify(buildSearchArgs(lastUserText));
    } else {
      tool = "compare_parts";
      args = "{}";
    }
    emit({
      role: "assistant",
      tool_calls: [
        {
          index: 0,
          id: "call_" + id,
          type: "function",
          function: { name: tool, arguments: args },
        },
      ],
    });
    emit({}, "tool_calls");
  }
  res.end("data: [DONE]\n\n");
});
server.listen(port, "127.0.0.1");
