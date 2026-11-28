import { useEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import {
  Activity, ArrowRight, AudioLines, Download, Menu, Mic, Moon,
  ShieldCheck, Sun, Upload, X, Zap, Cpu, Radio,
} from 'lucide-react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  AudioApiError,
  enhanceAudio,
  getAudioStatus,
  type AudioModelStatus,
  type EnhancementResponse,
} from './services/audioApi'
import './App.css'

const sections = ['Home', 'Technology', 'Product', 'Applications', 'Live Demo', 'Performance', 'About']
const image = (name: string) => `${import.meta.env.BASE_URL}images/${name}`
const MAX_AUDIO_DURATION_SECONDS = 180
const MAX_AUDIO_BYTES = 25 * 1024 * 1024

function Waveform({ active = false, compact = false, levels }: { active?: boolean; compact?: boolean; levels?: number[] }) {
  const decorativeBars = useMemo(() => Array.from({ length: compact ? 28 : 64 }, (_, i) =>
    18 + Math.abs(Math.sin(i * 0.73)) * (compact ? 50 : 68) + Math.abs(Math.cos(i * 0.21)) * 18
  ), [compact])
  const bars = levels?.length ? levels : decorativeBars
  return <div className={`waveform ${active ? 'active' : ''}`} aria-hidden="true">
    {bars.map((h, i) => <span key={i} style={{ height: `${h}%`, animationDelay: `${i * 18}ms` }} />)}
  </div>
}

function App() {
  const [dark, setDark] = useState(() => localStorage.getItem('auravox-theme') === 'dark')
  const [menu, setMenu] = useState(false)
  const [active, setActive] = useState('home')
  const [file, setFile] = useState<File | null>(null)
  const [recording, setRecording] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [backendStatus, setBackendStatus] = useState<'checking' | 'online' | 'offline'>('checking')
  const [modelStatus, setModelStatus] = useState<AudioModelStatus | null>(null)
  const [analysis, setAnalysis] = useState<EnhancementResponse | null>(null)
  const [originalWaveform, setOriginalWaveform] = useState<number[]>([])
  const [enhancedWaveform, setEnhancedWaveform] = useState<number[]>([])
  const [comparing, setComparing] = useState(false)
  const [status, setStatus] = useState('')
  const [duration, setDuration] = useState<number | null>(null)
  const [originalUrl, setOriginalUrl] = useState('')
  const [enhancedUrl, setEnhancedUrl] = useState('')
  const [error, setError] = useState('')
  const [formStatus, setFormStatus] = useState('')
  const mediaRecorder = useRef<MediaRecorder | null>(null)
  const mediaStream = useRef<MediaStream | null>(null)
  const chunks = useRef<Blob[]>([])
  const originalPlayer = useRef<HTMLAudioElement>(null)
  const enhancedPlayer = useRef<HTMLAudioElement>(null)
  const compareRef = useRef(false)
  const waveformRequest = useRef(0)
  const objectUrls = useRef(new Set<string>())

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('auravox-theme', dark ? 'dark' : 'light')
  }, [dark])

  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => entry.isIntersecting && setActive(entry.target.id))
    }, { rootMargin: '-35% 0px -55%', threshold: 0 })
    sections.forEach(s => {
      const el = document.getElementById(s.toLowerCase() === 'live-demo' ? 'live-demo' : s.toLowerCase())
      if (el) observer.observe(el)
    })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    getAudioStatus()
      .then(result => {
        setBackendStatus('online')
        setModelStatus(result.model)
      })
      .catch(() => setBackendStatus('offline'))
  }, [])

  useEffect(() => () => {
    if (mediaRecorder.current?.state === 'recording') mediaRecorder.current.stop()
    mediaStream.current?.getTracks().forEach(track => track.stop())
    objectUrls.current.forEach(url => URL.revokeObjectURL(url))
    objectUrls.current.clear()
  }, [])

  const revokeObjectUrl = (url: string) => {
    URL.revokeObjectURL(url)
    objectUrls.current.delete(url)
  }

  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' })
    setMenu(false)
  }

  const getWaveform = async (audioFile: Blob) => {
    const context = new AudioContext()
    try {
      const buffer = await context.decodeAudioData(await audioFile.arrayBuffer())
      const channelData = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
      const bars = 64
      const blockSize = Math.max(1, Math.floor(buffer.length / bars))
      const peaks = Array.from({ length: bars }, (_, bar) => {
        let peak = 0
        const start = bar * blockSize
        const end = Math.min(buffer.length, start + blockSize)
        for (const channel of channelData) {
          for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(channel[i]))
        }
        return peak
      })
      const maximum = Math.max(...peaks, 0)
      return maximum ? peaks.map(peak => Math.max(4, peak / maximum * 100)) : peaks
    } finally {
      await context.close()
    }
  }

  const chooseFile = (chosen: File) => {
    compareRef.current = false
    setComparing(false)
    originalPlayer.current?.pause()
    enhancedPlayer.current?.pause()
    setFile(chosen)
    setEnhancedUrl('')
    setEnhancedWaveform([])
    setDuration(null)
    setAnalysis(null)
    setError('')
    setStatus('Audio selected â€” ready to process')
    if (originalUrl) revokeObjectUrl(originalUrl)
    if (enhancedUrl) revokeObjectUrl(enhancedUrl)
    const url = URL.createObjectURL(chosen)
    objectUrls.current.add(url)
    setOriginalUrl(url)
    const requestId = ++waveformRequest.current
    void getWaveform(chosen).then(levels => {
      if (waveformRequest.current === requestId) setOriginalWaveform(levels)
    }).catch(() => {
      if (waveformRequest.current === requestId) setOriginalWaveform([])
    })
  }

  const startRecording = async () => {
    setError('')
    if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
      setError('Microphone recording requires browser microphone support on HTTPS or localhost.')
      return
    }
    let stream: MediaStream | null = null
    try {
      const recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream = recordingStream
      mediaStream.current = recordingStream
      chunks.current = []
      const recorder = new MediaRecorder(recordingStream)
      mediaRecorder.current = recorder
      recorder.ondataavailable = e => e.data.size && chunks.current.push(e.data)
      recorder.onerror = () => setError('The browser could not record microphone audio. Check microphone permissions and try again.')
      recorder.onstop = () => {
        const blob = new Blob(chunks.current, { type: recorder.mimeType || 'audio/webm' })
        const recorded = new File([blob], 'auravox-recording.webm', { type: blob.type })
        chooseFile(recorded)
        recordingStream.getTracks().forEach(track => track.stop())
        if (mediaStream.current === recordingStream) mediaStream.current = null
      }
      recorder.start()
      setRecording(true)
    } catch (cause) {
      stream?.getTracks().forEach(track => track.stop())
      mediaStream.current = null
      const name = cause instanceof DOMException ? cause.name : ''
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setError('Microphone permission was denied. Allow microphone access in browser site settings, then try again.')
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setError('No microphone was found. Connect a microphone and try again.')
      } else {
        setError('Microphone access failed. Check that the microphone is connected and not in use by another app.')
      }
    }
  }

  const stopRecording = () => {
    if (mediaRecorder.current?.state === 'recording') mediaRecorder.current.stop()
    setRecording(false)
  }

  const convertToWav = async (audioFile: File) => {
    const context = new AudioContext()
    try {
      const buffer = await context.decodeAudioData(await audioFile.arrayBuffer())
      if (buffer.duration > MAX_AUDIO_DURATION_SECONDS) {
        throw new AudioApiError(`Audio duration exceeds the ${MAX_AUDIO_DURATION_SECONDS}-second limit.`)
      }
      if (buffer.sampleRate < 8000 || buffer.sampleRate > 192000) {
        throw new AudioApiError('Audio sample rate must be between 8 kHz and 192 kHz.')
      }
      const length = buffer.length
      const channelCount = buffer.numberOfChannels
      const output = new ArrayBuffer(44 + length * 2)
      const view = new DataView(output)
      const writeText = (offset: number, text: string) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
      }
      writeText(0, 'RIFF'); view.setUint32(4, 36 + length * 2, true); writeText(8, 'WAVE')
      writeText(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true)
      view.setUint16(22, 1, true); view.setUint32(24, buffer.sampleRate, true)
      view.setUint32(28, buffer.sampleRate * 2, true); view.setUint16(32, 2, true)
      view.setUint16(34, 16, true); writeText(36, 'data'); view.setUint32(40, length * 2, true)
      const channels = Array.from({ length: channelCount }, (_, channel) => buffer.getChannelData(channel))
      let offset = 44
      for (let i = 0; i < length; i++, offset += 2) {
        let sample = 0
        for (const channel of channels) sample += channel[i] / channelCount
        sample = Math.max(-1, Math.min(1, sample))
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
      }
      if (output.byteLength > MAX_AUDIO_BYTES) {
        throw new AudioApiError('Converted WAV exceeds the 25 MB upload limit.')
      }
      return new File([output], 'tacicle-input.wav', { type: 'audio/wav' })
    } finally {
      await context.close()
    }
  }

  const processAudio = async () => {
    if (!file) { setError('Choose or record an audio file first.'); return }
    setProcessing(true); setError(''); setStatus('Checking audio service...')
    if (enhancedUrl) revokeObjectUrl(enhancedUrl)
    setEnhancedUrl('')
    setAnalysis(null)
    try {
      const service = await getAudioStatus()
      setBackendStatus('online')
      setModelStatus(service.model)
      if (!service.model.available) {
        throw new AudioApiError('AI Model Unavailable â€” install the backend model dependencies and check the backend logs.', 503)
      }
      setStatus(service.model.loaded ? 'Preparing audio for DeepFilterNet3...' : 'Loading pretrained model and preparing audio...')
      const wavFile = await convertToWav(file)
      setStatus('Running pretrained DeepFilterNet3 speech enhancement...')
      const result = await enhanceAudio(wavFile)
      if (!result.audio.size) throw new AudioApiError('The enhancement service returned an empty audio file.')
      const outputUrl = URL.createObjectURL(result.audio)
      objectUrls.current.add(outputUrl)
      setEnhancedUrl(outputUrl)
      setEnhancedWaveform(await getWaveform(result.audio))
      setDuration(result.processingMs)
      setAnalysis(result)
      setModelStatus({ name: result.modelName, available: true, loaded: true, status: 'ready' })
      setBackendStatus('online')
      setStatus(`${result.modelName} complete Â· ${result.durationSeconds.toFixed(1)} s audio Â· ${result.processingMs.toFixed(0)} ms total Â· ${result.inferenceMs.toFixed(0)} ms inference Â· RTF ${result.realTimeFactor.toFixed(3)}`)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Audio processing failed.'
      if (message.startsWith('Backend Offline')) setBackendStatus('offline')
      if (cause instanceof AudioApiError && cause.statusCode === 503) {
        setModelStatus({ name: 'DeepFilterNet3', available: false, loaded: false, status: 'unavailable' })
      }
      setError(message)
      setStatus('')
    } finally { setProcessing(false) }
  }

  const compareAudio = async () => {
    const original = originalPlayer.current
    const enhanced = enhancedPlayer.current
    if (!original || !enhanced) return
    if (compareRef.current) {
      compareRef.current = false
      original.pause()
      enhanced.pause()
      setComparing(false)
      return
    }
    setError('')
    original.currentTime = 0
    enhanced.currentTime = 0
    compareRef.current = true
    setComparing(true)
    original.onended = () => {
      if (!compareRef.current || !enhancedPlayer.current) return
      enhancedPlayer.current.currentTime = 0
      void enhancedPlayer.current.play().catch(() => {
        compareRef.current = false
        setComparing(false)
        setError('Could not play the enhanced audio. Use the player controls to try again.')
      })
    }
    enhanced.onended = () => {
      compareRef.current = false
      setComparing(false)
    }
    try {
      await original.play()
    } catch {
      compareRef.current = false
      setComparing(false)
      setError('Could not play the original audio. Use the player controls to try again.')
    }
  }

  const submitForm = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (!data.get('name') || !data.get('email') || !data.get('message')) {
      setFormStatus('Please complete all required fields.')
      return
    }
    setFormStatus('Demo submission recorded. Email delivery is not configured.')
    event.currentTarget.reset()
  }

  const navId = (name: string) => name === 'Live Demo' ? 'live-demo' : name.toLowerCase()

  return (
    <div className="site">
      <header className="navbar">
        <button className="brand" onClick={() => scrollTo('home')} aria-label="AURAVOX home">
          <span className="brand-mark"><i /><i /><i /><i /></span>
          <span>AURAVOX</span>
        </button>
        <nav className={menu ? 'nav-links open' : 'nav-links'} aria-label="Main navigation">
          {sections.map(name => <button key={name} className={active === navId(name) ? 'active' : ''}
            onClick={() => scrollTo(navId(name))}>{name}</button>)}
        </nav>
        <div className="nav-actions">
          <button className="theme-toggle" onClick={() => setDark(v => !v)} aria-label="Toggle color theme">
            {dark ? <Sun size={17} /> : <Moon size={17} />}
          </button>
          <button className="contact-button" onClick={() => scrollTo('contact')}>CONTACT <ArrowRight size={15} /></button>
          <button className="menu-button" onClick={() => setMenu(v => !v)} aria-label="Toggle navigation">
            {menu ? <X /> : <Menu />}
          </button>
        </div>
      </header>

      <main>
        <section className="hero" id="home">
          <div className="hero-media"><img src={image('hero-headset.jpg')} alt="Professional tactical communications headset" /></div>
          <div className="hero-shade" />
          <motion.div className="hero-content" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .8 }}>
            <div className="eyebrow"><span /> ADAPTIVE VOICE COMMUNICATION</div>
            <h1>Communication<br />Without <em>Compromise.</em></h1>
            <p className="hero-lead">Intelligent Voice. Extreme Environments.</p>
            <p className="hero-description">Advanced adaptive AI speech enhancement designed to preserve critical human communication where conventional noise cancellation struggles.</p>
            <div className="hero-actions">
              <button className="primary" onClick={() => scrollTo('technology')}>EXPLORE OUR TECHNOLOGY <ArrowRight size={17} /></button>
              <button className="text-button" onClick={() => scrollTo('live-demo')}>EXPERIENCE LIVE DEMO <span>â†—</span></button>
            </div>
          </motion.div>
          <div className="hero-wave"><Waveform active compact /></div>
        </section>

        <section className="problem section" id="problem">
          <div className="split-media">
            <img src={image('helicopter.jpg')} alt="Aircraft in demanding flight conditions" />
            <div className="image-caption"><span>01</span> ACOUSTIC EXTREMES</div>
          </div>
          <motion.div className="copy-panel" initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }}>
            <div className="eyebrow navy">THE CHALLENGE</div>
            <h2>When Every Second Matters, Every Word Counts.</h2>
            <p>Critical communication must remain intelligible through explosive impulses, helicopter rotor noise, armored vehicle engines, artillery disturbances, emergency sirens and industrial machinery.</p>
            <p>Traditional systems often rely on stationary noise assumptions. But real acoustic environments change rapidly, and impulsive interference can overwhelm conventional filtering.</p>
            <div className="noise-tags"><span>IMPULSE NOISE</span><span>ROTOR NOISE</span><span>ENGINE HARMONICS</span><span>SIRENS</span></div>
          </motion.div>
        </section>

        <section className="ecosystem section" id="product">
          <div className="section-heading">
            <div><div className="eyebrow navy">THE AURAVOX ECOSYSTEM</div><h2>Meet AURAVOX.</h2></div>
            <p>One adaptive communication platform designed to connect intelligent software with future professional hardware.</p>
          </div>
          <div className="product-grid">
            <article className="product-card featured">
              <div className="card-image"><img src={image('studio.jpg')} alt="Professional audio engineering studio" /><span className="status"><i /> IMPLEMENTED</span></div>
              <div className="card-body"><span className="card-number">A</span><h3>Website Experience</h3><p>Product information, interactive audio demonstration and technical performance visualization in one unified interface.</p><button onClick={() => scrollTo('live-demo')}>OPEN LIVE DEMO <ArrowRight size={16} /></button></div>
            </article>
            <article className="product-card">
              <div className="card-image"><img src={image('hardware.jpg')} alt="Embedded computing hardware" /><span className="status"><i /> IN DEVELOPMENT</span></div>
              <div className="card-body"><span className="card-number">B</span><h3>AI Software Engine</h3><p>Speech enhancement, non-stationary noise handling, adaptive residual filtering and low-latency edge processing.</p><button onClick={() => scrollTo('technology')}>VIEW TECHNOLOGY <ArrowRight size={16} /></button></div>
            </article>
            <article className="product-card">
              <div className="card-image"><img src={image('microphone.jpg')} alt="Professional audio microphone" /><span className="status future">FUTURE DEVELOPMENT</span></div>
              <div className="card-body"><span className="card-number">C</span><h3>Future Hardware</h3><p>Tactical headsets, dual-microphone arrays, embedded AI processors and integrated field communication radios.</p><button onClick={() => scrollTo('hardware')}>EXPLORE ROADMAP <ArrowRight size={16} /></button></div>
            </article>
          </div>
        </section>

        <section className="technology section" id="technology">
          <div className="section-heading light">
            <div><div className="eyebrow">PROCESSING ARCHITECTURE</div><h2>Engineered for Complex<br />Acoustic Environments.</h2></div>
            <p>A multi-stage signal chain separates human speech from interference while preserving natural communication.</p>
          </div>
          <div className="architecture">
            {([
              ['01', 'AUDIO CAPTURE', 'Primary and reference microphones capture speech and environmental noise.', Mic],
              ['02', 'AI SPEECH ENHANCEMENT', 'A deep learning model separates human speech from complex background noise.', AudioLines],
              ['03', 'ADAPTIVE FILTERING', 'An LMS filtering stage reduces residual background interference where appropriate.', Activity],
              ['04', 'ENHANCED COMMUNICATION', 'Enhanced speech is delivered to the communication output.', Radio],
            ] as Array<[string, string, string, typeof Mic]>).map(([num, title, text, Icon]) =>
              <motion.article key={num} initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}>
                <div className="stage-top"><span>{num}</span><Icon size={24} /></div>
                <h3>{title}</h3><p>{text}</p>
              </motion.article>)}
          </div>
          <div className="signal-line"><span /><span /><span /><span /></div>
        </section>

        <section className="demo section" id="live-demo">
          <div className="section-heading">
            <div><div className="eyebrow navy">AURAVOX AUDIO LAB</div><h2>Live Demonstration.</h2></div>
            <div>
              <p>Upload or record a file to send it to the connected enhancement service.</p>
              <div className={backendStatus === 'offline' ? 'error-status' : 'processing-status'} role="status">
                {backendStatus === 'checking' ? 'Checking backend...' : backendStatus === 'offline' ? 'Backend Offline' :
                  modelStatus?.available ? `Backend Online Â· ${modelStatus.loaded ? 'AI model ready' : 'AI model loads on first request'}` : 'Backend Online Â· AI Model Unavailable'}
              </div>
            </div>
          </div>
          <div className="studio">
            <div className="studio-controls">
              <label className="dropzone">
                <input type="file" disabled={processing || recording} accept="audio/wav,audio/mpeg,audio/webm,audio/mp4,audio/flac,audio/x-m4a"
                  onChange={e => e.target.files?.[0] && chooseFile(e.target.files[0])} />
                <Upload size={28} />
                <b>Upload an audio file</b><span>WAV, MP3, FLAC or supported audio</span>
              </label>
              <button className={recording ? 'recording' : 'record'} disabled={processing} onClick={recording ? stopRecording : startRecording}>
                <Mic size={18} /> {recording ? 'STOP RECORDING' : 'RECORD FROM MICROPHONE'}
              </button>
              <div className="environment">
                <span>SAMPLE ENVIRONMENT</span>
                {['Helicopter', 'Engine', 'Industrial', 'Siren'].map(name => <button key={name}>{name}</button>)}
              </div>
            </div>
            <div className="studio-player">
              <div className="player-head"><span>ORIGINAL SIGNAL</span><b>{file?.name || 'No file selected'}</b></div>
              <Waveform active={Boolean(originalUrl)} levels={originalWaveform} />
              <audio ref={originalPlayer} controls src={originalUrl || undefined} aria-label="Original audio player" />
              <div className="player-actions">
                <button onClick={() => processing ? null : processAudio()} disabled={processing || !file}>
                  <Zap size={17} /> {processing ? 'PROCESSING...' : 'PROCESS AUDIO'}
                </button>
                {enhancedUrl && <button onClick={() => void compareAudio()}>{comparing ? 'STOP COMPARISON' : 'COMPARE A/B'}</button>}
                {enhancedUrl && <a href={enhancedUrl} download="auravox-enhanced.wav"><Download size={16} /> DOWNLOAD</a>}
              </div>
              {status && <div className="processing-status"><Activity size={15} /> {status}</div>}
              {error && <div className="error-status">{error}</div>}
              {analysis && <div className="processing-status">
                Input SNR: {analysis.metrics.inputSnrDb === null ? 'Not Available' : `${analysis.metrics.inputSnrDb.toFixed(2)} dB`}
                {' Â· '}Output SNR: {analysis.metrics.outputSnrDb === null ? 'Not Available' : `${analysis.metrics.outputSnrDb.toFixed(2)} dB`}
                {' Â· '}Improvement: {analysis.metrics.snrImprovementDb === null ? 'Not Available' : `${analysis.metrics.snrImprovementDb.toFixed(2)} dB`}
                {' Â· '}STOI: {analysis.metrics.stoi === null ? 'Not Available' : analysis.metrics.stoi.toFixed(3)}
                {' Â· '}PESQ: {analysis.metrics.pesq === null ? 'Not Available' : analysis.metrics.pesq.toFixed(2)}
              </div>}
              {enhancedUrl && <div className="enhanced-player">
                <span>ENHANCED SIGNAL Â· {duration === null ? 'duration unavailable' : `processed in ${duration.toFixed(0)} ms`}</span>
                <Waveform active levels={enhancedWaveform} /><audio ref={enhancedPlayer} controls src={enhancedUrl} aria-label="Enhanced audio player" />
              </div>}
            </div>
          </div>
        </section>

        <section className="performance section" id="performance">
          <div className="section-heading light">
            <div><div className="eyebrow">TECHNICAL PERFORMANCE</div><h2>Evidence Before Claims.</h2></div>
            <p>No measured results are shown until formal testing validates them. The values below are explicit research targets.</p>
          </div>
          <div className="metrics">
            {[['SNR', '15 dB', 'TARGET'], ['STOI', '> 0.85', 'TARGET'], ['PESQ', '> 2.5', 'TARGET'], ['LATENCY', 'TBD', 'NOT MEASURED']].map(([v, n, t]) =>
              <article key={v}><span>{v}</span><strong>{n}</strong><small>{t}</small></article>)}
          </div>
          <div className="charts">
            <div className="chart-panel"><div className="chart-title"><span>METRIC TARGETS</span><small>Target values only</small></div>
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={[{ name: 'SNR', target: 15 }, { name: 'STOI', target: 0.85 }, { name: 'PESQ', target: 2.5 }]}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(128,128,128,.2)" /><XAxis dataKey="name" stroke="#888" /><YAxis stroke="#888" /><Tooltip />
                  <Bar dataKey="target" fill="#1d73d8" radius={[3,3,0,0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="evaluation-panel"><ShieldCheck size={30} /><h3>Evaluation Protocol</h3><p>Formal evaluation will use controlled speech, environmental noise and standardized objective metrics.</p><div><span>Input SNR</span><b>TO BE TESTED</b></div><div><span>Output SNR</span><b>TO BE TESTED</b></div><div><span>Processing latency</span><b>TO BE MEASURED</b></div></div>
          </div>
        </section>

        <section className="applications" id="applications">
          {[
            ['Defence Communication', 'Mission-critical communication for tactical teams and field operations.', 'defence.jpg'],
            ['Aerospace', 'Clearer voice communication in demanding aircraft and cockpit environments.', 'cockpit.jpg'],
            ['Emergency Response', 'Communication support for emergency and rescue teams.', 'aerospace.jpg'],
            ['Heavy Industry', 'Speech enhancement in high-noise industrial working environments.', 'industrial.jpg'],
          ].map(([title, text, img], i) =>
            <article key={title} onClick={() => scrollTo('live-demo')} style={{ backgroundImage: `linear-gradient(180deg, rgba(5,12,22,.05), rgba(5,12,22,.82)), url(${image(img)})` }}>
              <span>0{i + 1}</span><div><h3>{title}</h3><p>{text}</p><button>EXPLORE MORE <ArrowRight size={15} /></button></div>
            </article>)}
        </section>

        <section className="hardware section" id="hardware">
          <div className="hardware-image"><img src={image('radio.jpg')} alt="Advanced communication equipment" /><span>FUTURE HARDWARE ECOSYSTEM</span></div>
          <div className="hardware-copy">
            <div className="eyebrow navy">CONNECTING INTELLIGENCE</div>
            <h2>From Intelligent Software to Connected Hardware.</h2>
            <p>AURAVOX is designed for future integration across tactical headsets, dual-microphone systems, embedded processors and field radios.</p>
            <div className="hardware-list">
              {[['Tactical Headset', 'FUTURE'], ['Dual-Microphone Array', 'FUTURE'], ['Embedded AI Module', 'FUTURE'], ['Field Radio', 'FUTURE']].map(([name, status]) =>
                <div key={name}><Cpu size={18} /><span>{name}</span><b>{status}</b></div>)}
            </div>
            <p className="future-note">Possible integration targets include embedded DSPs and AI SoCs such as NVIDIA Jetson. No hardware is currently claimed to exist or have been tested.</p>
          </div>
        </section>

        <section className="about section" id="about">
          <div className="about-image"><img src={image('engineers.jpg')} alt="Engineering team working on advanced technology" /></div>
          <div className="about-copy">
            <div className="eyebrow navy">ABOUT AURAVOX</div>
            <h2>Built for the moments<br />when clarity matters.</h2>
            <div className="mission"><span>MISSION</span><p>To improve the clarity and reliability of voice communication in the world's most demanding acoustic environments.</p></div>
            <div className="mission"><span>VISION</span><p>To advance intelligent communication technology that helps people communicate when clarity matters most.</p></div>
          </div>
        </section>

        <section className="contact" id="contact">
          <div><div className="eyebrow">START A CONVERSATION</div><h2>Work with AURAVOX.</h2><p>Discuss research, technology demonstrations or future integration opportunities.</p></div>
          <form onSubmit={submitForm}>
            <div className="form-row"><label>Name<input name="name" required /></label><label>Email<input name="email" type="email" required /></label></div>
            <label>Organization<input name="organization" /></label>
            <label>Message<textarea name="message" required /></label>
            <button type="submit">SUBMIT MESSAGE <ArrowRight size={16} /></button>
            {formStatus && <p className="form-status">{formStatus}</p>}
          </form>
        </section>
      </main>

      <footer>
        <div className="footer-brand"><div className="brand footer-logo"><span className="brand-mark"><i /><i /><i /><i /></span><span>AURAVOX</span></div><p>Advanced AI-powered communication technology for mission-critical environments.</p></div>
        <div><h4>Technology</h4><button onClick={() => scrollTo('technology')}>Processing</button><button onClick={() => scrollTo('performance')}>Performance</button><button onClick={() => scrollTo('live-demo')}>Live Demo</button></div>
        <div><h4>Applications</h4><button onClick={() => scrollTo('applications')}>Defence</button><button onClick={() => scrollTo('applications')}>Aerospace</button><button onClick={() => scrollTo('applications')}>Industry</button></div>
        <div><h4>Contact</h4><a href="mailto:contact@auravox.tech">contact@auravox.tech</a><span>Technology Division</span><button onClick={() => scrollTo('contact')}>Privacy Information</button></div>
        <div className="copyright">Â© 2026 AURAVOX. All rights reserved.</div>
      </footer>
    </div>
  )
}

export default App

