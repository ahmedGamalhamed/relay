// Google and email sign-in through Firebase Authentication. Firebase proves who the person is, then the server
// checks Firebase's token and starts its own session. Firebase doesn't keep the person signed in, but it leaves the date
// and sometimes its version in IndexedDB, which the privacy policy says.
import type { Auth, User } from "firebase/auth";
import { ApiError, request } from "./api";
import { dropFind } from "./logic";

export type FirebaseSettings = { apiKey: string; authDomain: string; projectId: string; appId: string };

let started: Promise<{ auth: Auth; sdk: typeof import("firebase/auth") }> | null = null;

/** Loads Firebase only when someone signs in this way, so other pages don't download it. */
function firebase(settings: FirebaseSettings) {
  dropFind(window);
  started ??= (async () => {
    const [{ initializeApp }, sdk] = await Promise.all([import("firebase/app"), import("firebase/auth")]);
    const auth = sdk.getAuth(initializeApp(settings));
    await sdk.setPersistence(auth, sdk.inMemoryPersistence);
    return { auth, sdk };
  })();
  started.catch(() => (started = null));
  return started;
}

/** Firebase's error codes, said plainly. */
function plain(error: unknown): Error {
  const code = (error as { code?: string })?.code || "";
  const messages: Record<string, string> = {
    "auth/invalid-credential": "That email and password don't match. Check them, or reset your password.",
    "auth/wrong-password": "That email and password don't match. Check them, or reset your password.",
    "auth/user-not-found": "There's no account with that email yet. Create one instead.",
    "auth/email-already-in-use": "There's already an account with that email. Sign in instead, or reset your password.",
    "auth/invalid-email": "That email address doesn't look right.",
    "auth/weak-password": "Use a password of at least 8 characters.",
    "auth/missing-password": "Enter your password.",
    "auth/too-many-requests": "Too many tries. Wait a few minutes, then try again.",
    "auth/network-request-failed": "Couldn't reach the sign-in service. Check your connection and try again.",
    "auth/popup-blocked": "Your browser blocked the Google window. Allow pop-ups for this site, then try again.",
    "auth/unauthorized-domain": "Google sign-in isn't set up for this address yet.",
    "auth/operation-not-allowed": "This way of signing in is turned off for this site.",
    "auth/account-exists-with-different-credential": "That email already signs in another way. Use the way you used before.",
  };
  if (messages[code]) return new Error(messages[code]);
  if (error instanceof ApiError) return error;
  return new Error("Sign-in didn't work. Try again.");
}

/** Closed the Google window or opened a second one: not an error worth showing. */
const cancelled = (error: unknown) =>
  ["auth/popup-closed-by-user", "auth/cancelled-popup-request", "auth/user-cancelled"].includes((error as { code?: string })?.code || "");

/** Hands Firebase's proof to the server, which signs the person in. Resolves to where to go next. */
async function startSession(auth: Auth, user: User, next: string) {
  try {
    const reply = await request<{ next?: string }>("auth/firebase", { method: "POST", body: { idToken: await user.getIdToken(), next } });
    return reply.next || "/app";
  } finally {
    await auth.signOut().catch(() => undefined);
  }
}

/** Resolves to where to go next, or null when the person closed the Google window. */
export async function signInWithGoogle(settings: FirebaseSettings, next: string): Promise<string | null> {
  const { auth, sdk } = await firebase(settings);
  try {
    const provider = new sdk.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    const { user } = await sdk.signInWithPopup(auth, provider);
    return await startSession(auth, user, next);
  } catch (error) {
    if (cancelled(error)) return null;
    throw plain(error);
  }
}

export class NeedsVerification extends Error {
  constructor(readonly email: string) {
    super(`Confirm ${email} first: open the link we sent you, then sign in again.`);
  }
}

export async function signInWithPassword(settings: FirebaseSettings, email: string, password: string, next: string) {
  const { auth, sdk } = await firebase(settings);
  let user: User;
  try {
    ({ user } = await sdk.signInWithEmailAndPassword(auth, email, password));
  } catch (error) {
    throw plain(error);
  }
  if (!user.emailVerified) {
    await auth.signOut();
    throw new NeedsVerification(user.email || email);
  }
  try {
    return await startSession(auth, user, next);
  } catch (error) {
    throw plain(error);
  }
}

/** Makes the account and emails a link to confirm the address. The person signs in once they've opened it. */
export async function createAccount(settings: FirebaseSettings, name: string, email: string, password: string) {
  const { auth, sdk } = await firebase(settings);
  try {
    const { user } = await sdk.createUserWithEmailAndPassword(auth, email, password);
    if (name.trim()) await sdk.updateProfile(user, { displayName: name.trim() });
    await sdk.sendEmailVerification(user, { url: location.href });
    await auth.signOut();
  } catch (error) {
    throw plain(error);
  }
}

/** Sends the confirmation link again. Needs the password, because Firebase sends it to a signed-in account. */
export async function resendVerification(settings: FirebaseSettings, email: string, password: string) {
  const { auth, sdk } = await firebase(settings);
  try {
    const { user } = await sdk.signInWithEmailAndPassword(auth, email, password);
    await sdk.sendEmailVerification(user, { url: location.href });
    await auth.signOut();
  } catch (error) {
    throw plain(error);
  }
}

export async function resetPassword(settings: FirebaseSettings, email: string) {
  const { auth, sdk } = await firebase(settings);
  try {
    await sdk.sendPasswordResetEmail(auth, email, { url: location.href });
  } catch (error) {
    throw plain(error);
  }
}
