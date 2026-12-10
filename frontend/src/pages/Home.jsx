import { motion, useReducedMotion } from 'framer-motion'
import { ArrowRight, ArrowUpRight, MapPin } from 'lucide-react'
import MetricStrip from '../components/ui/MetricStrip'
import Pipeline from '../components/ui/Pipeline'
import { PrimaryButton, SecondaryButton, TextLink } from '../components/ui/Button'
import { LINKS } from '../utils/constants'
import HomeVideoSection from '../components/sections/HomeVideoSection'
import EllarOrbit from '../components/sections/EllarOrbit'
import GameApp from '../game/GameApp'
import { websiteAdapters } from '../gameHost/websiteAdapters'

const STATS = [
  { key: 'kilometresDriven', label: 'kilometres driven' },
  { key: 'defectsMapped', label: 'defects mapped' },
  { key: 'drivers', label: 'contributors' },
  { key: 'ellarsInNetwork', label: 'Ellars in network' },
]

const STEPS = [
  { n: '01', title: 'install', text: 'grab the app, ~1 min' },
  { n: '02', title: 'mount or pocket', text: 'camera faces road or pocket phone' },
  { n: '03', title: 'drive', text: 'nothing else to do' },
  { n: '04', title: 'earn', text: 'Ellars per defect' },
  { n: '05', title: 'redeem', text: 'exchange Ellars for discounts' },

]

const rise = {
  hidden: { opacity: 0, y: 28 },
  show: { opacity: 1, y: 0, transition: { duration: 0.7, ease: [0.22, 1, 0.36, 1] } },
}

function Reveal({ children, className = '', delay = 0 }) {
  const reduceMotion = useReducedMotion()
  return (
    <motion.div
      className={className}
      variants={reduceMotion ? { hidden: { opacity: 1, y: 0 }, show: { opacity: 1, y: 0 } } : rise}
      initial="hidden"
      whileInView="show"
      viewport={{ once: true, amount: 0.18 }}
      transition={reduceMotion ? { duration: 0 } : { delay }}
    >
      {children}
    </motion.div>
  )
}

const Home = () => (
  <div className="home-page">
    <section className="hero-shell relative overflow-hidden">
      <div className="hero-orb hero-orb-one" aria-hidden="true" />
      <div className="hero-orb hero-orb-two" aria-hidden="true" />
      <div className="container-x hero-layout relative z-10 grid items-center gap-10 py-16 md:min-h-[670px] md:grid-cols-[1.04fr_.96fr] md:py-20">
        <motion.div initial="hidden" animate="show" variants={{ show: { transition: { staggerChildren: 0.12 } } }}>
          <motion.h1 variants={rise} className="hero-title mt-5 max-w-[720px] text-[clamp(3.3rem,7vw,6.4rem)] leading-[.93] tracking-[-.065em]">
            Every life<br />is <span className="hero-gradient">priceless.</span>
          </motion.h1>
          <motion.p variants={rise} className="mt-6 max-w-[480px] text-[1.05rem] leading-8" style={{ color: 'var(--text-body)' }}>
            Help map safer roads, and get rewarded for every pothole & speedbreaker you drive over...
          </motion.p>
          <motion.div variants={rise} className="mt-8 flex flex-wrap items-center gap-3">
            <PrimaryButton href={LINKS.app} external className="hero-primary">Get the app <ArrowUpRight size={16} /></PrimaryButton>
            <SecondaryButton href="/map" className="hero-secondary">Explore the live map <ArrowRight size={16} /></SecondaryButton>
          </motion.div>
        </motion.div>

        <motion.div className="hero-art-wrap relative mx-auto w-full max-w-[540px]" initial={{ opacity: 0, scale: .92, y: 18 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ duration: .9, delay: .2, ease: [.22, 1, .36, 1] }}>
          <div className="hero-art-glow" />
          <div className="hero-art-grid" />
          <img src="/gggyrate.svg" alt="" className="hero-twirl hero-art-ring" />
          <img src="/pothole_speedbreaker_ellar.png" alt="Pothole, speedbreaker and Ellar illustration" className="hero-art-main" />
        </motion.div>
      </div>
    </section>

    <section id="impact" className="metrics-section">
      <div className="container-x py-8 md:py-10">
        <MetricStrip items={STATS} />
      </div>
    </section>

    <section className="section-pad story-section">
      <div className="container-x">
        <Reveal className="section-intro">
          <h2 className="display-heading">Your commute can<br className="hidden sm:block" /> do much more.</h2>
          <p>One drive helps build a clearer picture of the roads we all share. No extra effort, just a smarter way to help save lives.</p>
        </Reveal>
        <div className="impact-grid mt-12">
          <Reveal className="impact-card impact-card-map" delay={.06}>
            <div className="card-index">O1: collectively conscious</div>
            <h3>Make the unseen<br />visible.</h3>
            <p>The first step in killing evil is knowing it.
              <br />
            Every trip maps the road-defects in your community & city.</p>
            <div className="map-art"><img src="/roads.png" alt="A mapped road network" /><span className="map-pin pin-a"><MapPin size={16} /></span><span className="map-pin pin-b"><MapPin size={16} /></span><span className="map-pin pin-c"><MapPin size={16} /></span><span className="map-art-tag">LIVE ROAD NETWORK <i /></span></div>
            <TextLink href="/map" className="impact-link">Explore the map <ArrowUpRight size={15} /></TextLink>
          </Reveal>
          <Reveal className="impact-card impact-card-reward" delay={.14}>
            <div className="card-index">O2: rewards with purpose</div>
            <EllarOrbit />
            <h3>A share of the<br />nation's profits.</h3>
            <p>The nation profits from safer roads and you help make the roads safer<br />So you should get a share of the profits.</p>
            <TextLink href="/ellar" className="impact-link">Meet the Ellar <ArrowUpRight size={15} /></TextLink>
          </Reveal>
        </div>
      </div>
    </section>

    <section className="how-section section-pad">
      <div className="container-x">
        <div className="grid gap-6 md:grid-cols-2 md:items-center">
          <Reveal>
            <h2 className="display-heading">A better drive<br />starts here.</h2>
          </Reveal>
          <Reveal delay={.06}>
            <p className="max-w-lg leading-7">Set it up once. Then let your everyday journeys do the good work.</p>
          </Reveal>
        </div>
        <Reveal delay={.12} className="steps-frame mt-8"><Pipeline steps={STEPS} cols={5} /></Reveal>
        <Reveal delay={.18} className="flex justify-end">
          <TextLink href="/what" className="impact-link">How it works <ArrowRight size={15} /></TextLink>
        </Reveal>
      </div>
    </section>

    <HomeVideoSection
      title="Map of"
      highlight="road defects."
      description="After your drive, confirmed road defects are added to the map anonymously. Each report helps the next driver know what’s ahead."
      videoSrc="/map_recording.mp4"
      videoLabel="Preview of the vehnicate road defects map"
    >
      <span>Explore road conditions and see how the network works.</span>
      <TextLink href="/products">Explore products <ArrowUpRight size={15} /></TextLink>
      <TextLink href="/map">Go to maps <ArrowUpRight size={15} /></TextLink>
    </HomeVideoSection>

    <HomeVideoSection
      title="Your"
      highlight="dashboard."
      description="All your driving stats can be visualised here!"
      videoSrc="/dashboard_recording.mp4"
      videoLabel="Preview of the vehnicate driving statistics dashboard"
    >
      <TextLink href="/contact">Want a new stat? Contact the vehnicate team</TextLink>
      <TextLink href={LINKS.dashboard} external>Go to dashboard <ArrowUpRight size={15} /></TextLink>
    </HomeVideoSection>

    <section className="closing-section">
      <div className="closing-glow" />
      <Reveal className="container-x closing-content"><h2>Let’s make the<br /><span className="hero-gradient">roads better.</span></h2><p>Join the people turning everyday drives into a better way forward.</p><PrimaryButton href={LINKS.app} external className="hero-primary">Get started <ArrowUpRight size={16} /></PrimaryButton></Reveal>
      <div className="closing-art" aria-hidden="true"><img src="/gggyrate.svg" alt="" /></div>
    </section>

    <GameApp adapters={websiteAdapters} />
  </div>
)

export default Home
