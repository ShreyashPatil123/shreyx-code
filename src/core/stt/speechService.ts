import fs from 'node:fs';
import path from 'node:path';

export const STT_MODEL_ID = 'Xenova/whisper-base.en';
export const STT_CACHE_DIR = path.join(process.cwd(), 'assets', 'stt-model');

type AsrCallable = (
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string }>;

let sharedTranscriberPromise: Promise<AsrCallable> | null = null;

function hasBundledModelFiles(): boolean {
  const modelDir = path.join(STT_CACHE_DIR, 'Xenova', 'whisper-base.en');
  return fs.existsSync(path.join(modelDir, 'config.json'));
}

async function createWhisperPipeline(): Promise<AsrCallable> {
  fs.mkdirSync(STT_CACHE_DIR, { recursive: true });
  const { env, pipeline } = await import('@huggingface/transformers');
  env.cacheDir = STT_CACHE_DIR;
  env.allowLocalModels = true;
  // Use bundled local model offline whenever present; allow initial fetch only if missing
  env.allowRemoteModels = !hasBundledModelFiles();

  const transcriber = await pipeline('automatic-speech-recognition', STT_MODEL_ID, {
    dtype: 'q8',
  });
  return transcriber as unknown as AsrCallable;
}

export async function getSttPipeline(): Promise<AsrCallable> {
  if (!sharedTranscriberPromise) {
    sharedTranscriberPromise = createWhisperPipeline().catch((err) => {
      sharedTranscriberPromise = null;
      throw err;
    });
  }
  return sharedTranscriberPromise;
}

/**
 * Decodes a 16-bit PCM WAV buffer into a normalized Float32Array (-1.0 .. 1.0) at 16 kHz.
 * Pure TypeScript — zero external ffmpeg or binary dependencies required.
 */
export function decodePcmWavToFloat32(wavBuffer: Buffer): { sampleRate: number; samples: Float32Array } {
  if (wavBuffer.length < 44 || wavBuffer.toString('ascii', 0, 4) !== 'RIFF' || wavBuffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Invalid WAV audio format.');
  }

  let offset = 12;
  let channels = 1;
  let sampleRate = 16000;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const bodyOffset = offset + 8;

    if (chunkId === 'fmt ' && bodyOffset + 16 <= wavBuffer.length) {
      channels = wavBuffer.readUInt16LE(bodyOffset + 2);
      sampleRate = wavBuffer.readUInt32LE(bodyOffset + 4);
      bitsPerSample = wavBuffer.readUInt16LE(bodyOffset + 14);
    } else if (chunkId === 'data') {
      dataStart = bodyOffset;
      dataSize = Math.min(chunkSize, wavBuffer.length - bodyOffset);
      break;
    }
    offset = bodyOffset + chunkSize + (chunkSize % 2);
  }

  if (dataStart < 0 || dataSize <= 0) {
    throw new Error('WAV audio contains no PCM data.');
  }
  if (bitsPerSample !== 16) {
    throw new Error(`Unsupported WAV bit depth (${bitsPerSample}); expected 16-bit PCM.`);
  }

  const bytesPerFrame = 2 * Math.max(1, channels);
  const frameCount = Math.floor(dataSize / bytesPerFrame);
  const mono = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i += 1) {
    let sum = 0;
    for (let ch = 0; ch < channels; ch += 1) {
      const sampleOffset = dataStart + i * bytesPerFrame + ch * 2;
      sum += wavBuffer.readInt16LE(sampleOffset) / 32768;
    }
    mono[i] = sum / channels;
  }

  if (sampleRate === 16000 || frameCount === 0) {
    return { sampleRate: 16000, samples: mono };
  }

  // Linearly resample to 16,000 Hz if browser recorded at hardware rate (e.g. 44.1/48 kHz)
  const targetLen = Math.max(1, Math.round((frameCount * 16000) / sampleRate));
  const resampled = new Float32Array(targetLen);
  const ratio = frameCount / targetLen;
  for (let i = 0; i < targetLen; i += 1) {
    const srcIdx = i * ratio;
    const lo = Math.floor(srcIdx);
    const hi = Math.min(frameCount - 1, lo + 1);
    const frac = srcIdx - lo;
    resampled[i] = mono[lo] * (1 - frac) + mono[hi] * frac;
  }
  return { sampleRate: 16000, samples: resampled };
}

export async function transcribeAudioBase64(audioBase64: string): Promise<{
  text: string;
  modelId: string;
  durationMs: number;
}> {
  const start = Date.now();
  const cleanB64 = audioBase64.replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, '').trim();
  if (!cleanB64) {
    throw new Error('Empty audio payload.');
  }
  const buf = Buffer.from(cleanB64, 'base64');
  const { samples } = decodePcmWavToFloat32(buf);

  if (samples.length < 1600) {
    return { text: '', modelId: STT_MODEL_ID, durationMs: Date.now() - start };
  }

  // Skip inference on near-silent mic clips so Whisper never hallucinates filler words
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    sumSq += samples[i] * samples[i];
  }
  const rms = Math.sqrt(sumSq / samples.length);
  if (rms < 0.002) {
    return { text: '', modelId: STT_MODEL_ID, durationMs: Date.now() - start };
  }

  const transcriber = await getSttPipeline();
  const result = await transcriber(samples, {
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: false,
  });

  const rawText = String(result?.text ?? '').trim();
  const text = /^\[?(blank_audio|silence|music|noise)\]?$/i.test(rawText) ? '' : rawText;
  return {
    text,
    modelId: STT_MODEL_ID,
    durationMs: Date.now() - start,
  };
}
