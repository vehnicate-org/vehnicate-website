/* eslint-disable react-refresh/only-export-components -- this HTML entry owns its React root. */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import './sample.css'

const clips = [
  { duration: '1:03', resolution: '848 × 480' },
  { duration: '0:25', resolution: '768 × 576' },
  { duration: '0:19', resolution: '848 × 480' },
  { duration: '0:30', resolution: '848 × 480' },
  { duration: '0:20', resolution: '416 × 368' },
  { duration: '0:20', resolution: '576 × 768' },
  { duration: '0:30', resolution: '1280 × 560' },
  { duration: '2:03', resolution: '848 × 480' },
  { duration: '0:43', resolution: '848 × 480' },
  { duration: '0:29', resolution: '848 × 480' },
  { duration: '0:31', resolution: '848 × 480' },
  { duration: '0:39', resolution: '848 × 480' },
].map((clip, index) => ({
  ...clip,
  number: index + 1,
  url: `/chennai-sample/dashcam/clip-${String(index + 1).padStart(2, '0')}.mp4`,
}))

function SampleApp() {
  const [selected, setSelected] = useState(0)
  const activeClip = clips[selected]

  return (
    <main className="replay-app">
      <header className="replay-header">
        <a className="replay-brand" href="/" aria-label="Vehnicate home">
          <span className="replay-brand-mark">V</span>
          <span>vehnicate<span className="replay-brand-dot">.</span></span>
        </a>
        <div className="replay-header-title">
          <span className="replay-eyebrow">CHENNAI · FOOTAGE STUDY</span>
          <span className="replay-title">Recorded road replay</span>
        </div>
        <span className="replay-prototype">ORIGINAL CAMERA FOOTAGE</span>
      </header>

      <section className="replay-content" aria-label="Chennai dashcam footage replay">
        <div className="replay-viewer">
          <div className="replay-heading">
            <div>
              <span className="replay-eyebrow">REAL ROADS. REAL TRAFFIC.</span>
              <h1>Chennai, as recorded</h1>
              <p>Review the supplied footage directly—no fabricated streets, textures, or scenery.</p>
            </div>
            <span className="replay-clip-count">CLIP {String(activeClip.number).padStart(2, '0')} / 12</span>
          </div>

          <div className="replay-video-frame">
            <video
              key={activeClip.url}
              src={activeClip.url}
              controls
              playsInline
              preload="metadata"
              aria-label={`Original dashcam footage, clip ${activeClip.number}`}
            >
              Your browser does not support embedded video.
            </video>
            <div className="replay-video-badge">
              <span className="replay-record-dot" />
              RECORDED FOOTAGE
            </div>
          </div>

          <div className="replay-caption">
            <span className="replay-caption-mark">i</span>
            <p>
              This is a true video replay, not yet a navigable 3D reconstruction. The clips have no embedded GPS tags and are shown individually, not joined into a guessed route.
            </p>
          </div>
        </div>

        <aside className="replay-sidebar" aria-label="Select a dashcam clip">
          <div className="replay-sidebar-heading">
            <span className="replay-eyebrow">SUPPLIED RECORDINGS</span>
            <h2>Dashcam clips <span>12</span></h2>
            <p>Choose a clip to inspect the actual road view.</p>
          </div>

          <div className="replay-clip-list">
            {clips.map((clip, index) => (
              <button
                type="button"
                key={clip.url}
                className={`replay-clip${selected === index ? ' is-selected' : ''}`}
                onClick={() => setSelected(index)}
                aria-pressed={selected === index}
              >
                <span className="replay-clip-index">{String(clip.number).padStart(2, '0')}</span>
                <span className="replay-clip-copy">
                  <span>Dashcam clip {String(clip.number).padStart(2, '0')}</span>
                  <span>{clip.duration} · {clip.resolution}</span>
                </span>
                <span className="replay-clip-play" aria-hidden="true">{selected === index ? '▶' : '▷'}</span>
              </button>
            ))}
          </div>

          <div className="replay-next-step">
            <span className="replay-eyebrow">NEXT: SPATIAL RECONSTRUCTION</span>
            <p>Turning a clip into a photoreal 3D route needs camera tracking and overlapping views. GPS or a recorded route is also needed to place it accurately in Chennai.</p>
          </div>
        </aside>
      </section>
    </main>
  )
}

createRoot(document.getElementById('sample-root')).render(<SampleApp />)
