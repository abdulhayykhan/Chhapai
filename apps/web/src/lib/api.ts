// Vercel Services serves web and API from one origin, so production uses
// /api/v1 without a public API variable. Set NEXT_PUBLIC_API_URL only when
// the web app is deployed separately from the API. Local development keeps
// the standalone API port.
const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL ||
  (process.env.NODE_ENV === "production"
    ? "/api/v1"
    : "http://localhost:3001/api/v1")
).replace(/\/+$/, "");

export interface ShopInfo {
  name: string;
  nameUrdu?: string;
  isOpen: boolean;
  rates: {
    rateBwSingle: number;
    rateBwDouble: number;
    rateColorSingle: number;
    rateColorDouble: number;
    paperSizeMultiplierA3: number;
    paperSizeMultiplierLegal: number;
  };
  maxFileMb: number;
  maxPages: number;
  acceptedTypes: string[];
}

export interface UploadResult {
  uploadId: string;
  fileName: string;
  pageCount: number;
  sizeBytes: number;
}

export interface QuoteResult {
  pagesPerCopy: number;
  printedPages: number;
  unitRate: number;
  total: number;
}

export interface JobResult {
  publicToken: string;
  tokenLabel: string;
  status: string;
  total: number;
}

export interface JobStatusInfo {
  tokenLabel: string;
  status: string;
  total: number;
  paymentStatus: string;
  rejectReason?: string;
  shopName: string;
  createdAt: string;
}

export async function fetchShop(slug: string): Promise<ShopInfo> {
  const res = await fetch(`${API_BASE}/public/shops/${encodeURIComponent(slug)}`, {
    cache: "no-store",
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data.error?.message || "Dukan ki maloomat load nahi ho saki",
    );
  }
  return data;
}

type UploadSessionResponse =
  | { mode: "multipart" }
  | {
      mode: "direct";
      sessionId: string;
      uploadUrl: string;
      method: "PUT";
      headers: Record<string, string>;
      expiresAt: string;
    };

function xhrUpload(args: {
  url: string;
  method: "POST" | "PUT";
  body: FormData | File;
  headers?: Record<string, string>;
  onProgress?: (percent: number) => void;
  parseJson?: boolean;
}): Promise<any> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(args.method, args.url);
    for (const [name, value] of Object.entries(args.headers || {})) {
      xhr.setRequestHeader(name, value);
    }
    if (xhr.upload && args.onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          args.onProgress?.(
            Math.round((event.loaded / event.total) * 100),
          );
        }
      };
    }
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        let message = "Upload mein masla aaya";
        try {
          const json = JSON.parse(xhr.responseText);
          message = json.error?.message || json.message || message;
        } catch {}
        reject(new Error(message));
        return;
      }
      if (!args.parseJson) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(xhr.responseText));
      } catch {
        reject(new Error("Server response invalid hai"));
      }
    };
    xhr.onerror = () => {
      reject(new Error("Network masla aaya, internet check karein"));
    };
    xhr.send(args.body);
  });
}

export async function uploadDocument(
  slug: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<UploadResult> {
  const sessionRes = await fetch(
    `${API_BASE}/public/shops/${encodeURIComponent(slug)}/upload-sessions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: file.name,
        contentType: file.type || "application/octet-stream",
        sizeBytes: file.size,
      }),
    },
  );
  const session = (await sessionRes.json()) as UploadSessionResponse & {
    error?: { message?: string };
  };
  if (!sessionRes.ok) {
    throw new Error(session.error?.message || "Upload start nahi ho saka");
  }

  if (session.mode === "multipart") {
    const formData = new FormData();
    formData.append("file", file);
    return xhrUpload({
      url: `${API_BASE}/public/shops/${encodeURIComponent(slug)}/uploads`,
      method: "POST",
      body: formData,
      onProgress,
      parseJson: true,
    });
  }

  // The file bytes go directly to private Supabase staging. This avoids
  // Vercel Function request-body limits while the API still validates and
  // converts the actual bytes during finalize.
  await xhrUpload({
    url: session.uploadUrl,
    method: "PUT",
    body: file,
    headers: session.headers,
    onProgress,
  });
  onProgress?.(100);

  const finalizeRes = await fetch(
    `${API_BASE}/public/shops/${encodeURIComponent(slug)}/upload-sessions/finalize`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: session.sessionId }),
    },
  );
  const result = await finalizeRes.json();
  if (!finalizeRes.ok) {
    throw new Error(result.error?.message || "Upload mein masla aaya");
  }
  return result;
}

export async function fetchQuote(params: {
  uploadId: string;
  copies: number;
  colorMode: string;
  sides: string;
  paperSize: string;
  pageRange?: string;
}): Promise<QuoteResult> {
  const res = await fetch(`${API_BASE}/public/quote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data.error?.message || "Quote calculate karne mein masla aaya",
    );
  }
  return data;
}

export async function submitPrintJob(jobData: {
  uploadId: string;
  customerName: string;
  customerPhone?: string;
  copies: number;
  colorMode: string;
  sides: string;
  paperSize: string;
  pageRange?: string;
}): Promise<JobResult> {
  const res = await fetch(`${API_BASE}/public/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(jobData),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data.error?.message || "Order submit karne mein masla aaya",
    );
  }
  return data;
}

export async function fetchJobStatus(
  publicToken: string,
): Promise<JobStatusInfo> {
  const res = await fetch(`${API_BASE}/public/jobs/${encodeURIComponent(publicToken)}`, {
    cache: "no-store",
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data.error?.message || "Job status check karne mein masla aaya",
    );
  }
  return data;
}

export async function cancelPrintJob(publicToken: string): Promise<JobResult> {
  const res = await fetch(`${API_BASE}/public/jobs/${encodeURIComponent(publicToken)}/cancel`, {
    method: "POST",
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data.error?.message || "Order cancel karne mein masla aaya",
    );
  }
  return data;
}
