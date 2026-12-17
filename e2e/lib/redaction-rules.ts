export const SECRET_PARAM_SOURCE =
  '(?:x[-_])?(?:api[-_]?key|apikey|key|token|access[-_]?token|refresh[-_]?token|auth|authorization|bearer|secret|client[-_]?secret|password|passwd|pwd|sig|signature|cookie|session|session[-_]?id|credential)';

const SECRET_PARAM = new RegExp(`^${SECRET_PARAM_SOURCE}$`, 'iu');

export function isSecretParam(name: string): boolean {
  let decoded;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    return true;
  }
  return SECRET_PARAM.test(decoded);
}
