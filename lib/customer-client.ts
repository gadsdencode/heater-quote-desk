import type {
  CustomerAttachment,
  CustomerDraftPatch,
  CustomerReceipt,
  CustomerSafeDraft,
  OcrSuggestion,
} from "./customer-rfq";
import type {
  CustomerSafeRequestDetail,
  CustomerSafeRequestSummary,
} from "./customer-history";

export type ClientAuthUser = {
  id: string;
  email: string;
  name: string;
  role: "owner" | "customer";
  emailVerified: boolean;
};

export type SessionInfoResponse = {
  user: ClientAuthUser | null;
  destination: "/owner" | "/";
  publicIntakeOnly: boolean;
};

export type CustomerDraftResponse = {
  draft: CustomerSafeDraft;
  aiAvailable: boolean;
  linkedRequestId?: string | null;
  hasEarlierMessages?: boolean;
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
  linkedRequestId?: string | null;
};

export type ClaimStartResponse = {
  ok: true;
  email: string;
  reference: string;
  message: string;
};

export type ClaimAttachResponse = {
  ok: true;
  quoteId: string;
  reference: string;
  alreadyClaimed: boolean;
  requestUrl: string;
};

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly receiptIntact?: boolean,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function readJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiClientError(
      typeof data.error === "string" && data.error.trim()
        ? data.error
        : "We could not complete that request right now. Please try again.",
      res.status,
      typeof data.code === "string" ? data.code : undefined,
      typeof data.receiptIntact === "boolean" ? data.receiptIntact : undefined,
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

export async function fetchSessionInfoApi(): Promise<SessionInfoResponse> {
  const res = await fetch("/api/auth/session-info", {
    method: "GET",
    cache: "no-store",
  });
  return readJson<SessionInfoResponse>(res);
}

export async function signOutAllApi(): Promise<void> {
  const res = await fetch("/api/auth/signout", {
    method: "POST",
    cache: "no-store",
  });
  await readJson<{ ok: boolean }>(res);
}

export async function startClaimAccountApi(input: {
  draftId: string;
  email: string;
  name: string;
  password: string;
}): Promise<ClaimStartResponse> {
  const res = await fetch("/api/customer/claim/start", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return readJson<ClaimStartResponse>(res);
}

export async function attachClaimApi(
  input: { token: string } | { draftId: string },
): Promise<ClaimAttachResponse> {
  const res = await fetch("/api/customer/claim/attach", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return readJson<ClaimAttachResponse>(res);
}

export async function fetchCustomerRequestsApi(): Promise<{
  requests: CustomerSafeRequestSummary[];
}> {
  const res = await fetch("/api/customer/requests", {
    method: "GET",
    cache: "no-store",
  });
  return readJson<{ requests: CustomerSafeRequestSummary[] }>(res);
}

export async function fetchCustomerRequestDetailApi(
  quoteId: string,
): Promise<{ request: CustomerSafeRequestDetail }> {
  const res = await fetch(
    `/api/customer/requests/${encodeURIComponent(quoteId)}`,
    {
      method: "GET",
      cache: "no-store",
    },
  );
  return readJson<{ request: CustomerSafeRequestDetail }>(res);
}

export async function reorderCustomerRequestApi(
  quoteId: string,
): Promise<{ draft: CustomerSafeDraft; sourceReference: string }> {
  const res = await fetch(
    `/api/customer/requests/${encodeURIComponent(quoteId)}/reorder`,
    {
      method: "POST",
      cache: "no-store",
    },
  );
  return readJson<{ draft: CustomerSafeDraft; sourceReference: string }>(res);
}
