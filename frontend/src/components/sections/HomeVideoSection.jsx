import { useEffect, useRef } from 'react'

const HomeVideoSection = ({ title, highlight, description, videoSrc, videoLabel, children }) => {
  const root = useRef(null)
  const video = useRef(null)

  useEffect(() => {
    if (!root.current || !video.current) return undefined
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) video.current?.play().catch(() => {})
      else video.current?.pause()
    }, { threshold: 0.2 })
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [])

  return (
    <section ref={root} className="home-video-section section-pad">
      <div className="container-x">
        <div className="home-video-heading">
          <h2 className="display-heading">{title} <span>{highlight}</span></h2>
        </div>
        <p className="home-video-description">{description}</p>
        <div className="home-video-frame">
          <video
            ref={video}
            src={videoSrc}
            muted
            loop
            playsInline
            preload="none"
            controls
            aria-label={videoLabel}
          />
        </div>
        <div className="home-video-footer">{children}</div>
      </div>
    </section>
  )
}

export default HomeVideoSection
