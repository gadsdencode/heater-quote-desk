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

function isSearchPrompt(userText) {
  if (userText.includes("Compare the candidate parts")) return false;
  if (userText.includes("Use review_part to show the owner")) return false;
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
    const reply =
      calledToolName === "search_quote_sources"
        ? summarizeSearchToolResult(messageText(lastToolMsg.content))
        : "The owner reviewed the result.";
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
  } else {
    let tool;
    let args;
    if (lastUserText.includes("Use review_part to show the owner")) {
      tool = "review_part";
      const explicitMatch = lastUserText.match(/matchId=([A-Za-z0-9._-]+)/);
      args = JSON.stringify({
        matchId: explicitMatch ? explicitMatch[1] : "history-NLM-1086",
      });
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
