const width = 512, height = 768, strip = height / 3;
const margin = 8;

function chunk(type: string, data: Uint8Array) {
  const bytes = new Uint8Array(12 + data.length), view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(new TextEncoder().encode(type), 4);
  bytes.set(data, 8);
  let crc = -1;
  for (const byte of bytes.subarray(4, 8 + data.length)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  view.setUint32(8 + data.length, ~crc);
  return bytes;
}

/** An oval marks each head low enough to leave the top of the strip to the balloons. */
const head = { y: 0.58, rx: 30, ry: 38 };

/**
 * A guide image for one comic page, as a PNG data URI: three equal grey boxes on white with a dark oval for every head.
 * In words alone the strips come out uneven and the heads too high, which puts balloons on the wrong strip or over faces.
 * `heads` holds, for each strip, the horizontal position of every character's head as a fraction of the width.
 */
export function comicLayout(heads: number[][]) {
  const row = 1 + width / 4; // one filter byte, then two bits per pixel: 0 grey, 1 white, 2 dark
  const pixels = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    const at = y % strip, inside = at >= margin && at < strip - margin;
    for (let x = 0; x < width; x++) {
      const oval = heads[Math.floor(y / strip)]?.some(center => ((x - center * width) / head.rx) ** 2 + ((at - head.y * strip) / head.ry) ** 2 <= 1);
      const color = !inside || x < margin || x >= width - margin ? 1 : oval ? 2 : 0;
      pixels[y * row + 1 + (x >> 2)] |= color << (6 - 2 * (x & 3));
    }
  }
  // zlib with stored blocks of at most 65,535 bytes: the image is small, and compression would be asynchronous here.
  const blockSize = 65_535, blocks = Math.ceil(pixels.length / blockSize);
  const data = new Uint8Array(2 + blocks * 5 + pixels.length + 4), view = new DataView(data.buffer);
  data.set([0x78, 0x01]);
  for (let index = 0, offset = 2; index < blocks; index++) {
    const block = pixels.subarray(index * blockSize, (index + 1) * blockSize);
    data[offset] = Number(index === blocks - 1);
    view.setUint16(offset + 1, block.length, true);
    view.setUint16(offset + 3, ~block.length, true);
    data.set(block, offset + 5);
    offset += 5 + block.length;
  }
  let a = 1, b = 0;
  for (const byte of pixels) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  view.setUint32(data.length - 4, b * 65536 + a);
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, height);
  header.set([2, 3], 8);
  const png = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header),
    chunk("PLTE", new Uint8Array([200, 200, 200, 255, 255, 255, 90, 90, 90])), chunk("IDAT", data), chunk("IEND", new Uint8Array())];
  const bytes = new Uint8Array(png.reduce((sum, part) => sum + part.length, 0));
  png.reduce((offset, part) => { bytes.set(part, offset); return offset + part.length; }, 0);
  return `data:image/png;base64,${bytes.toBase64()}`;
}
