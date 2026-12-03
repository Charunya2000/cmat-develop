// In Next.js, env vars must use process.env (NEXT_PUBLIC_ prefix for client-visible).
// The default points to the Next.js proxy route, which forwards to the Azure backend.
// To override the backend base URL, set NEXT_PUBLIC_CMAT_API_URL in .env.local.

const DEFAULT_API_URL = '/api/cmat/extract-profile';

export const INGESTION_API_URL =
  process.env.NEXT_PUBLIC_CMAT_API_URL || DEFAULT_API_URL;

export const INTAKE_MODE =
  process.env.NEXT_PUBLIC_INTAKE_MODE || 'llm-extraction';

// API key is now server-side only (set CMAT_API_KEY in .env.local, no NEXT_PUBLIC prefix).
// Client code never needs the key — the proxy route adds it.
export const INGESTION_API_KEY = '';

export const SUMMARY_API_URL = process.env.NEXT_PUBLIC_SUMMARY_API_URL || '';
export const SUMMARY_API_KEY = '';
export const ENABLE_LLM_SUMMARY = process.env.NEXT_PUBLIC_ENABLE_LLM_SUMMARY === 'true';
