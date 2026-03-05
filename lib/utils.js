/**
 * Normalizes a GitHub repository URL to a standard format.
 * @param {string} rawUrl - The raw GitHub repository URL.
 * @returns {{owner: string, repo: string}|null} - The normalized repository owner and name, or null if invalid.
 */
const MAX_URL_LENGTH = 2048;
const MAX_SECRET_LENGTH = 256;
const BLOCKED_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);
const PRIVATE_IP_PATTERNS = [
    /^10\./,
    /^172\.(1[6-9]|2\d|3[0-1])\./,
    /^192\.168\./,
    /^169\.254\./,
    /^0\./,
    /^127\./,
];
const IPV4_HOST = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export const sanitizeSecret = (secret, label) => {
  if (!secret) return '';
  const normalized = secret.toString().trim();
  if (normalized.length > MAX_SECRET_LENGTH) {
    throw new Error(`${label} is too long.`);
  }
  if (/[\u0000-\u001F\u007F]/.test(normalized)) {
    throw new Error(`${label} contains invalid characters.`);
  }
  return normalized;
};

export const validateCustomEndpoint = (endpoint) => {
    if (!endpoint) return '';
    let parsed;
    try {
        parsed = new URL(endpoint);
    } catch {
        throw new Error('Custom endpoint must be a valid HTTPS URL.');
    }

    if (parsed.protocol !== 'https:') {
        throw new Error('Custom endpoint must use HTTPS.');
    }

    const hostname = parsed.hostname.toLowerCase();
    const isIpLiteral = IPV4_HOST.test(hostname) || hostname.includes(':');
    if (BLOCKED_HOSTNAMES.has(hostname) || isIpLiteral || PRIVATE_IP_PATTERNS.some((pattern) => pattern.test(hostname))) {
        throw new Error('Custom endpoint cannot target private or loopback hosts.');
    }

    parsed.hash = '';
    return parsed.toString();
};

export const normalizeRepoUrl = (rawUrl) => {
    if (!rawUrl) return null;
    const trimmed = rawUrl.trim();
    // Add protocol if missing to make URL parsing more robust
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

    let parsed;
    try {
        parsed = new URL(candidate);
    } catch {
        return null;
    }

    const hostname = parsed.hostname.replace(/^www\./, '');
    if (hostname !== 'github.com') return null;

    const parts = parsed.pathname
        .replace(/\.git$/, '')
        .replace(/\/+$/, '')
        .split('/')
        .filter(Boolean);

    if (parts.length < 2) return null;

    const [owner, repo] = parts;
    return { owner, repo };
};
