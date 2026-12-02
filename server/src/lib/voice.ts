
import type { FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { badRequest, HttpError } from './errors.js';
import { privateMediaDir } from './private-media.js';

const maxAudioSize = 5 * 1024 * 1024;
const audioTypes = new Map([
  ['.m4a', 'audio/mp4'], ['.mp3', 'audio/mpeg'], ['.wav', 'audio/wav'], ['.webm', 'audio/webm'], ['.ogg', 'audio/ogg'],
]);

export async function readVoice(req: FastifyRequest) {
  if (!req.isMultipart()) throw badRequest('Нужен аудиофайл');
  const fields: Record<string, string> = {};
  let audio: Buffer | null = null;
  let ext = '';
  for await (const part of req.parts({ limits: { files: 1, fields: 3, fileSize: maxAudioSize } })) {
    if (part.type === 'field') {
      fields[part.fieldname] = String(part.value ?? '');
      continue;
    }
    ext = path.extname(part.filename).toLowerCase();
    if (part.fieldname !== 'audio' || !audioTypes.has(ext)) {
      part.file.resume();
      throw badRequest('Выберите аудиофайл M4A, MP3, WAV, WEBM или OGG');
    }
    audio = await part.toBuffer();
    if (part.file.truncated) throw new HttpError(413, 'Аудиофайл больше 5 МБ');
  }
  if (!audio?.length) throw badRequest('Аудиофайл пуст');
  const name = randomUUID() + ext;
  await fs.writeFile(path.join(privateMediaDir, name), audio, { flag: 'wx' });
  return { rel: 'private/' + name, fields, remove: () => fs.rm(path.join(privateMediaDir, name), { force: true }) };
}

export function validVoiceName(name: string): boolean {
  return /^[0-9a-f-]{36}\.(m4a|mp3|wav|webm|ogg)$/.test(name);
}

export async function transcribe(rel: string): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new HttpError(503, 'На сервере не настроено распознавание речи');
  const name = path.basename(rel);
  if (!validVoiceName(name)) throw badRequest('Аудиофайл недоступен');

  const audio = await fs.readFile(path.join(privateMediaDir, name));
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type: audioTypes.get(path.extname(name)) }), name);
  form.append('model', 'whisper-1');

  try {
    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey },
      body: form,
      signal: AbortSignal.timeout(35_000),
    });
    if (!response.ok) throw new Error('Transcription request failed');
    const result = await response.json() as { text?: unknown };
    if (typeof result.text !== 'string') throw new Error('Invalid transcription response');
    return result.text.trim().slice(0, 8000);
  } catch {
    throw new HttpError(502, 'Не удалось распознать сообщение. Попробуйте ещё раз');
  }
}
