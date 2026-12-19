# Architecture & Engineering Decisions (DECISIONS.md)

## 1. Build Type: Agentic App with Gemini Function Calling (Server-Side)
- **Decision**: Use `@google/genai` Interactions API (`ai.interactions.create`) with `gemini-4-hydrogen` and 5 declared server-side verification tools (`diff_schema`, `dry_run_bigquery_cost`, `run_anomaly_sql`, `check_reconciliation_totals`, `generate_remediation_plan`).
- **Why**: Payment exports vary widely across gateways (Razorpay, Paytm, UPI PDFs, dashboard screenshots). Dynamic tool calling lets Gemini inspect the incoming file and decide which checks to run while deterministic code verifies every single ₹ figure and BigQuery scan cost.
- **Trade-off**: Slightly higher latency (~4–10s per full multi-turn audit) compared to a rigid hardcoded script, traded for genuine adaptability and traceable tool proof.

## 2. Single-Container Express + Vite/React on Cloud Run (`asia-south1`)
- **Decision**: Serve both the React SPA and the Express `/api/*` agent backend from one Node 22 container on Cloud Run with `--min-instances=0`, `--memory=512Mi`, `--max-instances=2`.
- **Why**: Eliminates CORS complexity, keeps deployment to a single Cloud Run service inside the free tier, and satisfies the hard $5/mo cap. `asia-south1` (Mumbai) minimizes latency for Indian MSME users and supports Cloud Run, BigQuery, Artifact Registry, Secret Manager, and GCS.
- **Trade-off**: In-memory session storage (30-minute TTL) is instance-local; sufficient for single-container MSME audit bursts without adding always-on database costs.

## 3. Read-Only SQL Execution via Built-In `node:sqlite` + Optional Live BigQuery Dry Run
- **Decision**: Execute anomaly SQL locally inside an ephemeral `:memory:` `node:sqlite` database locked with `PRAGMA query_only = ON` plus a strict regex/keyword read-only validator, paired with a BigQuery columnar dry-run cost estimator (which automatically upgrades to the live BigQuery Jobs `dryRun: true` REST API when `GCP_PROJECT_ID` and ADC token are configured).
- **Why**: Zero native compilation issues, zero external database cost, immediate live usability in any sandbox without needing pre-loaded BigQuery tables, and 100% immunity to destructive SQL (`DROP`, `DELETE`, `UPDATE`, `INSERT`, `ATTACH`, stacked queries).

## 4. Zero Server-Side Retention (`store: false`) & Prompt-Injection Isolation
- **Decision**: All `ai.interactions.create` calls pass `store: false`, replaying steps statelessly during the function-calling loop. Uploaded payment notes and user messages are wrapped in explicit `<untrusted_payment_data_sample>` / `<untrusted_user_message>` delimiters.
- **Why**: Financial ledgers contain customer VPAs, order IDs, and merchant notes. Stateless calls avoid retaining customer rows on external servers, and explicit delimiting blocks prompt injections hidden inside transaction notes.

## 5. Human-in-the-Loop Guardrail
- **Decision**: Ledgerwatch never initiates refunds, Razorpay disputes, emails, or BigQuery DDL mutations automatically.
- **Why**: Reversing or modifying financial transactions is irreversible. Ledgerwatch outputs exact `payment_id` dispute lists and copyable BigQuery staging SQL for explicit human review and execution.
