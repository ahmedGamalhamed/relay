// Checks a Firebase Authentication ID token, so the server knows who signed in with Google or a password.
// Firebase signs these with Google's keys (RS256). The rules are Firebase's own:
// https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library

export const FIREBASE_KEYS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

export type FirebaseIdentity = {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
  provider: string | null;
};

type Jwk = JsonWebKey & { kid?: string };
export type KeySource = (kid: string) => Promise<JsonWebKey | null>;

const decoder = new TextDecoder();

function base64UrlBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const base64UrlJson = (value: string) => JSON.parse(decoder.decode(base64UrlBytes(value)));

/** Returns who the token belongs to, or null when it isn't a current token from this Firebase project. */
export async function verifyFirebaseToken(
  token: string,
  projectId: string,
  keys: KeySource,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<FirebaseIdentity | null> {
  if (!token || !projectId) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const header = base64UrlJson(parts[0]);
    const claims = base64UrlJson(parts[1]);
    if (header.alg !== "RS256" || typeof header.kid !== "string") return null;
    // A few minutes of leeway for clocks that disagree.
    const skew = 300;
    if (typeof claims.exp !== "number" || claims.exp <= nowSeconds - skew) return null;
    if (typeof claims.iat !== "number" || claims.iat > nowSeconds + skew) return null;
    if (typeof claims.auth_time !== "number" || claims.auth_time > nowSeconds + skew) return null;
    if (claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}`) return null;
    if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128) return null;
    if (typeof claims.email !== "string" || !claims.email) return null;

    const jwk = await keys(header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const signed = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, base64UrlBytes(parts[2]), signed))) return null;

    return {
      uid: claims.sub,
      email: claims.email.trim().toLowerCase(),
      emailVerified: claims.email_verified === true,
      name: typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : null,
      picture: typeof claims.picture === "string" && claims.picture.startsWith("https://") ? claims.picture : null,
      provider: typeof claims.firebase?.sign_in_provider === "string" ? claims.firebase.sign_in_provider : null,
    };
  } catch {
    return null;
  }
}

// Google's keys change every few days. Keep them for as long as Google's reply says they're good.
let cached: { keys: Jwk[]; until: number } | null = null;

export const googleKeys: KeySource = async (kid) => {
  const find = () => cached?.keys.find((key) => key.kid === kid) ?? null;
  if (cached && cached.until > Date.now() && find()) return find();
  const res = await fetch(FIREBASE_KEYS_URL);
  if (!res.ok) throw new Error(`Couldn't load Firebase's signing keys (${res.status})`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") || "")?.[1] || 3600);
  cached = { keys: body.keys || [], until: Date.now() + maxAge * 1000 };
  return find();
};
