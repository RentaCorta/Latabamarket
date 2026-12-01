import { getValidV2Token } from "./relbase-v2-tokens";

const API_BASE = "https://api.relbase.cl/api/v2";

interface RelbaseError {
  meta?: { code?: number; message?: string; debug_info?: string };
}

interface FetchOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: BodyInit;
  headers?: Record<string, string>;
  idempotencyKey?: string;
}

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Helper para llamar la API v2 con token válido y manejo de errores estructurado.
// - 401: el token fue revocado/rotado → se renueva (o se toma el que guardó otro proceso) y se reintenta una vez.
// - 429 por velocidad (Retry-After corto): espera y reintenta una vez.
// - 429 por cuota diaria (Retry-After largo, hasta medianoche UTC): error claro, no se reintenta.
export async function relbaseV2Fetch<T = unknown>(path: string, options: FetchOptions = {}): Promise<T> {
  let tokenUsado = "";
  const callOnce = async (rechazado?: string): Promise<Response> => {
    const token = await getValidV2Token(rechazado);
    tokenUsado = token;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      ...(options.headers ?? {}),
    };
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
    return fetch(`${API_BASE}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body,
      cache: "no-store",
    });
  };

  let res = await callOnce();

  if (res.status === 401) {
    res = await callOnce(tokenUsado);
  }

  if (res.status === 429) {
    const espera = Number(res.headers.get("Retry-After") ?? "0");
    const restantes = res.headers.get("X-RateLimit-Daily-Remaining");
    if (espera > 0 && espera <= 20 && restantes !== "0") {
      await dormir(espera * 1000);
      res = await callOnce();
    } else {
      throw new Error(
        `Relbase v2 429 en ${path}: límite de solicitudes alcanzado` +
        (restantes === "0" ? " (cuota diaria agotada; se reinicia a medianoche UTC)" : "") +
        (espera ? `. Reintentar en ${espera}s.` : ""),
      );
    }
  }

  if (!res.ok) {
    let errMsg = `Relbase v2 ${res.status} en ${path}`;
    const txt = await res.text();
    try {
      const errData: RelbaseError = JSON.parse(txt);
      if (errData.meta?.debug_info) errMsg += `: ${errData.meta.debug_info}`;
      else if (errData.meta?.message) errMsg += `: ${errData.meta.message}`;
      else if (txt) errMsg += `: ${txt.slice(0, 300)}`;
    } catch {
      if (txt) errMsg += `: ${txt.slice(0, 300)}`;
    }
    throw new Error(errMsg);
  }

  return res.json();
}
