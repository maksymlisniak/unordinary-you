# 0001: Server module boundaries

**Status:** accepted, 2026-12-30

## Context

Modules in `src/server` used to do each other's work. Story code called fal directly. Four files outside `credits/` queried the credit tables. Deleting an account knew the tables and storage keys of stories and portraits. To change an AI model or a credit rule, you had to find and edit code in several places, and it was easy to miss one.

## Decision

Each module has one responsibility. When a module exists for something, other code uses it and never bypasses or repeats it. [ARCHITECTURE.md](../../ARCHITECTURE.md#server-modules) lists the modules.

**Imports**

- `providers/`, `limits/` and `credits/` do not import each other, `story/`, `portrait/` or the root `deletion.ts`. `providers/` does not import `db/` either.
- `image-processing/` does not import `story/`, `portrait/`, `credits/`, `limits/` or `providers/`.
- `story/` and `portrait/` do not import each other or the root `deletion.ts`.
- Everyone else imports `providers/` only through its index. Only `providers/fal/` knows fal's API.

**Queries**

- Only `story/repository.ts`, `portrait/repository.ts`, `credits/`, `limits/`, `styles/` and `db/` import the database client and the tables. Other files may import their types.
- The credit tables belong to `credits/`, and the daily limit's table to `limits/`.
- Queries use Drizzle's query builder. `sql` is only for a part the builder lacks. `prepare`, `sql.raw` and whole queries in `sql` are not allowed.

`bun run lint` checks these rules with ESLint's own `no-restricted-imports` and `no-restricted-syntax`. Test files are exempt, because some tests drive several modules on purpose.

## Reasons

- **One place to change.** Another text model on the same provider route needs one entry in `providers/models.ts` and one changed name in `story/pipeline.ts`.
- **Safe money rules.** Credits and the daily limit prevent double payment and overspending. They are easier to check when one module holds them.
- **Safe queries.** The conditions that protect a change of state are in one file per module, so they are easier to check.
- **Lint instead of trust.** A written rule is forgotten. A failing check is not.
- **No new dependency.** The built-in ESLint rules cover the usual ways to write an import.

## Consequences

- Some work needs a call through another module, even when a direct query would be shorter.
- A new folder in `src/server` gets the general rules. If it may query the database or needs its own limits, add a block to `eslint.config.js`. A later ESLint block replaces an earlier one for the same rule, so each file must match one block that lists all of its rules.
- ESLint reads text and does not follow values. It misses, for example, a whole query stored in a variable first, a table name built from parts, `db["run"]`, or another module's code passed on by a third file. Reviews must look for these.
- `providers/models.ts` may link to pages on `fal.ai`, because it records where a price comes from. fal's API and file hosts stay in `providers/fal/`.
