
const SiteBackground = () => {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
    >
      {/* Main gradient */}
      <div
        className="absolute inset-0"
        style={{
          background: `
            linear-gradient(
              to bottom,
              color-mix(in srgb, var(--brand-purple) 5%, transparent),
              color-mix(in srgb, var(--brand-pink) 5%, transparent) 50%,
              var(--bg)
            )
          `,
        }}
      />

      {/* Grid */}
      <div className="absolute inset-0 opacity-20">
        <div
          style={{
            backgroundImage: `
              linear-gradient(var(--bg-grid-line) 1px, transparent 1px),
              linear-gradient(90deg, var(--bg-grid-line) 1px, transparent 1px),
              linear-gradient(var(--bg-grid-line-soft) 1px, transparent 1px),
              linear-gradient(90deg, var(--bg-grid-line-soft) 1px, transparent 1px)
            `,
            backgroundSize: `
              100px 100px,
              100px 100px,
              20px 20px,
              20px 20px
            `,
          }}
          className="absolute inset-0"
        />

        <div
          className="bg-grid-drift absolute inset-0"
          style={{
            backgroundImage: `
              linear-gradient(var(--bg-grid-line-fine) 1px, transparent 1px),
              linear-gradient(90deg, var(--bg-grid-line-fine) 1px, transparent 1px)
            `,
            backgroundSize: '50px 50px, 50px 50px',
          }}
        />
      </div>

      {/* Radial glow */}
      <div
        className="absolute inset-0"
        style={{
          background: `
            radial-gradient(
              ellipse at center,
              var(--bg-glow) 0%,
              color-mix(in srgb, var(--bg-glow) 50%, transparent) 50%,
              transparent 70%
            )
          `,
        }}
      />

      {/* Continuously moving radial blobs */}
      <div className="absolute inset-0">
        <div className="bg-blob bg-blob-one" />
        <div className="bg-blob bg-blob-two" />
        <div className="bg-blob bg-blob-three" />
      </div>

      {/* Bottom fade */}
      <div
        className="absolute inset-0"
        style={{
          background: `
            linear-gradient(
              to bottom,
              transparent,
              transparent,
              var(--bg)
            )
          `,
        }}
      />
    </div>
  )
}

export default SiteBackground
