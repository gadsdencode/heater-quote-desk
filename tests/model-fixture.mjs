import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const port = Number(process.env.PORT || 3188);

// Instrumentation only: records inference count & raw outbound message arrays for test assertions.
// Never used to answer prompts — every reply is computed strictly from the current HTTP request.
let inferenceCalls = 0;
let recordedRequests = [];
let chunkDelayMs = 0;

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

  if (appCtx?.resolvedPart && !appCtx?.needsClarification) {
    const resolvedCandidate = candidates.find(
      (c) => c.part === appCtx.resolvedPart,
    );
    const ref = resolvedCandidate?.source
      ? ` from order ${resolvedCandidate.source}`
      : "";
    return `The customer's reply points to ${appCtx.resolvedPart}${ref}. Click Review the customer’s choice or ${nextBtn} to confirm this part for Qty ${appCtx.quantity} (leaving the selling price blank until current cost is confirmed).`;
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
    return void res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ ok: true, chunkDelayMs }));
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
    messages: request.messages,
  });

  const context = JSON.stringify(request.messages);
  if (!request.stream) {
    if (
      request.messages.some((m) => typeof m.content !== "string") ||
      !context.includes("NLM-1041") ||
      !context.includes("G4A87-L12")
    ) {
      return void res
        .writeHead(400)
        .end("Expected locally transcribed source text.");
    }
    const fields = {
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
