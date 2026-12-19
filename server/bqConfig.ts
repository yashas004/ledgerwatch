import crypto from 'node:crypto';

export interface BigQueryRuntimeConfig {
  projectId: string | null;
  datasetId: string;
  location: string;
  accessToken: string | null;
  source: 'gcp_metadata' | 'env' | 'auto_generated';
}

const SUPPORTED_BQ_LOCATIONS = new Set([
  'asia-south1',
  'asia-south2',
  'asia-northeast1',
  'asia-southeast1',
  'us-central1',
  'us-east1',
  'us-west1',
  'europe-west1',
  'europe-west4',
  'US',
  'EU',
]);

let cachedConfig: { value: BigQueryRuntimeConfig; expiresAt: number } | null = null;
const ensuredDatasets = new Set<string>();

async function fetchMetadata(pathSuffix: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 450);
  try {
    const res = await fetch(
      `http://metadata.google.internal/computeMetadata/v1/${pathSuffix}`,
      {
        headers: { 'Metadata-Flavor': 'Google' },
        signal: controller.signal,
      }
    );
    if (!res.ok) return null;
    const text = (await res.text()).trim();
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function generateDatasetId(projectId: string | null): string {
  if (!projectId) return 'ledgerwatch_payments';
  const suffix = crypto
    .createHash('sha256')
    .update(projectId)
    .digest('hex')
    .slice(0, 6);
  return `ledgerwatch_payments_${suffix}`;
}

export function resolveLocationFromRegion(rawRegion: string | null): string {
  if (!rawRegion) return 'asia-south1';
  const parts = rawRegion.trim().split('/');
  const region = parts[parts.length - 1] || '';
  if (SUPPORTED_BQ_LOCATIONS.has(region)) return region;
  if (region.startsWith('asia-south')) return 'asia-south1';
  if (region.startsWith('asia-')) return 'asia-southeast1';
  if (region.startsWith('europe-')) return 'europe-west1';
  if (region.startsWith('us-')) return 'us-central1';
  return 'asia-south1';
}

export async function resolveBigQueryRuntimeConfig(): Promise<BigQueryRuntimeConfig> {
  if (cachedConfig && cachedConfig.expiresAt > Date.now()) {
    return cachedConfig.value;
  }

  let projectId =
    process.env.GCP_PROJECT_ID?.trim() ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
    null;
  let accessToken = process.env.GCP_ACCESS_TOKEN?.trim() || null;
  let rawRegion =
    process.env.GOOGLE_CLOUD_REGION?.trim() ||
    process.env.CLOUD_RUN_REGION?.trim() ||
    null;
  let source: BigQueryRuntimeConfig['source'] = projectId ? 'env' : 'auto_generated';

  // On Cloud Run / GCE, auto-discover project, region, and short-lived ADC access token
  if (!projectId || !accessToken || !rawRegion) {
    const [metaProject, metaRegion, metaTokenJson] = await Promise.all([
      projectId ? Promise.resolve(projectId) : fetchMetadata('project/project-id'),
      rawRegion ? Promise.resolve(rawRegion) : fetchMetadata('instance/region'),
      accessToken
        ? Promise.resolve(null)
        : fetchMetadata('instance/service-accounts/default/token'),
    ]);

    if (metaProject && !projectId) {
      projectId = metaProject;
      source = 'gcp_metadata';
    }
    if (metaRegion && !rawRegion) {
      rawRegion = metaRegion;
    }
    if (metaTokenJson && !accessToken) {
      try {
        const parsed = JSON.parse(metaTokenJson) as { access_token?: string };
        if (parsed.access_token) {
          accessToken = parsed.access_token;
          source = 'gcp_metadata';
        }
      } catch {
        // Ignore malformed token payload
      }
    }
  }

  const location = resolveLocationFromRegion(rawRegion);
  const datasetId = generateDatasetId(projectId);

  const value: BigQueryRuntimeConfig = {
    projectId,
    datasetId,
    location,
    accessToken,
    source,
  };

  // Cache for 5 minutes (safe within GCP metadata token 1-hour lifetime)
  cachedConfig = {
    value,
    expiresAt: Date.now() + 5 * 60_000,
  };

  return value;
}

export async function ensureBigQueryDataset(config: BigQueryRuntimeConfig): Promise<boolean> {
  if (!config.projectId || !config.accessToken) return false;
  const cacheKey = `${config.projectId}:${config.datasetId}`;
  if (ensuredDatasets.has(cacheKey)) return true;

  const baseUrl = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(config.projectId)}`;
  const headers = {
    Authorization: `Bearer ${config.accessToken}`,
    'Content-Type': 'application/json',
  };

  try {
    const checkRes = await fetch(
      `${baseUrl}/datasets/${encodeURIComponent(config.datasetId)}`,
      { headers }
    );
    if (checkRes.status === 404) {
      const createRes = await fetch(`${baseUrl}/datasets`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          datasetReference: {
            projectId: config.projectId,
            datasetId: config.datasetId,
          },
          location: config.location,
          friendlyName: 'Ledgerwatch Payments Audit Dataset',
        }),
      });
      if (!createRes.ok && createRes.status !== 409) {
        return false;
      }
    } else if (!checkRes.ok) {
      return false;
    }

    ensuredDatasets.add(cacheKey);
    return true;
  } catch {
    return false;
  }
}
