import {
  asRecord,
  expectedReleaseTarballName,
  FULL_SHA,
  GITHUB_ASSET_DIGEST,
  hasOwn,
  MAX_CHECKSUM_BYTES,
  MAX_TARBALL_BYTES,
  PublishedVerificationError,
  requireArray,
  requireBoolean,
  requireNumber,
  requireString,
  SHA1SUM,
  SHA256SUM_LINE,
  SHA512_INTEGRITY,
  sha1Hex,
  sha256Hex,
  sha512Integrity,
  validateNpmTarballUrl,
  type NpmMetadata,
  type PublishedVerification,
  type ReleaseAsset,
  type ReleaseVerification,
  type VerifyFetch,
  type VerifyPublishedOptions,
} from './model.ts';
import { fetchGitHubAsset, fetchGitHubJson, fetchNpmJson, fetchNpmTarball } from './network.ts';

function parseReleaseAsset(value: unknown, index: number): ReleaseAsset {
  const label = `GitHub release assets[${index}]`;
  const record = asRecord(value, label);
  const id = requireNumber(record, 'id', label);
  if (!Number.isSafeInteger(id) || id <= 0) throw new PublishedVerificationError(`${label}.id must be a positive integer`);
  const name = requireString(record, 'name', label);
  if (name === '' || /[/\\\r\n]/u.test(name)) throw new PublishedVerificationError(`${label}.name must be a plain filename`);
  const size = requireNumber(record, 'size', label);
  if (!Number.isSafeInteger(size) || size < 0) throw new PublishedVerificationError(`${label}.size must be a non-negative integer`);
  const state = requireString(record, 'state', label);
  if (state !== 'uploaded') throw new PublishedVerificationError(`${label} is not uploaded yet`, true);
  if (!hasOwn(record, 'digest') || record.digest === null || record.digest === undefined)
    throw new PublishedVerificationError(`${label}.digest is not visible yet`, true);
  const digest = requireString(record, 'digest', label);
  if (!GITHUB_ASSET_DIGEST.test(digest)) throw new PublishedVerificationError(`${label}.digest must be a sha256 digest`);
  return { id, name, size, digest, state };
}

function parseChecksums(text: string, expectedTarballName: string): string {
  const lines = text.split(/\r?\n/u).filter((line) => line.length > 0);
  if (lines.length !== 1) throw new PublishedVerificationError('SHA256SUMS must contain exactly one tarball entry');
  const match = SHA256SUM_LINE.exec(lines[0]);
  if (match === null) throw new PublishedVerificationError('SHA256SUMS entry is invalid');
  const digest = match[1];
  const filename = match[2];
  if (filename !== expectedTarballName) throw new PublishedVerificationError('SHA256SUMS entry does not match the release tarball');
  return digest;
}

async function verifyGitHubTag(fetchImpl: VerifyFetch, repository: string, tag: string, sha: string, token: string): Promise<void> {
  const raw = await fetchGitHubJson(fetchImpl, `/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`, token, 'GitHub tag ref');
  const ref = asRecord(raw, 'GitHub tag ref');
  if (requireString(ref, 'ref', 'GitHub tag ref') !== `refs/tags/${tag}`)
    throw new PublishedVerificationError('GitHub tag ref name does not match the release tag');
  const object = asRecord(ref.object, 'GitHub tag ref object');
  const objectType = requireString(object, 'type', 'GitHub tag ref object');
  const objectSha = requireString(object, 'sha', 'GitHub tag ref object');
  if (!FULL_SHA.test(objectSha)) throw new PublishedVerificationError('GitHub tag ref object sha is not a full commit hash');
  if (objectType === 'commit') {
    if (objectSha !== sha) throw new PublishedVerificationError('GitHub tag does not point at the exact published commit');
    return;
  }
  if (objectType !== 'tag') throw new PublishedVerificationError(`GitHub tag ref points at unsupported object type ${objectType}`);
  const annotatedRaw = await fetchGitHubJson(fetchImpl, `/repos/${repository}/git/tags/${objectSha}`, token, 'GitHub annotated tag');
  const annotated = asRecord(annotatedRaw, 'GitHub annotated tag');
  const target = asRecord(annotated.object, 'GitHub annotated tag object');
  if (requireString(target, 'type', 'GitHub annotated tag object') !== 'commit')
    throw new PublishedVerificationError('GitHub annotated tag does not target a commit');
  if (requireString(target, 'sha', 'GitHub annotated tag object') !== sha)
    throw new PublishedVerificationError('GitHub annotated tag does not point at the exact published commit');
}

async function verifyGitHubRelease(
  fetchImpl: VerifyFetch,
  repository: string,
  tag: string,
  version: string,
  packageName: string,
  token: string,
): Promise<ReleaseVerification> {
  const raw = await fetchGitHubJson(fetchImpl, `/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`, token, 'GitHub release');
  const release = asRecord(raw, 'GitHub release');
  if (requireString(release, 'tag_name', 'GitHub release') !== tag)
    throw new PublishedVerificationError('GitHub release tag does not match the release tag');
  if (requireBoolean(release, 'draft', 'GitHub release')) throw new PublishedVerificationError('GitHub release is still a draft', true);
  if (requireBoolean(release, 'prerelease', 'GitHub release'))
    throw new PublishedVerificationError('GitHub release must not be a prerelease');
  const publishedAt = release.published_at;
  if (publishedAt === null || publishedAt === undefined) throw new PublishedVerificationError('GitHub release is not published yet', true);
  if (typeof publishedAt !== 'string' || publishedAt.trim() === '' || Number.isNaN(Date.parse(publishedAt)))
    throw new PublishedVerificationError('GitHub release published_at is invalid');
  const assetValues = requireArray(release, 'assets', 'GitHub release');
  const assets = assetValues.map((value, index) => parseReleaseAsset(value, index));
  const names = new Set<string>();
  for (const asset of assets) {
    if (names.has(asset.name)) throw new PublishedVerificationError(`GitHub release contains duplicate asset ${asset.name}`);
    names.add(asset.name);
  }
  const expectedTarballName = expectedReleaseTarballName(packageName, version);
  const tarballs = assets.filter((asset) => asset.name.endsWith('.tgz'));
  if (tarballs.length === 0) throw new PublishedVerificationError('GitHub release tarball asset is not visible yet', true);
  if (tarballs.length !== 1) throw new PublishedVerificationError('GitHub release must contain exactly one tarball asset');
  const tarballAsset = tarballs[0];
  if (tarballAsset === undefined) throw new PublishedVerificationError('GitHub release tarball asset is missing');
  if (tarballAsset.name !== expectedTarballName)
    throw new PublishedVerificationError(`GitHub release tarball must be named ${expectedTarballName}`);
  const byName = new Map(assets.map((asset) => [asset.name, asset]));
  for (const required of [expectedTarballName, 'SHA256SUMS', 'engineering-changelog.json', 'engineering-changelog.md']) {
    if (!byName.has(required)) throw new PublishedVerificationError(`GitHub release asset ${required} is not visible yet`, true);
  }
  const checksumsAsset = byName.get('SHA256SUMS');
  if (checksumsAsset === undefined) throw new PublishedVerificationError('GitHub release SHA256SUMS asset is missing', true);
  const checksumsBuffer = await fetchGitHubAsset(
    fetchImpl,
    repository,
    checksumsAsset.id,
    token,
    'GitHub release SHA256SUMS asset',
    MAX_CHECKSUM_BYTES,
  );
  if (checksumsBuffer.length !== checksumsAsset.size)
    throw new PublishedVerificationError('GitHub release SHA256SUMS size does not match metadata');
  if (`sha256:${sha256Hex(checksumsBuffer)}` !== checksumsAsset.digest)
    throw new PublishedVerificationError('GitHub release SHA256SUMS digest does not match metadata');
  const expectedTarballSha256 = parseChecksums(checksumsBuffer.toString('utf8'), expectedTarballName);
  if (tarballAsset.digest !== `sha256:${expectedTarballSha256}`)
    throw new PublishedVerificationError('GitHub release tarball digest does not match SHA256SUMS');
  const tarballBuffer = await fetchGitHubAsset(
    fetchImpl,
    repository,
    tarballAsset.id,
    token,
    'GitHub release tarball asset',
    MAX_TARBALL_BYTES,
  );
  if (tarballBuffer.length !== tarballAsset.size)
    throw new PublishedVerificationError('GitHub release tarball size does not match metadata');
  const actualTarballSha256 = sha256Hex(tarballBuffer);
  if (actualTarballSha256 !== expectedTarballSha256 || `sha256:${actualTarballSha256}` !== tarballAsset.digest)
    throw new PublishedVerificationError('GitHub release tarball bytes do not match the recorded digest');
  return {
    releaseTarballName: expectedTarballName,
    tarballBuffer,
    tarballSha256: actualTarballSha256,
  };
}

async function verifyNpmMetadata(fetchImpl: VerifyFetch, packageName: string, version: string): Promise<NpmMetadata> {
  const raw = await fetchNpmJson(fetchImpl, packageName);
  const metadata = asRecord(raw, 'npm metadata');
  const distTags = asRecord(metadata['dist-tags'], 'npm dist-tags');
  const latest = requireString(distTags, 'latest', 'npm dist-tags');
  if (latest !== version) throw new PublishedVerificationError(`npm latest does not match ${version}`, true);
  const versions = asRecord(metadata.versions, 'npm versions');
  if (!hasOwn(versions, version)) throw new PublishedVerificationError(`npm version ${version} is not visible yet`, true);
  const versionEntry = asRecord(versions[version], `npm version ${version}`);
  if (requireString(versionEntry, 'name', `npm version ${version}`) !== packageName)
    throw new PublishedVerificationError('npm version package name does not match package.json');
  if (requireString(versionEntry, 'version', `npm version ${version}`) !== version)
    throw new PublishedVerificationError('npm version metadata does not match the published version');
  const dist = asRecord(versionEntry.dist, 'npm dist');
  const tarballRaw = requireString(dist, 'tarball', 'npm dist');
  const tarballUrl = validateNpmTarballUrl(tarballRaw, packageName, version);
  const integrity = requireString(dist, 'integrity', 'npm dist');
  if (!SHA512_INTEGRITY.test(integrity)) throw new PublishedVerificationError('npm dist.integrity must be a sha512 integrity value');
  const shasum = requireString(dist, 'shasum', 'npm dist');
  if (!SHA1SUM.test(shasum)) throw new PublishedVerificationError('npm dist.shasum must be a sha1 digest');
  return { npmLatest: latest, tarballUrl, integrity, shasum };
}

async function verifyNpmTarball(fetchImpl: VerifyFetch, metadata: NpmMetadata): Promise<Buffer> {
  const npmTarball = await fetchNpmTarball(fetchImpl, metadata.tarballUrl);
  if (sha512Integrity(npmTarball) !== metadata.integrity)
    throw new PublishedVerificationError('npm tarball integrity does not match registry metadata');
  if (sha1Hex(npmTarball) !== metadata.shasum) throw new PublishedVerificationError('npm tarball shasum does not match registry metadata');
  return npmTarball;
}

export async function verifyOnce(options: VerifyPublishedOptions, token: string, fetchImpl: VerifyFetch): Promise<PublishedVerification> {
  await verifyGitHubTag(fetchImpl, options.repository, options.tag, options.sha, token);
  const npmMetadata = await verifyNpmMetadata(fetchImpl, options.packageName, options.version);
  const release = await verifyGitHubRelease(fetchImpl, options.repository, options.tag, options.version, options.packageName, token);
  const npmTarball = await verifyNpmTarball(fetchImpl, npmMetadata);
  if (!release.tarballBuffer.equals(npmTarball))
    throw new PublishedVerificationError('npm tarball does not match the GitHub Release tarball');
  return {
    repository: options.repository,
    packageName: options.packageName,
    version: options.version,
    tag: options.tag,
    sha: options.sha,
    releaseTarballName: release.releaseTarballName,
    tarballSha256: release.tarballSha256,
    npmLatest: npmMetadata.npmLatest,
  };
}
