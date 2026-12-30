# Agent guidelines

- Write project files and documentation in English unless requested otherwise.
- Use Bun and the commands in `package.json` and `README.md`. Start Astro with `bun run --bun astro dev --background`; manage it with `astro dev status`, `logs`, and `stop`. The Worker serves `dist`, so rebuild the client when verifying it through Wrangler.
- Keep modules focused and interfaces small. Use Astro for static content and React for interactive state. Check responsive and supported theme states when changing the interface.
- Use the module that owns a responsibility in `src/server`; never bypass or copy it. All AI communication goes through `providers/`, credits through `credits/`, the daily limit through `limits/`. `bun run lint` checks this. See [ADR 0001](./docs/adr/0001-server-module-boundaries.md).
- Write queries with Drizzle, only in `story/repository.ts`, `portrait/repository.ts`, `credits/`, `limits/`, `styles/` and `db/`. Do not use `prepare`, `sql.raw` or a whole query in `sql`. See [ADR 0001](./docs/adr/0001-server-module-boundaries.md).
- Protect generation and credit operations with verified Clerk identity and scope data to its owner. Keep secrets, private prompts, and user images out of Git, logs, and client code.
- Add structured logging in the same change as any new or modified server code; do not leave it for a follow-up. Log every failure, retry, fallback, and terminal state as `console.error({ event: "snake_case_name", ... })`, and key milestones with `console.info`. Include the entity ID, stage, attempt, and a safe error code. Never swallow an exception silently: a `catch` must log or rethrow, or have a comment explaining why the failure is expected. Do not log user content, prompts, user IDs, secrets, response bodies, or raw error messages that may contain them.
- Generate Drizzle migrations for schema changes. Test against an isolated D1 database and preserve existing data. Verify migration and deployment order before modifying remote resources.
- Run tests relevant to the change, `bun run lint`, and `bunx tsc --noEmit`; build the client and check client privacy for UI or deployment changes. Report checks that could not be run.
- For changes to background processing, credits, queues, retries, provider side effects, quotas, image retention, or related migrations and deployment, follow [RELIABILITY.md](./RELIABILITY.md).
- Consult Astro's guides when changing [routing or middleware](https://docs.astro.build/en/guides/routing/), [Astro components](https://docs.astro.build/en/basics/astro-components/), [framework components](https://docs.astro.build/en/guides/framework-components/), [content collections](https://docs.astro.build/en/guides/content-collections/), [styling](https://docs.astro.build/en/guides/styling/), or [internationalization](https://docs.astro.build/en/guides/internationalization/).

## Agent skills

- **Issue tracker:** Specs and tickets are local Markdown. See [issue-tracker.md](./docs/agents/issue-tracker.md).
- **Triage labels:** Use the statuses in [triage-labels.md](./docs/agents/triage-labels.md).
- **Domain docs:** This is a single-context project. See [domain.md](./docs/agents/domain.md) for glossary and ADR conventions.
