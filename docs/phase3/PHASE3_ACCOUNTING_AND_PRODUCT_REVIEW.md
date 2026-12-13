# Falcon ERP — Phase 3: Accounting, Inventory, SaaS & Product Readiness

Date: 2026-12-13  
Scope: Static source review and additive client/schema changes only. No production database, live Supabase, payment gateway, or external messaging service was accessed.

## Implemented in this worktree

1. **Tenant visual identity foundation**
   - Added optional `brand_primary_color` and `brand_accent_color` to `Organization`.
   - Added additive migration `202612130000_30_organization_branding.sql`.
   - Added cloud-column allow-list entries so the fields can sync.
   - Added `/settings/branding` for organization logo and color selection, with 1 MiB upload limit and file-type validation.
   - App shell applies tenant colors only after loading the current authenticated organization's local record; invalid colors are rejected and Falcon colors are the fallback.
   - Sidebar displays the organization's logo when available, otherwise `public/falcon-emblem.webp`.
   - The logo field currently reuses `organizations.logo_url`; therefore the uploaded image also becomes the invoice logo. Confirm this is desired before production rollout.

2. **Journal validation hardening (client/local path)**
   - `AccountingRepository.journalizeInline` now rounds each line to two currency decimals before checking balance.
   - Balance comparison is performed in integer minor units (piastres), not a floating-point tolerance.
   - Rejects negative/non-finite amounts and lines containing both debit and credit.
   - Account balance cache updates use the shared `roundMoney` helper.
   - This improves local validation but does not replace equivalent validation in every server RPC. Server-side enforcement remains mandatory.

## Important findings from source review

### Accounting

- The accounting repository uses double-entry journals and maintains `accounts.current_balance` as a cache. The ledger/journal must remain the source of truth; reconciliation must compare cached balances with journal-derived balances.
- The client catches and logs some accounting posting errors after a sale/update. A successful invoice must not be silently treated as fully posted if journal creation fails. Introduce a durable `accounting_status`/posting error state and retry/reconciliation workflow; do not swallow errors without visible operational alerting.
- Review all posting RPCs for atomicity: document, stock movement, treasury/contact balance, shift totals, and journal must commit together or return a definitive failure. Do not create compensating local mutations when the cloud result is uncertain.
- Enforce unique `(org_id, reference_type, reference_id, posting_version)` or an equivalent idempotency key for automatic journal posting. Reversals must be immutable and linked to the original entry.
- Period closing, locked accounting periods, opening balances, tax control accounts, discounts, shipping income/expense policy, cash/card settlement, and cost-of-goods treatment need explicit accounting policies and tests.

### Inventory / branch model

- `stock_levels` is warehouse-scoped; branch scope is derived through warehouse. The purchase weighted-average-cost update currently aggregates stock levels by product across all warehouses and updates `products.purchase_price` at product/org level. That means it is not a true independent per-branch valuation model. Before claiming branch-independent stock valuation, introduce branch/warehouse valuation layers (or a documented centralized cost policy) and test inter-branch transfers.
- Product purchase price is a shared product field, not a branch-specific cost layer. Do not patch this by merely filtering one query: define the valuation model first (moving weighted average per warehouse/branch, FIFO lots, or centralized cost) and migrate data safely.
- Verify all unit conversion paths use base quantity for stock and per-entered-unit cost for transaction value. `StockMovementService` documents `unitCost` as cost per entered unit; `total_cost` is `entered quantity × entered unit cost`. Keep this convention consistent in sales COGS, returns, batches, transfers, and purchase updates.
- Negative stock, lot expiry/FIFO, serial tracking, stocktake variances, damaged/expired goods, and transfer-in-transit need adversarial tests.

### SaaS tenancy / subscriptions / platform admin

- The tenancy trial migration adds trial fields and a trial-check RPC, but a full subscription ledger is still needed: plan, billing cycle, activation fee, amount, currency, period start/end, grace period, payment evidence, manual approval, suspension reason, and immutable payment history.
- Trial enforcement must be server-side on every protected write/RPC. Hiding buttons or client-side guards is not authorization.
- Monthly plan: EGP 900 first activation then EGP 200 per monthly renewal. Annual: EGP 3,000 upfront for 12 months and EGP 3,000 at each annual renewal. Free trial: 48 hours.
- A `super_admin` value stored in tenant-scoped user data is not sufficient platform authorization. Use a separate platform-admin allowlist/table with RLS and server-verified membership, MFA, and audited actions. Never expose service-role credentials in the browser.
- Platform admin MVP can be operated manually by Logixa staff at no new vendor cost: accounts, organizations, branches, trial countdown, plan, payment proof, manual activation/suspension, and audit trail. Do not add paid SMS, WhatsApp API, payment gateway, analytics, or external ticketing in launch phase. Use click-to-chat WhatsApp links and manual Vodafone Cash confirmation.

## Commercial capabilities: current state vs roadmap

| Capability | Source evidence / status | Recommendation |
|---|---|---|
| POS, sales invoices, returns, shifts | Existing modules | Add return-to-original-line caps, price override approval/audit and server authorization |
| Purchases, purchase returns, purchase orders | Existing modules | Supplier price history, landed cost, receiving workflow, duplicate supplier invoice checks |
| Accounting, chart, journal, trial balance, balance sheet, income/cash-flow reports | Existing modules | Posting health dashboard, close periods, immutable reversals, reconciliation and audit trails |
| Inventory, batches, transfers, stocktake, expiry | Existing modules | Per-branch valuation policy, reorder suggestions, dead-stock/aging, stock reservation |
| CRM, quotations, delivery, installments | Existing modules | Customer follow-up tasks, conversion funnel, credit limits and collection reminders |
| HR attendance, payroll, leave, advances, documents | Existing modules | Payroll approval, timesheet rules, overtime/absence policy, employee self-service later |
| Activity/monitoring and sync telemetry | Existing modules | Alert thresholds, failed sync queue workflow, operational audit log |
| Multi-activity domain profiles | Existing configuration | Complete activity-specific workflows/templates and permissions; do not show unrelated modules |
| Tenant branding | Implemented foundation in this phase | Add logo crop/preview, storage object upload instead of base64 in DB, contrast validation, PDF/print coverage |
| Platform owner console | Not proven complete in inspected routes | Build separately with platform-level authorization and audit log |
| E-invoicing / tax authority integration | Not established by source reviewed | Treat as separate integration project after tax/legal requirements are confirmed |
| Online payment collection / recurring billing | Not established | Keep manual activation for zero-cost launch; automate only after cash flow validates it |

## Release gates (must pass before production)

1. `npm ci`, `npx tsc --noEmit`, `npm run lint`, `npm run build`.
2. Apply migration to a disposable staging project first; verify migration idempotence and rollback/restore procedure.
3. Accounting golden tests for purchase → sale → partial return → full return → supplier payment → customer receipt → expense → shift close.
4. Verify each journal has debit=credit exactly to the piastre and one automatic posting per source document.
5. Compare stock ledger, stock levels, batches, and inventory valuation per branch/warehouse.
6. Two-device tests: offline sale, lost response, retry, duplicate click, concurrent stock depletion, edit/delete conflict, clock skew.
7. RLS matrix: owner, branch manager, cashier, accountant, warehouse keeper, platform admin; attempt cross-org and cross-branch reads/writes via direct API.
8. Verify all subscription and price override checks on server-side RPCs, not just React UI.
9. Rotate any Supabase secrets previously included in `.env` archives; use Vercel/Supabase environment secret stores and keep `.env` out of ZIPs and Git.

## Explicit limitations of this work session

- No production Supabase access was used and no customer/account data was moved.
- No service-role key was used. Therefore no real platform admin account, production subscription, or tenant payment can be activated here.
- Full financial correctness cannot be certified from static source review alone; it requires a disposable database, controlled fixtures, and live RPC integration tests.
- The organization logo is currently stored in the existing `logo_url` field as a data URL. This is acceptable only as a temporary low-volume implementation; move to private/public Supabase Storage with size limits and signed/public URLs before scale.
