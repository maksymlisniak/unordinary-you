# Unordinary You

Starter based on LinkShelf: Astro and React for the client, Hono on Cloudflare Workers for the API, Bun, and Drizzle for D1.

- `bun install` installs dependencies.
- `bun run dev` starts Astro in the background. Manage it with `bun run astro dev status`, `bun run astro dev logs`, and `bun run astro dev stop`.
- `bun run worker` starts Wrangler locally. Build the client first with `bun run build:client`; Astro proxies `/api` to the Worker on port 8787.
- `bun run lint`, `bunx tsc --noEmit`, and `bun run prettify` check and format the project.
- Define tables in `src/server/db/schema.ts` and use `bun run db:generate` to generate migrations. The Wrangler config includes a local D1 binding; apply migrations locally with `bunx wrangler d1 migrations apply DB --local`. Before deploying, create a Cloudflare D1 database and replace the placeholder `database_id` in `wrangler.jsonc` with its ID.
- The `impeccable` skill from LinkShelf is available locally in `.agent/skills` (ignored by Git).

No Cloudflare resources or deployment environments are configured yet.

## Clerk authentication

Create a Clerk application and copy `.env.example` to `.env`, setting its public key. Copy `.dev.vars.example` to `.dev.vars` and set the matching publishable and secret keys for the local Worker. Start or restart both servers after changing the keys. The sample UI signs in and calls the protected `/api/me` endpoint using a session token. Never expose the secret key to the client or commit it. For deployment, configure `CLERK_PUBLISHABLE_KEY` as a Worker variable and `CLERK_SECRET_KEY` as a Worker secret; the Astro build also needs `PUBLIC_CLERK_PUBLISHABLE_KEY`.
