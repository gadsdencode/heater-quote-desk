import type {
  CustomerAttachment,
  CustomerDraftPatch,
  CustomerReceipt,
  CustomerSafeDraft,
  OcrSuggestion,
} from "./customer-rfq";

export type CustomerDraftResponse = {
  draft: CustomerSafeDraft;
  aiAvailable: boolean;
};

export type CustomerExtractResponse = {
  draft: CustomerSafeDraft;
  fileResults: Array<{
    fileId: string;
    fileName: string;
    status: "done" | "empty" | "error";
    note: string;
    suggestions: OcrSuggestion[];
  }>;
  suggestions: OcrSuggestion[];
};

export type CustomerSubmitResponse = {
  draft: CustomerSafeDraft;
  receipt: CustomerReceipt;
  alreadySubmitted: boolean;
};

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(
      typeof data.error === "string" && data.error.trim()
        ? data.error
        : "We could not complete that request right now. Please try again.",
    );
  }
  return data as T;
}

export async function fetchCustomerDraft(): Promise<CustomerDraftResponse> {
  const res = await fetch("/api/public/rfq/draft", {
    method: "GET",
    cache: "no-store",
  });
  return readJson<CustomerDraftResponse>(res);
}

export async function patchCustomerDraftApi(
  patch: CustomerDraftPatch,
): Promise<{ draft: CustomerSafeDraft }> {
  const res = await fetch("/api/public/rfq/draft", {
    method: "PATCH",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return readJson<{ draft: CustomerSafeDraft }>(res);
}

export async function startNewCustomerDraftApi(): Promise<CustomerDraftResponse> {
  const res = await fetch("/api/public/rfq/draft", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "new" }),
  });
  return readJson<CustomerDraftResponse>(res);
}

export async function uploadCustomerFileApi(
  file: File,
): Promise<{ attachment: CustomerAttachment; draft: CustomerSafeDraft }> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch("/api/public/rfq/files", {
    method: "POST",
    cache: "no-store",
    body: form,
  });
  return readJson<{ attachment: CustomerAttachment; draft: CustomerSafeDraft }>(
    res,
  );
}

export async function removeCustomerFileApi(
  fileId: string,
): Promise<{ draft: CustomerSafeDraft }> {
  const res = await fetch(
    "/api/public/rfq/files/" + encodeURIComponent(fileId),
    {
      method: "DELETE",
      cache: "no-store",
    },
  );
  return readJson<{ draft: CustomerSafeDraft }>(res);
}

export async function extractCustomerFilesApi(
  fileIds?: string[],
): Promise<CustomerExtractResponse> {
  const res = await fetch("/api/public/rfq/extract", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fileIds?.length ? { fileIds } : {}),
  });
  return readJson<CustomerExtractResponse>(res);
}

export async function submitCustomerDraftApi(): Promise<CustomerSubmitResponse> {
  const res = await fetch("/api/public/rfq/submit", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  return readJson<CustomerSubmitResponse>(res);
}
