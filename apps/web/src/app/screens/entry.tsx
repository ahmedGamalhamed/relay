// Sign-in and invites: the screens people see before they're in a workspace.
import { useEffect, useState, type ReactNode } from "react";
import { useParams } from "react-router";
import { Button, LinkButton } from "../../components/ui/Button";
import { Field, Input } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { Logo } from "../../components/ui/Logo";
import { ApiError, request, useAction, useApi } from "../api";
import { createAccount, NeedsVerification, resendVerification, resetPassword, signInWithGoogle, signInWithPassword, type FirebaseSettings } from "../firebase";
import { forgetAll } from "../forget";
import { LeavePlace, useLeaving } from "../Leave";
import { afterSignIn } from "../logic";
import { usePageTitle } from "../parts";

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[400px] flex-col justify-center px-5 py-12">
      <Logo />
      <h1 className="mt-8 text-[28px] leading-tight font-medium tracking-[-0.03em] break-words">{title}</h1>
      <div className="mt-3 grid gap-6">{children}</div>
    </main>
  );
}

const Setting = ({ children }: { children: string }) => <code className="font-mono text-[12.5px] text-fg">{children}</code>;

type AuthConfig = { github: boolean; firebase: FirebaseSettings | null; devLogin: boolean };

export function SignInScreen() {
  usePageTitle("Sign in");
  const { data: config, error, reload } = useApi<AuthConfig>("auth/config");
  const [next] = useState(() => afterSignIn(location.search)); // The address loses what was typed in Find once Firebase is used.
  const local = useAction();
  const google = useAction();
  const firebase = config?.firebase ?? null;
  const none = config && !config.github && !firebase;
  return (
    <Card title="Open your workspace">
      <p className="leading-relaxed text-muted">Sign in once to see the same repos, rules and agent handoffs on every computer.</p>
      <ErrorNote message={error?.message} retry={reload} />
      {!config && !error && <Loading what="sign-in" />}
      {(firebase || config?.github) && (
        <div className="grid gap-3">
          {firebase && (
            <Button
              size="large"
              disabled={google.busy}
              onClick={() =>
                void google.run(async () => {
                  const to = await signInWithGoogle(firebase, next);
                  if (to) location.assign(to);
                })
              }
            >
              Continue with Google
            </Button>
          )}
          {config?.github && <LinkButton kind={firebase ? "quiet" : undefined} href={`/api/auth/github?next=${encodeURIComponent(next)}`}>Continue with GitHub</LinkButton>}
          <ErrorNote message={google.error} />
        </div>
      )}
      {firebase && <EmailSignIn settings={firebase} next={next} />}
      {none && (
        <p className="text-sm leading-relaxed text-muted">Sign-in is off until <Setting>GITHUB_CLIENT_ID</Setting> and <Setting>GITHUB_CLIENT_SECRET</Setting>, or the <Setting>FIREBASE_*</Setting> settings, are set.{!config.devLogin && " There's no other way to sign in on this site."}</p>
      )}
      {config?.devLogin && (
        <form
          className="grid gap-4 border-t border-line pt-6"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            void local.run(async () => {
              const reply = await request<{ next?: string }>("auth/dev", { method: "POST", body: { name: form.get("name"), email: form.get("email"), next } });
              location.assign(reply.next || "/app");
            });
          }}
        >
          <p className="text-sm text-muted">Signing in without an account is only for development on this computer.</p>
          <Field label="Name"><Input name="name" defaultValue="Local developer" /></Field>
          <Field label="Email"><Input name="email" type="email" defaultValue="dev@relay.local" /></Field>
          <ErrorNote message={local.error} />
          <Button type="submit" size="large" kind="quiet" disabled={local.busy}>Continue locally</Button>
        </form>
      )}
    </Card>
  );
}

type Mode = "sign-in" | "create" | "reset";

function EmailSignIn({ settings, next }: { settings: FirebaseSettings; next: string }) {
  const [mode, setMode] = useState<Mode>("sign-in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const action = useAction();
  const switchTo = (to: Mode) => {
    setMode(to);
    setSent(null);
    setUnverified(false);
    action.setError(null);
  };
  const submit = () =>
    action.run(async () => {
      setSent(null);
      setUnverified(false);
      if (mode === "reset") {
        await resetPassword(settings, email);
        setSent(`If ${email} has an account, a link to set a new password is on its way.`);
        return;
      }
      if (mode === "create") {
        await createAccount(settings, name, email, password);
        setMode("sign-in");
        setSent(`We sent a link to ${email}. Open it to confirm your address, then sign in here.`);
        return;
      }
      try {
        location.assign(await signInWithPassword(settings, email, password, next));
      } catch (error) {
        if (error instanceof NeedsVerification) setUnverified(true);
        throw error;
      }
    });
  const label = { "sign-in": "Sign in with email", create: "Create account", reset: "Send reset link" }[mode];
  const quietLink = "text-sm text-muted underline-offset-4 hover:text-fg hover:underline";
  return (
    <form
      className="grid gap-4 border-t border-line pt-6"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {mode === "create" && (
        <Field label="Name"><Input name="name" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /></Field>
      )}
      <Field label="Email">
        <Input name="email" type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
      </Field>
      {mode !== "reset" && (
        <Field label="Password">
          <Input
            name="password"
            type="password"
            required
            minLength={mode === "create" ? 8 : undefined}
            autoComplete={mode === "create" ? "new-password" : "current-password"}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
      )}
      {sent && <p role="status" className="text-sm leading-relaxed break-words text-muted">{sent}</p>}
      <ErrorNote message={action.error} />
      {unverified && (
        <button
          type="button"
          className={`justify-self-start ${quietLink}`}
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              await resendVerification(settings, email, password);
              setUnverified(false);
              setSent(`We sent a new link to ${email}.`);
            })
          }
        >
          Send the link again
        </button>
      )}
      <Button type="submit" size="large" kind="quiet" disabled={action.busy}>{label}</Button>
      <div className="flex flex-wrap justify-between gap-3">
        {mode === "sign-in" ? (
          <>
            <button type="button" className={quietLink} onClick={() => switchTo("create")}>Create an account</button>
            <button type="button" className={quietLink} onClick={() => switchTo("reset")}>Forgot password?</button>
          </>
        ) : (
          <button type="button" className={quietLink} onClick={() => switchTo("sign-in")}>Back to sign in</button>
        )}
      </div>
    </form>
  );
}

type Found = { workspaceName: string; email: string };

/** Turns a reply with this status into "there isn't one". Any other failure still fails. */
const noneWhen = (status: number) => (error: unknown) => {
  if (error instanceof ApiError && error.status === status) return null;
  throw error;
};

export const InviteScreen = () => <LeavePlace><Invite /></LeavePlace>;

function Invite() {
  usePageTitle("Join a workspace");
  const { token = "" } = useParams();
  const [state, setState] = useState<{ invite: Found | null; email: string | null } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const accept = useAction();
  const leave = useLeaving();
  useEffect(() => {
    let current = true;
    async function load() {
      setFailed(null);
      try {
        const invite = await request<Found>(`invites/${token}`).catch(noneWhen(404));
        const me = invite && (await request<{ user: { email: string } }>("me").catch(noneWhen(401)));
        if (current) setState({ invite, email: me?.user.email ?? null });
      } catch (error) {
        if (current) setFailed((error as Error).message);
      }
    }
    void load();
    return () => {
      current = false;
    };
  }, [token, attempt]);

  if (failed) return <Card title="Join a workspace"><ErrorNote message={failed} retry={() => setAttempt(attempt + 1)} /></Card>;
  if (!state) return <Card title="Join a workspace"><Loading what="invite" /></Card>;
  const { invite, email } = state;
  if (!invite) return <Card title="This invite doesn't work"><p className="leading-relaxed text-muted">It was already used or taken back. Ask your teammate for a new one.</p></Card>;
  const join = () =>
    accept.run(async () => {
      await request(`invites/${token}/accept`, { method: "POST" });
      forgetAll(); // The tab may have had another workspace open before.
      location.assign("/app");
    });
  return (
    <Card title={`Join ${invite.workspaceName}`}>
      {email && email !== invite.email ? (
        <p className="leading-relaxed break-words text-muted">This invite was sent to {invite.email}, and you're signed in as {email}. Sign in with the invited email to accept it.</p>
      ) : (
        <>
          <p className="leading-relaxed break-words text-muted">You'll join as {invite.email} and share its repos, rules and handoffs.</p>
          {email
            ? <Button size="large" disabled={accept.busy} onClick={() => leave("join", join)}>Accept invite</Button>
            : <LinkButton href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>Sign in to accept</LinkButton>}
          <ErrorNote message={accept.error} />
        </>
      )}
    </Card>
  );
}
