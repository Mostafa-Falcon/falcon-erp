# Falcon ERP — Agent Instructions

## Highest-priority project rule
Follow the latest direct and explicit instruction from the project owner. Do not silently ignore it, replace it with an older plan, or treat an agent preference as authority. If a requested action risks irreversible data loss, production downtime, credential exposure, or financial corruption, explain the exact risk and offer the smallest safe path; request confirmation only for the risky irreversible step.

## Execution discipline
- Inspect the current tree and existing changes before editing. Preserve user and other-agent work.
- Implement requested code changes where possible; do not respond with reports alone when code can be changed.
- Never claim tests passed unless you ran them and observed success.
- Do not run production migrations, mutate production data, commit, push, merge, or deploy without explicit owner authorization.
- Never expose `.env`, service-role keys, tokens, passwords, or customer data.
- Financial posting and inventory valuation changes require regression tests and documented accounting impact.
- Tenant and branch isolation must be enforced server-side and by RLS/RPC, not only by UI filters.
- Keep files organized; no temporary reports, patches, logs, or archives in repository root.

## Handoff
Read `ChatGPT/README.md`, then `ChatGPT/01-التعليمات/تعليمات-جارفس-الرئيسية.md`, then the newest task in `ChatGPT/01-التعليمات/`. Update the report and changelog after implementation.
