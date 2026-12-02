/**
 * Standard RIFF/WAVE 16-bit signed PCM little-endian encoder & header parser.
 * Produces minimal 44-byte header + raw PCM payload with zero external deps.
 */

export interface WavHeaderInfo {
  readonly riffId: string;
  readonly fileSize: number;
  readonly waveId: string;
  readonly audioFormat: number;
  readonly channels: number;
  readonly sampleRate: number;
  readonly byteRate: number;
  readonly blockAlign: number;
  readonly bitsPerSample: number;
  readonly dataSize: number;
}

export function encodePcm16ToWav(
  pcmInterleaved: Int16Array,
  sampleRate: number,
  channels: number
): ArrayBuffer {
  const bytesPerSample = 2;
  const dataSize = pcmInterleaved.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");

  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true); // ByteRate
  view.setUint16(32, channels * bytesPerSample, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample

  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  // Copy little-endian Int16 samples directly (fast path on little-endian architectures)
  const dstBytes = new Uint8Array(buffer, 44);
  const srcBytes = new Uint8Array(
    pcmInterleaved.buffer,
    pcmInterleaved.byteOffset,
    pcmInterleaved.byteLength
  );
  dstBytes.set(srcBytes);

  return buffer;
}

export function parseWavHeader(buffer: ArrayBuffer): WavHeaderInfo {
  if (buffer.byteLength < 44) {
    throw new Error(`Invalid WAV buffer: expected >= 44 bytes, got ${buffer.byteLength}`);
  }
  const view = new DataView(buffer);
  return {
    riffId: readAscii(view, 0, 4),
    fileSize: view.getUint32(4, true),
    waveId: readAscii(view, 8, 4),
    audioFormat: view.getUint16(20, true),
    channels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bitsPerSample: view.getUint16(34, true),
    dataSize: view.getUint32(40, true),
  };
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}
