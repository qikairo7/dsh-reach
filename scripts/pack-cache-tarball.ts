import { gunzipSync } from 'node:zlib';

export function tarballFiles(bytes: Buffer): Map<string, Buffer> {
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new Error('安装包不是 gzip 格式');
  const tar = gunzipSync(bytes);
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0 || byte === 48)) break;
    const text = (start: number, end: number) => header.subarray(start, end).toString('utf8').split('\0', 1)[0] ?? '';
    const checksum = text(148, 156).trim();
    const sum = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
    const sizeText = text(124, 136).trim();
    const size = sizeText === '' ? 0 : Number.parseInt(sizeText, 8);
    const type = String.fromCharCode(header[156] ?? 0);
    if (!/^[0-7]+$/u.test(checksum) || Number.parseInt(checksum, 8) !== sum || !/^[0-7]*$/u.test(sizeText)) {
      throw new Error('安装包 tar 头无效');
    }
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) throw new Error('安装包 tar 长度无效');
    const prefix = text(345, 500);
    const name = prefix === '' ? text(0, 100) : `${prefix}/${text(0, 100)}`;
    const end = offset + 512 + size;
    if (name !== 'package/' && !name.startsWith('package/')) throw new Error('安装包路径越界');
    const relative = name.slice('package/'.length);
    if (
      relative === '' ||
      relative.includes('\\') ||
      relative.includes('\0') ||
      relative.split('/').some((part) => part === '' || part === '.' || part === '..') ||
      files.has(relative)
    )
      throw new Error('安装包路径无效或重复');
    files.set(relative, tar.subarray(offset + 512, end));
    if (type !== '0' && type !== '' && type !== '\0') throw new Error('安装包包含非普通文件');
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (offset + 512 > tar.length || tar.subarray(offset).some((byte) => byte !== 0)) throw new Error('安装包结束标记无效');
  return files;
}
