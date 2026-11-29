// @ts-check
// CRC32（PNG 分块校验用）——casefile 的两个测试文件原来各抄一份（逐字节相同）。

/** 惰性构建的 CRC 表（256 项）。 @type {Uint32Array | undefined} */
let crcTable;

/**
 * CRC32。
 * @param {Buffer} buf
 * @returns {number}
 */
export function crc32(buf) {
  let table = crcTable;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    crcTable = table;
  }
  let crc = 0xffffffff;
  for (const byte of buf) crc = (crc >>> 8) ^ table[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}
