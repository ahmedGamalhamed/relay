# Handover

What is under way, what was decided and what comes next. Newest first.

## Plugin directories (AHM-185), 2026-12-31

**State:** prepared, not submitted. The Claude connector has been listed since 2026-12-23. OpenAI has a private draft of
version 1.0.0, and its check of the listing text found nothing. The steps and form answers are in
[plugin-directories.md](plugin-directories.md).

**Decided:**
- ChatGPT gets its own small package, `packages/openai-plugin`, because OpenAI refuses hooks.
- The Claude plugin has no `version`, so people get each commit.
- OpenID and UserInfo, which let companies limit sign-in by email domain, were left out. OpenAI doesn't require them.

**Next:**
1. Merge, so that the new tool labels, `/docs#help` and the domain check are live.
2. Create the review account and fill it.
3. Submit the Claude plugin.
4. On OpenAI: verify the domain, connect, rescan, add the reviewer's sign-in and the video, submit.
5. Tell Anthropic about the connector's changed tool labels and instructions (directory@anthropic.com), then reconnect
   Versolle in claude.ai to get them.
