#!/usr/bin/env bash
# Ledgerwatch — Clean GCP Infrastructure Teardown Script
set -euo pipefail

PROJECT_ID="${PROJECT_ID:?Set PROJECT_ID before running infra/teardown.sh}"
REGION="${REGION:-$(gcloud config get-value run/region 2>/dev/null || echo asia-south1)}"
REGION="${REGION:-asia-south1}"
SERVICE_NAME="ledgerwatch"
RUNTIME_SA_EMAIL="ledgerwatch-runtime@${PROJECT_ID}.iam.gserviceaccount.com"
REPO_NAME="ledgerwatch-repo"
PROJECT_HASH="$(printf '%s' "${PROJECT_ID}" | sha256sum | cut -c1-6)"
BQ_DATASET="ledgerwatch_payments_${PROJECT_HASH}"
BUCKET_NAME="${PROJECT_ID}-ledgerwatch-uploads"
SECRET_NAME="ledgerwatch-gemini-key"

echo "# 1. Delete Cloud Run service"
gcloud run services delete "${SERVICE_NAME}" --region="${REGION}" --project="${PROJECT_ID}" --quiet || true

echo "# 2. Delete Artifact Registry repository"
gcloud artifacts repositories delete "${REPO_NAME}" --location="${REGION}" --project="${PROJECT_ID}" --quiet || true

echo "# 3. Delete BigQuery dataset and tables"
bq --project_id="${PROJECT_ID}" rm -r -f -d "${BQ_DATASET}" || true

echo "# 4. Delete Cloud Storage upload bucket"
gcloud storage rm -r "gs://${BUCKET_NAME}" --quiet || true

echo "# 5. Delete Secret Manager secret"
gcloud secrets delete "${SECRET_NAME}" --project="${PROJECT_ID}" --quiet || true

echo "# 6. Delete dedicated runtime service account"
gcloud iam service-accounts delete "${RUNTIME_SA_EMAIL}" --project="${PROJECT_ID}" --quiet || true

echo "Ledgerwatch GCP resources removed cleanly."
