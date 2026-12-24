This policy covers the hosted Versolle at versolle.com, run by Ahmed Gamal, an individual based in Egypt, who decides how your data is used ("we", "us"). It says what Versolle stores about you, why, who else handles it, and how to get it changed or deleted. If you run Versolle on your own Cloudflare account, your data stays in that account and this policy doesn't apply to it.

## What we collect

**Your account.** When you sign in with GitHub or Google, we store your email address, name, profile picture and GitHub user id. If you sign in with an email and password, Firebase Authentication checks the password. We never receive or store it.

**Your GitHub access.** Signing in with GitHub gives us an access token for your account, which we keep so the workspace can show a linked repository's details, branches, open pull requests and issues. We also use it to see whether pull requests were merged and whether commits are on the repository's default branch, so tasks can show what was merged and move on by themselves. This check runs while someone in a workspace you belong to is using it, for example with Home or a project open. When that's another member, Versolle tries their access first, and can use yours if they haven't signed in with GitHub or GitHub refuses their access. We store the result on the task: which pull request merged, when, and its link. For a commit made directly on the default branch, we store the commit's date and link. Everyone in the workspace can see this, including members who can't open the repository on GitHub. GitHub's `repo` permission also allows changes, but Versolle only reads. You can withdraw it at any time in GitHub under Settings, Applications.

**Your workspace.** Everything you and your agents write: projects, context pages, rules, notes, topics, tasks, comments, checkpoints and handoffs, with the name of the agent and the computer that made each change. An invite stores the email address it was sent to.

**Agent connections.** For each connected agent we keep its name, the computer name it reports, when it last connected and whether it may change your workspace or only read it. Its token is stored only as a hash, so we can check it but can't read it back. To limit abuse, we count agent registrations from each network address for an hour.

**Payments.** Paddle sells the hosted plan as merchant of record, so your card details go to Paddle, never to us. We keep your Paddle customer id, subscription id and subscription status, and the notices Paddle sends us about changes to your subscription.

**How the site is used.** Google Analytics records the pages you visit, how you arrived, your browser and device type and your approximate location. It also records these actions: signing up or signing in (and with which method), connecting an agent (and which one), starting a ticket in Claude or copying its message (without the ticket's title or address), starting a checkout and paying (with the plan, price and Paddle's transaction id). In your workspace it learns only which kind of screen you opened, such as a ticket, a project or Settings, and never what it's called, its address or the links you press there. Invite pages don't load Google Analytics, and invite links are removed from every address sent to it. Cloudflare Web Analytics counts page views without cookies. Cloudflare also logs requests, including your IP address, to run and protect the service.

## Cookies

- `relay_session` keeps you signed in. Pages can't read it.
- `relay_oauth_state` and `relay_oauth_next` last 10 minutes while you sign in with GitHub.
- `relay_signed_in` lasts 5 minutes after you sign in, so the page can record the sign-up or sign-in once.
- Google Analytics sets `_ga` and `_ga_` cookies to recognize your browser across visits.
- Paddle and Firebase may set their own cookies during checkout and sign-in.

The site doesn't ask before setting these cookies. To keep Google Analytics from recording your visits, block it in your browser or install [Google's opt-out add-on](https://tools.google.com/dlpage/gaoptout).

## How we use it

We use your data to sign you in, run your workspace, send invites and notifications, bill your plan, keep the service secure and see which pages and features people use. We don't sell your personal data.

## Who else handles it

- **Cloudflare** hosts Versolle, stores its database, sends its email and runs Web Analytics.
- **Google** runs Firebase Authentication for Google and email sign-in, and Google Analytics.
- **GitHub** signs you in and provides your repositories' details.
- **Paddle** takes payments and handles invoices, tax and refunds.

The agents you connect, such as Claude Code or Codex, read and write your workspace on your behalf, or only read it if you chose read-only access. What they send to their own providers is covered by those providers' terms. These companies may process data outside your country, including in the United States.

## Who in your workspace sees what

Everyone in a workspace can see its projects, notes, topics, rules, tasks and handoffs, and who wrote them. When you invite someone, your workspace's name and your name appear in the invite.

## How long we keep it

We keep your account and workspace while your account exists. Agent sign-ins stop working after 30 days without use, and unused sign-in codes expire after 10 minutes. Google Analytics keeps visit-level data for 2 months. Paddle keeps billing records for as long as tax law requires.

## Your choices and rights

Write to us from your account's email address to get a copy of your data, correct it or delete your account. Deleting it removes your account and the workspaces where you are the only member. You can disconnect an agent in your workspace's Settings, and withdraw GitHub access in GitHub. Depending on where you live, for example in the EU, the UK or California, you may also have the right to object to some uses and to complain to your data protection authority.

Versolle isn't meant for children under 16.

## Changes to this policy

When we change this policy, we update the date at the top of this page. For a change that affects how we use data you've already given us, we'll also tell you in the app before it takes effect.

## Contact

Email [support@versolle.com](mailto:support@versolle.com) with any question about your data.
