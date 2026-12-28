import fs from 'node:fs/promises'

/**
 * A BMP's size and whether all of it is there, from its header. `sharp` cannot
 * read the format and Chromium can, so without this the health scan called
 * every BMP corrupt.
 *
 * Uncompressed, which nearly all are, the header says exactly how many bytes
 * of pixels follow; there is nothing a decode would find beyond that.
 */
export type BmpStructure =
    | { kind: 'intact'; width: number; height: number }
    | { kind: 'damaged'; detail: string };

/** BI_RGB, BI_BITFIELDS and BI_ALPHABITFIELDS: the pixels as they are. */
const UNCOMPRESSED = new Set([0, 3, 6]);

export function readBmpHeader(head: Buffer, fileSize: number): BmpStructure {
    const invalid: BmpStructure = { kind: 'damaged', detail: 'The image could not be decoded.' };
    if (head.length < 26 || head.toString('latin1', 0, 2) !== 'BM') return invalid;
    const pixelsAt = head.readUInt32LE(10);
    const headerSize = head.readUInt32LE(14);
    const old = headerSize === 12; // OS/2: 16-bit sizes, never compressed
    if (!old && head.length < 34) return invalid;
    const width = old ? head.readUInt16LE(18) : head.readInt32LE(18);
    const height = old ? head.readUInt16LE(20) : Math.abs(head.readInt32LE(22)); // negative is top row first
    const bits = head.readUInt16LE(old ? 24 : 28);
    if (width <= 0 || height <= 0 || ![1, 2, 4, 8, 16, 24, 32].includes(bits)) return invalid;
    const compression = old ? 0 : head.readUInt32LE(30);
    const rowBytes = Math.ceil((width * bits) / 32) * 4;
    const needed = UNCOMPRESSED.has(compression) ? pixelsAt + rowBytes * height : pixelsAt;
    if (fileSize < needed) return { kind: 'damaged', detail: 'The image ends before all of its pixels do.' };
    return { kind: 'intact', width, height };
}

export async function inspectBmp(filePath: string): Promise<BmpStructure> {
    const handle = await fs.open(filePath, 'r');
    try {
        const { size } = await handle.stat();
        const head = Buffer.alloc(64);
        const { bytesRead } = await handle.read(head, 0, head.length, 0);
        return readBmpHeader(head.subarray(0, bytesRead), size);
    } finally {
        await handle.close();
    }
}
