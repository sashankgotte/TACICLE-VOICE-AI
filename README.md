# TACICLE VOICE AI

The existing React/Vite website is kept in place. The Live AI Demo sends uploaded
or browser-recorded audio to a FastAPI backend running the pretrained
DeepFilterNet3 speech enhancement model.

## Existing project layout

- `src/App.tsx`: page sections, navigation, Live AI Demo controls and audio
  playback.
- `src/App.css` and `src/index.css`: existing responsive design, themes,
  typography and layout.
- `src/services/audioApi.ts`: typed requests to the audio API and processing
  response metadata.
- `public/images`: local photographic website assets.
- `backend/app`: FastAPI endpoints, audio decoding/validation, DeepFilterNet
  model loading and reference-based metrics.

The site remains a single-page React application; no replacement page or second
demo was added. Existing CSS files are not changed by the audio integration.

## Windows setup

The backend uses Python 3.11 because the published Windows `deepfilterlib`
extension required by DeepFilterNet 0.5.6 does not publish a Python 3.14 wheel.
The backend has its own environment and does not use or replace the frontend's
Python environment.

Run once from the project directory:

```powershell
py install 3.11
py -3.11 -m venv backend\.venv
backend\.venv\Scripts\python.exe -m pip install --upgrade pip
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
npm install
```

### Start the backend

In PowerShell window 1:

```powershell
Set-Location "C:\Users\sasha\Desktop\TACICLE VOICE AI"
$env:PYTHONPATH = "backend"
backend\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000
```

### Start the frontend

In PowerShell window 2:

```powershell
Set-Location "C:\Users\sasha\Desktop\TACICLE VOICE AI"
npm run dev -- --host 127.0.0.1 --bypass-lock
```

Open http://127.0.0.1:5173. Vite proxies `/api` requests to the backend at
`http://127.0.0.1:8000`.

The first enhancement request downloads the official DeepFilterNet3 pretrained
weights into the model package's cache. It needs internet access for that first
download. If download or model initialization fails, the API reports the model
unavailable; it does not switch to a traditional filter or report false success.

## API

- `GET /api/health`: service health and model availability.
- `GET /api/audio/status`: backend/model state and upload limits.
- `POST /api/audio/upload`: validate an audio upload and return decoded audio
  metadata without storing it.
- `POST /api/audio/enhance`: process the `file` form field and return the actual
  enhanced WAV. An optional `clean_reference` form field enables reference-based
  SNR, STOI and PESQ measurements when their optional packages are installed.
- `POST /api/enhance`: compatibility alias for `/api/audio/enhance`.

Uploads are limited to 25 MB and 180 seconds, with a supported sample-rate range
of 8–192 kHz. API files use WAV/MP3 and soundfile-decodable formats. The browser
decodes supported local audio and microphone recordings to PCM WAV before
processing. Temporary data stays in memory; no client-supplied filename is used
as a filesystem path.

Processing time, model-load time, inference time, audio duration and real-time
factor come from the backend run. SNR, STOI and PESQ show `Not Available` unless
a clean reference is supplied and the relevant evaluation dependencies are
available. Targets in the website remain labeled as targets, not measurements.

## Tests and checks

Install backend test dependencies and run the API/metrics tests:

```powershell
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements-dev.txt
$env:PYTHONPATH = "backend"
backend\.venv\Scripts\python.exe -m pytest backend\tests -q
```

Run frontend checks:

```powershell
npm run build
npm run lint
```

The backend test suite covers health/status, valid and malformed uploads,
unsupported formats, measured response headers, model-unavailable handling and
reference-based SNR computation. The model itself is loaded lazily on the first
enhancement request.

## Limitations

- DeepFilterNet3 runs on CPU with the pinned Windows-compatible PyTorch runtime.
- Model output quality and real-time performance depend on the audio and CPU.
- Objective SNR/STOI/PESQ scores require a time-aligned clean reference. No score
  is fabricated when one is absent.
- Browser microphone capture requires permission and a secure context (HTTPS or
  localhost).
