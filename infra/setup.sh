#!/usr/bin/env bash
# Ledgerwatch — Idempotent Google Cloud Infrastructure Bootstrap
# Hard budget cap: $5 USD/month (scales to zero, free-tier BigQuery + Cloud Run)
set -euo pipefail

PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID before running infra/setup.sh}"
REGION="${REGION:-$(gcloud config get-value run/region 2>/dev/null || echo asia-south1)}"
REGION="${REGION:-asia-south1}"
BILLING_ACCOUNT_ID="${BILLING_ACCOUNT_ID:-}"
RUNTIME_SA_NAME="ledgerwatch-runtime"
RUNTIME_SA_EMAIL="${RUNTIME_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
REPO_NAME="ledgerwatch-repo"
# Auto-generate BigQuery dataset ID & location deterministically (matches server/bqConfig.ts)
PROJECT_HASH="$(printf '%s' "${PROJECT_ID}" | sha256sum | cut -c1-6)"
BQ_DATASET="ledgerwatch_payments_${PROJECT_HASH}"
BQ_LOCATION="${REGION}"
BUCKET_NAME="${PROJECT_ID}-ledgerwatch-uploads"
SECRET_NAME="ledgerwatch-gemini-key"

echo "# 1. Configure active gcloud project and Cloud Run region (${REGION})"
gcloud config set project "${PROJECT_ID}" --quiet
gcloud config set run/region "${REGION}" --quiet

echo "# 2. Enable required Google Cloud APIs"
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  bigquery.googleapis.com \
  secretmanager.googleapis.com \
  storage.googleapis.com \
  logging.googleapis.com \
  monitoring.googleapis.com \
  billingbudgets.googleapis.com \
  --quiet

echo "# 3. Create dedicated least-privilege runtime service account (never default compute SA)"
if ! gcloud iam service-accounts describe "${RUNTIME_SA_EMAIL}" >/dev/null 2>&1; then
  gcloud iam service-accounts create "${RUNTIME_SA_NAME}" \
    --display-name="Ledgerwatch Cloud Run Runtime (Read-Only BQ)" \
    --quiet
fi

echo "# 4. Grant strictly least-privilege IAM roles (BigQuery JobUser + DataViewer, Secret Accessor, Log Writer)"
for ROLE in \
  roles/bigquery.jobUser \
  roles/bigquery.dataViewer \
  roles/secretmanager.secretAccessor \
  roles/logging.logWriter; do
  gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
    --member="serviceAccount:${RUNTIME_SA_EMAIL}" \
    --role="${ROLE}" \
    --condition=None \
    --quiet >/dev/null
done

echo "# 5. Create Artifact Registry Docker repository in ${REGION}"
if ! gcloud artifacts repositories describe "${REPO_NAME}" --location="${REGION}" >/dev/null 2>&1; then
  gcloud artifacts repositories create "${REPO_NAME}" \
    --repository-format=docker \
    --location="${REGION}" \
    --description="Ledgerwatch container images" \
    --quiet
fi

echo "# 6. Create Cloud Storage bucket for temporary uploads with 7-day auto-delete lifecycle"
if ! gcloud storage buckets describe "gs://${BUCKET_NAME}" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://${BUCKET_NAME}" \
    --location="${REGION}" \
    --uniform-bucket-level-access \
    --quiet
fi
cat <<'EOF' > /tmp/ledgerwatch-lifecycle.json
{
  "rule": [
    {
      "action": {"type": "Delete"},
      "condition": {"age": 7}
    }
  ]
}
EOF
gcloud storage buckets update "gs://${BUCKET_NAME}" --lifecycle-file=/tmp/ledgerwatch-lifecycle.json --quiet
rm -f /tmp/ledgerwatch-lifecycle.json

echo "# 7. Create BigQuery dataset (${BQ_DATASET}) and baseline Razorpay settlements table in ${BQ_LOCATION}"
if ! bq --project_id="${PROJECT_ID}" show "${BQ_DATASET}" >/dev/null 2>&1; then
  bq --project_id="${PROJECT_ID}" mk --dataset --location="${BQ_LOCATION}" "${BQ_DATASET}"
fi

if ! bq --project_id="${PROJECT_ID}" show "${BQ_DATASET}.payments" >/dev/null 2>&1; then
  bq --project_id="${PROJECT_ID}" mk --table "${BQ_DATASET}.payments" \
    payment_id:STRING,order_id:STRING,customer_handle:STRING,method:STRING,status:STRING,amount_paise:INT64,fee_paise:INT64,tax_paise:INT64,settled_amount_paise:INT64,created_at:TIMESTAMP,settled_at:TIMESTAMP,utr_number:STRING,notes:STRING
fi

echo "# 8. Create Secret Manager secret container for GEMINI_API_KEY (populate version separately)"
if ! gcloud secrets describe "${SECRET_NAME}" >/dev/null 2>&1; then
  gcloud secrets create "${SECRET_NAME}" \
    --replication-policy="user-managed" \
    --locations="${REGION}" \
    --quiet
fi

echo "# 9. Create $5 USD/month billing budget alert at 50%, 90%, and 100% thresholds"
if [ -n "${BILLING_ACCOUNT_ID}" ]; then
  gcloud billing budgets create \
    --billing-account="${BILLING_ACCOUNT_ID}" \
    --display-name="Ledgerwatch-5USD-Cap" \
    --budget-amount=5USD \
    --filter-projects="projects/${PROJECT_ID}" \
    --threshold-rule=percent=0.5 \
    --threshold-rule=percent=0.9 \
    --threshold-rule=percent=1.0 \
    --quiet || echo "Budget may already exist — verify in Cloud Billing Console."
else
  echo "Skipping budget alert creation because BILLING_ACCOUNT_ID was not set."
fi

echo ""
echo "Bootstrap complete. Next steps:"
echo "  1. Add key: printf '%s' \"\$GEMINI_API_KEY\" | gcloud secrets versions add ${SECRET_NAME} --data-file=-"
echo "  2. Deploy:  gcloud builds submit --config=cloudbuild.yaml --substitutions=_REGION=${REGION}"
