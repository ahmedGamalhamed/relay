// Sign-in and invites: the screens people see before they're in a workspace.
import { useEffect, useState, type ReactNode } from "react";
import { useParams } from "react-router";
import { Button, LinkButton } from "../../components/ui/Button";
import { Field, Input } from "../../components/ui/controls";
import { ErrorNote, Loading } from "../../components/ui/feedback";
import { Logo } from "../../components/ui/Logo";
import { ApiError, request, useAction, useApi } from "../api";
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

export function SignInScreen() {
  usePageTitle("Sign in");
  const { data: config, error, reload } = useApi<{ github: boolean; devLogin: boolean }>("auth/config");
  const next = afterSignIn(location.search);
  const local = useAction();
  return (
    <Card title="Open your workspace">
      <p className="leading-relaxed text-muted">Sign in with GitHub to use the same workspace on every computer.</p>
      <ErrorNote message={error?.message} retry={reload} />
      {!config && !error && <Loading what="sign-in" />}
      {config?.github && <LinkButton href={`/api/auth/github?next=${encodeURIComponent(next)}`}>Continue with GitHub</LinkButton>}
      {config && !config.github && (
        <p className="text-sm leading-relaxed text-muted">GitHub sign-in is off until <Setting>GITHUB_CLIENT_ID</Setting> and <Setting>GITHUB_CLIENT_SECRET</Setting> are set.{!config.devLogin && " There's no other way to sign in on this site."}</p>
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
          <p className="text-sm text-muted">Signing in without GitHub is only for development on this computer.</p>
          <Field label="Name"><Input name="name" defaultValue="Local developer" /></Field>
          <Field label="Email"><Input name="email" type="email" defaultValue="dev@relay.local" /></Field>
          <ErrorNote message={local.error} />
          <Button type="submit" size="large" kind="quiet" disabled={local.busy}>Continue locally</Button>
        </form>
      )}
    </Card>
  );
}

type Found = { workspaceName: string; email: string };

/** Turns a reply with this status into "there isn't one". Any other failure still fails. */
const noneWhen = (status: number) => (error: unknown) => {
  if (error instanceof ApiError && error.status === status) return null;
  throw error;
};

export function InviteScreen() {
  usePageTitle("Join a workspace");
  const { token = "" } = useParams();
  const [state, setState] = useState<{ invite: Found | null; email: string | null } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const accept = useAction();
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
      location.assign("/app");
    });
  return (
    <Card title={`Join ${invite.workspaceName}`}>
      {email && email !== invite.email ? (
        <p className="leading-relaxed break-words text-muted">This invite was sent to {invite.email}, and you're signed in as {email}. Sign in with the invited email to accept it.</p>
      ) : (
        <>
          <p className="leading-relaxed break-words text-muted">You'll join as {invite.email} and share its projects, rules and handoffs.</p>
          {email
            ? <Button size="large" disabled={accept.busy} onClick={join}>Accept invite</Button>
            : <LinkButton href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}>Sign in to accept</LinkButton>}
          <ErrorNote message={accept.error} />
        </>
      )}
    </Card>
  );
}
