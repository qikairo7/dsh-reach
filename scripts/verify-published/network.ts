import {
  githubApiUrl,
  isRedirectStatus,
  MAX_REDIRECTS,
  MAX_TARBALL_BYTES,
  npmMetadataUrl,
  NPM_REGISTRY_ORIGIN,
  PublishedVerificationError,
  statusRetryable,
  validateGitHubAssetRedirect,
  type VerifyFetch,
} from './model.ts';

async function fetchOrNetworkError(fetchImpl: VerifyFetch, url: URL, init: RequestInit, label: string): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (error) {
    if (error instanceof PublishedVerificationError) throw error;
    throw new PublishedVerificationError(`${label} network request failed`, true);
  }
}

async function parseJsonResponse(response: Response, label: string): Promise<unknown> {
  if (response.status !== 200)
    throw new PublishedVerificationError(`${label} returned HTTP ${response.status}`, statusRetryable(response.status));
  let text: string;
  try {
    text = await response.text();
  } catch {
    throw new PublishedVerificationError(`${label} response body could not be read`, true);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new PublishedVerificationError(`${label} returned invalid JSON`, true);
  }
}

async function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    return;
  }
}

async function responseBuffer(response: Response, label: string, maxBytes: number): Promise<Buffer> {
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader !== null) {
    const declared = Number(lengthHeader);
    if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxBytes)
      throw new PublishedVerificationError(`${label} has invalid size`);
  }
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        await cancelReader(reader);
        throw new PublishedVerificationError(`${label} exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch (error) {
    if (error instanceof PublishedVerificationError) throw error;
    await cancelReader(reader);
    throw new PublishedVerificationError(`${label} response body could not be read`, true);
  }
  return Buffer.concat(chunks, total);
}

export async function fetchGitHubJson(fetchImpl: VerifyFetch, path: string, token: string, label: string): Promise<unknown> {
  const headers = new Headers({
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dsh-reach-verify-published',
  });
  if (token !== '') headers.set('Authorization', `Bearer ${token}`);
  const response = await fetchOrNetworkError(fetchImpl, githubApiUrl(path), { method: 'GET', headers, redirect: 'manual' }, label);
  return parseJsonResponse(response, label);
}

export async function fetchNpmJson(fetchImpl: VerifyFetch, packageName: string): Promise<unknown> {
  const headers = new Headers({ Accept: 'application/json', 'User-Agent': 'dsh-reach-verify-published' });
  const response = await fetchOrNetworkError(
    fetchImpl,
    npmMetadataUrl(packageName),
    { method: 'GET', headers, redirect: 'manual' },
    'npm metadata',
  );
  return parseJsonResponse(response, 'npm metadata');
}

export async function fetchNpmTarball(fetchImpl: VerifyFetch, url: URL): Promise<Buffer> {
  if (url.origin !== NPM_REGISTRY_ORIGIN || url.username !== '' || url.password !== '')
    throw new PublishedVerificationError('npm tarball URL must use the fixed official registry endpoint');
  const headers = new Headers({ 'User-Agent': 'dsh-reach-verify-published' });
  const response = await fetchOrNetworkError(fetchImpl, url, { method: 'GET', headers, redirect: 'manual' }, 'npm tarball');
  if (isRedirectStatus(response.status))
    throw new PublishedVerificationError('npm tarball must not redirect away from the official registry');
  if (response.status !== 200)
    throw new PublishedVerificationError(`npm tarball returned HTTP ${response.status}`, statusRetryable(response.status));
  return responseBuffer(response, 'npm tarball', MAX_TARBALL_BYTES);
}

export async function fetchGitHubAsset(
  fetchImpl: VerifyFetch,
  repository: string,
  assetId: number,
  token: string,
  label: string,
  maxBytes: number,
): Promise<Buffer> {
  const apiHeaders = new Headers({
    Accept: 'application/octet-stream',
    'User-Agent': 'dsh-reach-verify-published',
  });
  if (token !== '') apiHeaders.set('Authorization', `Bearer ${token}`);
  let currentUrl = githubApiUrl(`/repos/${repository}/releases/assets/${assetId}`);
  let response = await fetchOrNetworkError(fetchImpl, currentUrl, { method: 'GET', headers: apiHeaders, redirect: 'manual' }, label);
  let redirects = 0;
  while (isRedirectStatus(response.status)) {
    if (redirects >= MAX_REDIRECTS) throw new PublishedVerificationError(`${label} exceeded redirect limit`);
    const location = response.headers.get('location');
    if (location === null || location === '') throw new PublishedVerificationError(`${label} redirect is missing a location`);
    let resolved: URL;
    try {
      resolved = new URL(location, currentUrl);
    } catch {
      throw new PublishedVerificationError(`${label} redirect URL is invalid`);
    }
    currentUrl = validateGitHubAssetRedirect(resolved.href);
    const redirectHeaders = new Headers({
      Accept: 'application/octet-stream',
      'User-Agent': 'dsh-reach-verify-published',
    });
    response = await fetchOrNetworkError(fetchImpl, currentUrl, { method: 'GET', headers: redirectHeaders, redirect: 'manual' }, label);
    redirects += 1;
  }
  if (response.status !== 200) {
    const retryable = (redirects > 0 && response.status === 403) || statusRetryable(response.status);
    throw new PublishedVerificationError(`${label} returned HTTP ${response.status}`, retryable);
  }
  return responseBuffer(response, label, maxBytes);
}
