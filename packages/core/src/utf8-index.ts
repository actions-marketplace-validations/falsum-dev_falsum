/**
 * Maps native UTF-8 byte offsets to JS UTF-16 code-unit indices.
 * Pure runtime-agnostic implementation (zero Node I/O dependencies).
 *
 * Why this exists:
 * Native parsers may report byte offsets. web-tree-sitter already provides
 * UTF-16 indices compatible with String.slice. Never convert those again.
 * Any emoji (4 UTF-8 bytes, 2 UTF-16 units) or Cyrillic/em-dash character
 * shifts every subsequent byte offset and corrupts code slicing if unmapped.
 */
export class Utf8ToUtf16IndexTable {
  private readonly byteToUtf16: Int32Array;
  public readonly utf8ByteLength: number;
  public readonly utf16Length: number;

  constructor(source: string) {
    const encoded = new TextEncoder().encode(source);
    const table = new Int32Array(encoded.byteLength + 1);

    let byteOffset = 0;
    let utf16Offset = 0;

    while (utf16Offset < source.length) {
      const codePoint = source.codePointAt(utf16Offset)!;
      const utf16Len = codePoint > 0xffff ? 2 : 1;
      const utf8Len = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;

      for (let i = 0; i < utf8Len; i += 1) {
        table[byteOffset + i] = utf16Offset;
      }

      byteOffset += utf8Len;
      utf16Offset += utf16Len;
    }

    table[byteOffset] = utf16Offset;
    this.byteToUtf16 = table;
    this.utf8ByteLength = byteOffset;
    this.utf16Length = utf16Offset;
  }

  public toUtf16Offset(utf8ByteOffset: number): number {
    if (
      !Number.isInteger(utf8ByteOffset) ||
      utf8ByteOffset < 0 ||
      utf8ByteOffset > this.utf8ByteLength
    ) {
      throw new RangeError(
        `UTF-8 byte offset ${utf8ByteOffset} out of range [0, ${this.utf8ByteLength}]`,
      );
    }
    return this.byteToUtf16[utf8ByteOffset]!;
  }

  public slice(source: string, startByte: number, endByte: number): string {
    return source.slice(this.toUtf16Offset(startByte), this.toUtf16Offset(endByte));
  }
}
