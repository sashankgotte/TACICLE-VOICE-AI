export interface AudioModelStatus {
  name: string
  available: boolean
  loaded: boolean
  status: string
}

export interface AudioStatus {
  backend: 'online'
  model: AudioModelStatus
  limits: {
    max_upload_bytes: number
    max_audio_seconds: number
    formats: string[]
  }
}

export interface EnhancementResponse {
  audio: Blob
  processingMs: number
  modelLoadMs: number
  inferenceMs: number
  durationSeconds: number
  realTimeFactor: number
  modelName: string
  metrics: {
    inputSnrDb: number | null
    outputSnrDb: number | null
    snrImprovementDb: number | null
    stoi: number | null
    pesq: number | null
  }
}

export class AudioApiError extends Error {
  readonly statusCode: number | null

  constructor(message: string, statusCode: number | null = null) {
    super(message)
    this.name = 'AudioApiError'
    this.statusCode = statusCode
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, init)
  } catch {
    throw new AudioApiError('Backend Offline — start the FastAPI audio service.')
  }
  if (!response.ok) {
    let message = `Audio service returned HTTP ${response.status}.`
    try {
      const body = await response.json() as { detail?: string }
      if (body.detail) message = body.detail
    } catch {
      // Use the HTTP status when the server does not return a JSON error.
    }
    throw new AudioApiError(message, response.status)
  }
  return response.json() as Promise<T>
}

export function getAudioStatus(): Promise<AudioStatus> {
  return requestJson<AudioStatus>('/api/audio/status')
}

export function uploadAudio(file: File): Promise<{
  status: string
  duration_seconds: number
  sample_rate: number
  channels: number
  format: string
}> {
  const form = new FormData()
  form.append('file', file)
  return requestJson('/api/audio/upload', { method: 'POST', body: form })
}

function headerNumber(headers: Headers, name: string): number | null {
  const value = headers.get(name)
  if (value === null || value === 'not-available') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

export async function enhanceAudio(
  file: File,
  cleanReference?: File,
): Promise<EnhancementResponse> {
  const form = new FormData()
  form.append('file', file)
  if (cleanReference) form.append('clean_reference', cleanReference)

  let response: Response
  try {
    response = await fetch('/api/audio/enhance', { method: 'POST', body: form })
  } catch {
    throw new AudioApiError('Backend Offline — start the FastAPI audio service.')
  }
  if (!response.ok) {
    let message = `Audio service returned HTTP ${response.status}.`
    try {
      const body = await response.json() as { detail?: string }
      if (body.detail) message = body.detail
    } catch {
      // Use the HTTP status when the server does not return a JSON error.
    }
    throw new AudioApiError(message, response.status)
  }
  if (!response.headers.get('content-type')?.includes('audio/wav')) {
    throw new AudioApiError('The audio service returned an unexpected response.')
  }

  return {
    audio: await response.blob(),
    processingMs: headerNumber(response.headers, 'X-Processing-Ms') ?? 0,
    modelLoadMs: headerNumber(response.headers, 'X-Model-Load-Ms') ?? 0,
    inferenceMs: headerNumber(response.headers, 'X-Inference-Ms') ?? 0,
    durationSeconds: headerNumber(response.headers, 'X-Audio-Duration-S') ?? 0,
    realTimeFactor: headerNumber(response.headers, 'X-Real-Time-Factor') ?? 0,
    modelName: response.headers.get('X-Model-Name') || 'Speech enhancement model',
    metrics: {
      inputSnrDb: headerNumber(response.headers, 'X-Input-SNR-dB'),
      outputSnrDb: headerNumber(response.headers, 'X-Output-SNR-dB'),
      snrImprovementDb: headerNumber(response.headers, 'X-SNR-Improvement-dB'),
      stoi: headerNumber(response.headers, 'X-STOI'),
      pesq: headerNumber(response.headers, 'X-PESQ'),
    },
  }
}
