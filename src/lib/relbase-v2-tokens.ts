import { supabase } from "./supabase";

const TOKEN_URL = "https://api.relbase.cl/oauth/token";

interface TokenRow {
  access_token: string;
  refresh_token: string;
  expires_at: string;
  scope: string | null;
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string;
  token_type: string;
}

// Lee el token actual desde Supabase. Si no existe, lanza error
// (caso típico: aún no se ha completado el flujo OAuth inicial).
async function getStoredToken(): Promise<TokenRow> {
  const { data, error } = await supabase
    .from("relbase_v2_tokens")
    .select("*")
    .eq("id", "default")
    .maybeSingle();
  if (error) throw new Error(`relbase_v2_tokens: ${error.message}`);
  if (!data) throw new Error("No hay token v2. Visita /api/auth/relbase-v2/authorize para conectar.");
  return data;
}

// Guarda el nuevo par de tokens. Importante: cada refresh genera
// un par NUEVO y el anterior queda revocado. Hay que guardar siempre el más reciente.
async function saveToken(t: TokenResponse): Promise<void> {
  const expiresAt = new Date(Date.now() + t.expires_in * 1000).toISOString();
  const { error } = await supabase
    .from("relbase_v2_tokens")
    .upsert({
      id: "default",
      access_token: t.access_token,
      refresh_token: t.refresh_token,
      expires_at: expiresAt,
      scope: t.scope,
      updated_at: new Date().toISOString(),
    });
  if (error) throw new Error(`saveToken: ${error.message}`);
}

const vigente = (row: TokenRow, margenMs: number) =>
  new Date(row.expires_at).getTime() - Date.now() > margenMs;

// Hace refresh y devuelve el nuevo access_token.
// Si dos procesos (ej. cron y backfill) renuevan a la vez, el segundo recibe error
// porque el refresh token ya rotó. En ese caso releemos: el otro proceso ya guardó
// un par nuevo y válido, así que lo usamos en vez de fallar.
async function refreshAccessToken(refreshToken: string): Promise<string> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: process.env.RELBASE_V2_CLIENT_ID!,
    client_secret: process.env.RELBASE_V2_CLIENT_SECRET!,
    refresh_token: refreshToken,
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    const detail = await res.text();
    const actual = await getStoredToken().catch(() => null);
    if (actual && actual.refresh_token !== refreshToken && vigente(actual, 30_000)) {
      return actual.access_token;
    }
    throw new Error(`Refresh v2 falló (${res.status}): ${detail}`);
  }
  const data: TokenResponse = await res.json();
  await saveToken(data);
  return data.access_token;
}

// Devuelve un access_token válido. Si está por expirar (< 60s),
// lo refresca automáticamente antes de devolverlo.
// Con `rechazado` (un token que Relbase respondió 401): si el guardado sigue siendo
// ese mismo, se fuerza la renovación; si otro proceso ya lo cambió, se usa el nuevo.
export async function getValidV2Token(rechazado?: string): Promise<string> {
  const stored = await getStoredToken();
  if (rechazado && stored.access_token === rechazado) {
    return refreshAccessToken(stored.refresh_token);
  }
  if (!vigente(stored, 60_000)) {
    return refreshAccessToken(stored.refresh_token);
  }
  return stored.access_token;
}

// Helper para el callback OAuth: intercambia el code por tokens iniciales.
export async function exchangeCodeForTokens(code: string): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: process.env.RELBASE_V2_CLIENT_ID!,
    client_secret: process.env.RELBASE_V2_CLIENT_SECRET!,
    code,
    redirect_uri: process.env.RELBASE_V2_REDIRECT_URI!,
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Exchange v2 falló (${res.status}): ${detail}`);
  }
  const data: TokenResponse = await res.json();
  await saveToken(data);
  return data;
}
