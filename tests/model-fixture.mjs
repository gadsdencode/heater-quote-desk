import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
// Test-only Responses API stand-in. CopilotKit, AG-UI, quote state and the browser are real.
const server = createServer(async (req, res) => {
  if (req.url === "/health") {
    res.end("ready");
    return;
  }
  if (req.method !== "POST" || req.url !== "/v1/responses") {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const request = JSON.parse(Buffer.concat(chunks).toString());
  const context = JSON.stringify(request.input);
  if (!request.stream) {
    const f = {
      customer: "Northline Molding",
      manufacturer: "Watlow",
      part: "G4A87-L12",
      description: "Cartridge heater",
      machine: "Molding press",
      specs: "240 V",
      reference: "NLM-1041",
      date: "2025-11-06",
      lastPrice: "165",
      quantity: "2",
      title: "Molding press heaters",
      notes: "",
    };
    if (!context.includes("input_file")) {
      res.writeHead(400).end();
      return;
    }
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(
        JSON.stringify({
          id: "resp_extract",
          object: "response",
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify(f),
                  annotations: [],
                },
              ],
            },
          ],
        }),
      );
    return;
  }
  if (
    !context.includes("G6A92-L12") ||
    !context.includes("G4A87-L12") ||
    !request.tools?.some((t) => t.name === "compare_parts")
  ) {
    res
      .writeHead(422)
      .end("Missing quote context or registered comparison tool.");
    return;
  }
  const needsApproval = context.includes("Use review_part to show the owner");
  const tool = needsApproval ? "review_part" : "compare_parts";
  const args = needsApproval
    ? JSON.stringify({ matchId: "history-NLM-1086" })
    : "{}";
  const id = randomUUID(),
    item = {
      id: "fc_" + id,
      call_id: "call_" + id,
      type: "function_call",
      name: tool,
      arguments: "",
      status: "in_progress",
    };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  function emit(type, fields) {
    res.write("data: " + JSON.stringify({ type, ...fields }) + "\n\n");
  }
  emit("response.created", {
    response: { id: "resp_" + id, created_at: 1, model: "test-model" },
  });
  if (!context.includes("function_call_output")) {
    emit("response.output_item.added", { output_index: 0, item });
    emit("response.function_call_arguments.delta", {
      item_id: item.id,
      output_index: 0,
      delta: args,
    });
    emit("response.output_item.done", {
      output_index: 0,
      item: { ...item, arguments: args, status: "completed" },
    });
  }
  emit("response.completed", {
    response: {
      status: "completed",
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  res.end("data: [DONE]\n\n");
});
server.listen(3188, "127.0.0.1");
