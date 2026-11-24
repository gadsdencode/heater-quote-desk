import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

// Only the inference server is simulated. Requests, CopilotKit tools and the UI are real.
const server = createServer(async (req, res) => {
  if (req.url === "/health") return void res.end("ready");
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
  if (
    !context.includes("G6A92-L12") ||
    !context.includes("G4A87-L12") ||
    !request.tools?.some((t) => t.function?.name === "compare_parts")
  ) {
    return void res
      .writeHead(422)
      .end("Missing quote context or comparison tool.");
  }
  const needsApproval = context.includes("Use review_part to show the owner");
  const tool = needsApproval ? "review_part" : "compare_parts";
  const args = needsApproval
    ? JSON.stringify({ matchId: "history-NLM-1086" })
    : "{}";
  const id = randomUUID();
  res.writeHead(200, { "Content-Type": "text/event-stream" });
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
  if (request.messages.some((m) => m.role === "tool")) {
    emit({ role: "assistant", content: "The owner reviewed the result." });
    emit({}, "stop");
  } else {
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
server.listen(3188, "127.0.0.1");
