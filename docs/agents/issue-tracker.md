# Issue tracker: local Markdown

Specs and tickets are private local files ignored by Git; publish or share them only when explicitly requested. The ticket README and template are tracked.

- Use `tickets/<feature-slug>/spec.md` for a spec and `tickets/<feature-slug>/issues/<NN>-<slug>.md` for each ticket, numbered from `01` in dependency order. Use `tickets/<feature-slug>/map.md` when a skill needs a wayfinding map.
- Include category (`bug` or `enhancement`), one status from [triage-labels.md](./triage-labels.md), priority, acceptance criteria, validation, and blocking tickets. Reference the spec and related tickets; see [the ticket template](../../tickets/TEMPLATE.md).
- Keep proposals and unresolved decisions distinct from implemented behavior. Use `needs-info` when investigation or a decision blocks work, and `ready-for-agent` only when actionable.
- Update status and append material findings under `## Comments`. Mark work done only with evidence.
- When a skill says publish or fetch an issue or spec, write or read the appropriate local file. Do not create GitHub issues unless explicitly requested.

The project-local `setup-matt-pocock-skills`, `to-spec`, `to-tickets` and `triage` skills originate from the installed Matt Pocock plugin, version 1.3.2 ([upstream](https://github.com/mattpocock/skills)). Other Matt Pocock skills are available through the installed plugin. Revisit local copies when upgrading the plugin.
