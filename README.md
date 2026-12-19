# Ledgerwatch — AI Auditor for Payments Data

Ledgerwatch is an AI financial auditor built for India's 10 crore+ MSMEs reconciling Razorpay, Paytm, and UPI payment gateway exports into Google BigQuery and accounting books.

**"Gemini decides, tools verify."** Every rupee finding cites the deterministic tool output and read-only SQL query behind it — grounded, not guessed.

## Architecture

```mermaid
flowchart LR
  UI["React + Vite Web UI<br/>Upload CSV/JSON/PDF/Screenshot<br/>Bilingual EN/HI Audit Report"]
  CR["Cloud Run Service (asia-south1)<br/>Express + TS Agent Loop<br/>Rate Limited · Min Instances 0"]
  GM["Gemini API (gemini-4-hydrogen)<br/>Multimodal Ingest · Function Calling<br/>Grounded Bilingual JSON Output"]
  TOOLS["Deterministic Audit Tools<br/>schema-drift-watch · bq-cost-guard<br/>Read-Only SQLite / BigQuery Engine"]
  BQ["BigQuery (asia-south1)<br/>Free Dry-Run Cost Check<br/>Read-Only Anomaly SQL"]
  SM["Secret Manager<br/>GEMINI_API_KEY"]

  UI --> CR
  CR <--> GM
  CR --> TOOLS
  TOOLS --> BQ
  SM -.-> CR
```

## Core Features

1. **Multimodal Ingest**: Upload CSV, JSON, PDF settlement reports, or PNG/JPG dashboard screenshots. CSV/JSON are parsed deterministically; PDFs and screenshots are extracted into normalized rows using `gemini-4-hydrogen` multimodal structured output.
2. **Dynamic Function Calling**: Gemini chooses which verification tools to call and in what order (`diff_schema`, `dry_run_bigquery_cost`, `run_anomaly_sql`, `check_reconciliation_totals`, `generate_remediation_plan`).
3. **Schema Drift Watch**: Compares incoming gateway columns and inferred BigQuery types against the production baseline, flags breaking renames/retypes (e.g. `amount_paise INT64` → `txn_amount STRING "₹4,250.00"`), and outputs a safe BigQuery staging view.
4. **BigQuery Cost Guard**: Previews scan bytes, USD/INR cost, and monthly 1 TiB free-tier usage BEFORE running read-only SQL. Blocks all write/DDL statements (`DROP`, `DELETE`, `UPDATE`, `INSERT`, `PRAGMA`, stacked queries).
5. **Grounded English & Hindi Explanations**: Every finding includes exact ₹ impact, affected `payment_id`s, actionable steps in English and Devanagari Hindi, and clickable citations linking directly to the raw tool output.

## Running Locally

```bash
npm install
# Set GEMINI_API_KEY in your environment (never commit keys)
export GEMINI_API_KEY="your-key"
npm run dev
```

Open `http://localhost:3000` and click **Run 90s Demo** to audit the bundled Razorpay v2.4 drifted settlement export end-to-end.

## Automated Tests & Prompt-Injection Eval

```bash
npm test      # Deterministic parser, schema drift, cost guard, SQL injection & reconciliation tests
npm run eval  # 16-case safety, accuracy, bilingual & prompt-injection evaluation suite
```

## Deploying to Google Cloud Run (<= $5/mo Budget)

```bash
export PROJECT_ID="your-gcp-project-id"
export REGION="asia-south1"
export BILLING_ACCOUNT_ID="XXXXXX-XXXXXX-XXXXXX"

# 1. Provision APIs, least-privilege SA, IAM, Artifact Registry, GCS, BigQuery, Secret Manager, and $5 budget alert
bash infra/setup.sh

# 2. Populate GEMINI_API_KEY in Secret Manager
printf "%s" "$GEMINI_API_KEY" | gcloud secrets versions add ledgerwatch-gemini-key --data-file=-

# 3. Build and deploy via Cloud Build -> Artifact Registry -> Cloud Run
gcloud builds submit --config=cloudbuild.yaml --substitutions=_REGION=$REGION
```

To remove all provisioned GCP resources cleanly:

```bash
bash infra/teardown.sh
```

## Monthly Cost Estimate

| Service | Free Tier | Estimated Monthly Cost |
| --- | --- | --- |
| Cloud Run (`asia-south1`, `min-instances=0`, `512Mi`) | 2M requests + 180k vCPU-sec | $0.00 |
| BigQuery (`asia-south1`, dry runs + read-only SQL) | 1 TiB queries + 10 GiB storage | $0.00 |
| Gemini API (`gemini-4-hydrogen`) | Flash-class low-cost tokens | $0.30 – $1.20 |
| Secret Manager + Artifact Registry + GCS | 6 versions / 0.5 GB / 5 GB | $0.10 – $0.30 |
| **Total** | **Budget alerts at 50% / 90% / 100%** | **$0.40 – $1.50 / mo** |
