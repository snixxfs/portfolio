import { useEffect, useMemo, useRef } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Environment, Lightformer, useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import { cue, HIRE_LINE, startCues } from './robotCues'

/*
 * Robot mascot (CC0 model by Tomás Laulhé / Quaternius, three.js examples).
 * Big in the hero, then shrinks into the bottom-right corner as a sidekick that reacts
 * to each chapter, runs when you scroll fast, jumps when you hover a button and
 * follows your cursor with its head.
 */

const MODEL = '/models/robot.glb'
const LIME = new THREE.Color('#c6ff00')

/* ---------- page state, cached by listeners (never read layout inside the render loop) ---------- */
const page = { y: 0, hero: 0, section: 0, px: 0, py: 0, manualAt: 0 }
let sectionTops: number[] = []
const SECTIONS = ['chapter-00', 'chapter-01', 'chapter-02', 'chapter-03', 'chapter-04', 'chapter-05']
const measure = () => {
  sectionTops = SECTIONS.map((id) => {
    const el = document.getElementById(id)
    return el ? el.getBoundingClientRect().top + window.scrollY : Infinity
  })
}
const onScroll = () => {
  page.y = window.scrollY
  page.hero = window.scrollY / window.innerHeight
  const probe = window.scrollY + window.innerHeight * 0.45
  let s = 0
  sectionTops.forEach((top, i) => { if (probe >= top) s = i })
  page.section = s
}
if (typeof window !== 'undefined') {
  new ResizeObserver(() => { measure(); onScroll() }).observe(document.body)
  addEventListener('scroll', onScroll, { passive: true })
  // only the visitor's own flings count for knockouts, not nav-link / back-to-top scrolling
  const manual = () => { page.manualAt = performance.now() }
  for (const ev of ['wheel', 'touchmove', 'keydown']) addEventListener(ev, manual, { passive: true })
  addEventListener('pointermove', (e) => {
    page.px = (e.clientX / innerWidth) * 2 - 1
    page.py = -(e.clientY / innerHeight) * 2 + 1
  }, { passive: true })
}

const isMobile = () => window.matchMedia('(max-width: 768px)').matches
const isWeakGpu = () => {
  try {
    const gl = document.createElement('canvas').getContext('webgl')
    const ext = gl?.getExtension('WEBGL_debug_renderer_info')
    const name = ext ? String(gl!.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : ''
    return isMobile() || /intel|uhd|iris|mali|adreno|powervr|swiftshader|llvmpipe/i.test(name)
  } catch {
    return true
  }
}

/* ---------- script: what he does and says ---------- */
type Act = { emote: string; then: string }
// what he does when you stop in each chapter (the words come from scroll cues, see robotCues.ts)
const CHAPTER_ACTS: Act[] = [
  { emote: 'Wave', then: 'Idle' },
  { emote: 'ThumbsUp', then: 'Idle' },
  { emote: 'Yes', then: 'Idle' },
  { emote: 'Punch', then: 'Idle' },
  { emote: 'Dance', then: 'Dance' },
  { emote: 'Wave', then: 'Sitting' },
]
const QUIPS = {
  run: ['WHOA slow down! 😵', 'zoom zoom 💨', 'wait for meeee', 'SPEEDRUN MODE', 'my legs 😩', 'TOO FAST BRO'],
  death: ['AAAAAAAA—', 'too fast… 💀', 'I’VE BEEN HIT 💥'],
  revive: ['…I’m okay. I’m okay. 😵‍💫', 'respawned ✅', 'never doing that again'],
  bored: ['bro scroll already 😴', 'watch this 👀', '*taps foot*', 'i’m bored. backflip?', 'still there? 👀', 'free backflip, no charge'],
  poke: ['hehe 😆', 'do it again!', 'stop poking me 😤', 'that tickles 🤖', 'WHEEE', 'again again again'],
  near: ['personal space bro 🥊', 'back up 😤', 'HIYAA 🥋', 'one more step… 👊', 'not the face!', 'you want some? 🥊'],
  hover: ['click it. CLICK IT.', 'ooh that one 👀', 'yes, that button', 'do it 👉'],
}
// cycle through a list without immediate repeats
const cursors = new Map<string[], number>()
const next = (a: string[]) => {
  const i = cursors.get(a) ?? Math.floor(Math.random() * a.length)
  cursors.set(a, i + 1)
  return a[i % a.length]
}

const MOVE_START = 140 // px/s of scroll before he starts walking
const RUN_START = 1800 // walking -> running
const ZOOMIES = 3200 // sprint across the screen
const DEATH = 6500 // a huge fling knocks him out
const SETTLE_MS = 160 // scroll must be still this long before he performs
const RUN_QUIP_MS = 4000 // at most one 'slow down' quip this often
const CUE_MIN_MS = 450 // each item line stays at least this long
const LINE_MS = 3500 // then the bubble clears (the hire line stays while you're in the contact section)
const BORED_MS = 9000 // no input this long -> a stunt
const PUNCH_EVERY = 1500 // keeps punching while the cursor stays on him
const HOLD_POSES = new Set(['Sitting']) // play once and stay in the final pose

type Mode = 'idle' | 'moving' | 'emote' | 'stunt' | 'down'
type Stunt = 'flip' | 'spin' | 'none'

function Robot({ mobile, bubble }: { mobile: boolean; bubble: React.RefObject<HTMLDivElement | null> }) {
  const group = useRef<THREE.Group>(null)
  const pivot = useRef<THREE.Group>(null)
  // plain GLB: no Draco/Meshopt decoders (they load WebAssembly, which the CSP forbids and we don't need)
  const { scene, animations } = useGLTF(MODEL, false, false)
  const { viewport, camera, size } = useThree()

  // recolour: lime body, dark chrome limbs; centre the model on a pivot so flips turn around its middle
  const { height, head, face } = useMemo(() => {
    let head: THREE.Bone | null = null
    let face: THREE.Mesh | null = null
    scene.traverse((o) => {
      if ((o as THREE.Bone).isBone && o.name === 'Head') head = o as THREE.Bone
      const m = o as THREE.Mesh
      if (m.isMesh) {
        if (m.morphTargetDictionary && 'Surprised' in m.morphTargetDictionary) face = m
        const mat = m.material as THREE.MeshStandardMaterial
        if (mat.name === 'Main') {
          mat.color.copy(LIME)
          mat.metalness = 0.3
          mat.roughness = 0.35
          mat.emissive = LIME.clone().multiplyScalar(0.12)
        } else if (mat.name === 'Grey') {
          mat.color.set('#202020')
          mat.metalness = 0.95
          mat.roughness = 0.22
        } else if (mat.name === 'Black') {
          mat.color.set('#070707')
        }
      }
    })
    scene.position.set(0, 0, 0)
    const box = new THREE.Box3().setFromObject(scene)
    const height = box.max.y - box.min.y
    scene.position.y = -box.min.y - height / 2 // pivot sits at mid-height
    return { height, head: head as THREE.Bone | null, face: face as THREE.Mesh | null }
  }, [scene])

  // one mixer, updated only here (a second auto-updating mixer doubled speed and stacked head turns)
  const { mixer, actions } = useMemo(() => {
    const mixer = new THREE.AnimationMixer(scene)
    const actions: Record<string, THREE.AnimationAction> = {}
    for (const clip of animations) actions[clip.name] = mixer.clipAction(clip)
    return { mixer, actions }
  }, [scene, animations])

  const st = useRef({
    started: false, // waits for the intro curtain
    mode: 'idle' as Mode,
    clip: '',
    lastY: 0,
    speed: 0,
    dir: 1,
    stillSince: 0,
    lastInput: performance.now(),
    actedSection: -2,
    lineShownAt: 0,
    lineUntil: 0,
    visited: false,
    until: 0,
    after: 'Idle',
    stunt: 'none' as Stunt,
    stuntT0: 0,
    stuntDur: 1,
    revived: false,
    cooldown: { hover: 0, near: 0, poke: 0, run: 0 },
    currentLine: '',
    quipUntil: 0,
    yaw: 0,
    pitch: 0,
    surprised: 0,
    zoom: 0,
    baseQ: new THREE.Quaternion(),
    hasBase: false,
    cx: -9999,
    cy: -9999,
    r: 0,
  })

  const play = (name: string, { once = false, fade = 0.3 } = {}) => {
    const s = st.current
    const nextAction = actions[name]
    if (!nextAction) return 0
    if (s.clip === name && !once) return 0
    const prev = s.clip ? actions[s.clip] : undefined
    nextAction.reset()
    nextAction.setEffectiveTimeScale(1)
    nextAction.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity)
    nextAction.clampWhenFinished = once
    nextAction.fadeIn(fade).play()
    if (prev && prev !== nextAction) prev.fadeOut(fade)
    s.clip = name
    return nextAction.getClip().duration
  }

  /* speech: pop via the Web Animations API (no forced page re-layout) */
  const show = (line: string) => {
    const b = bubble.current
    if (!b) return
    const span = b.firstElementChild as HTMLElement
    if (span.textContent === line) return
    span.textContent = line
    b.classList.add('is-on')
    span.animate(
      [
        { opacity: 0, scale: 0.4, rotate: '-10deg' },
        { opacity: 1, scale: 1.1, rotate: '3deg', offset: 0.6 },
        { opacity: 1, scale: 1, rotate: '-2deg' },
      ],
      { duration: 380, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' },
    )
  }
  const hide = () => {
    const b = bubble.current
    if (!b || !b.classList.contains('is-on')) return
    b.classList.remove('is-on')
    ;(b.firstElementChild as HTMLElement).textContent = ''
  }
  const quip = (line: string, ms = 1900) => {
    st.current.quipUntil = performance.now() + ms
    show(line)
  }
  const backToRest = () => {
    const s = st.current
    const rest = CHAPTER_ACTS[Math.max(0, s.actedSection)].then
    s.mode = 'idle' // looping rests like Dance count as idle so punches/jumps/stunts still work
    s.stunt = 'none'
    play(rest, { once: HOLD_POSES.has(rest) })
  }

  const emote = (sec: number) => {
    const s = st.current
    const act = CHAPTER_ACTS[sec]
    s.actedSection = sec
    // the hire line is guaranteed in the contact section, even if a fling skipped its headline
    if (sec === CHAPTER_ACTS.length - 1 && s.currentLine !== HIRE_LINE && !cue.queue.includes(HIRE_LINE)) cue.queue.push(HIRE_LINE)
    if (act.emote === act.then) {
      backToRest()
      return
    }
    const dur = play(act.emote, { once: true })
    s.mode = 'emote'
    s.until = performance.now() + dur * 1000 - 250
  }

  const oneShot = (clip: string, line?: string) => {
    const s = st.current
    const dur = play(clip, { once: true, fade: 0.12 })
    s.mode = 'emote'
    s.until = performance.now() + dur * 1000 - 150
    if (line) quip(line)
  }

  const stunt = (kind: Exclude<Stunt, 'none'>, line?: string) => {
    const s = st.current
    s.mode = 'stunt'
    s.stunt = kind
    s.stuntT0 = performance.now()
    s.stuntDur = kind === 'flip' ? 950 : 800
    s.until = s.stuntT0 + s.stuntDur
    play('Jump', { once: true, fade: 0.1 })
    if (line) quip(line)
  }

  // start once the intro curtain has gone, so the hello wave is actually seen
  useEffect(() => {
    play('Idle')
    const id = window.setInterval(() => {
      if (document.querySelector('.deal-intro')) return
      window.clearInterval(id)
      const s = st.current
      s.started = true
      if (!cue.queue.length && !s.currentLine) cue.queue.push("Yo! I'm Ayush's hype bot 🤖 Scroll!")
      emote(page.section)
    }, 150)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => startCues(), [])

  useEffect(() => {
    const input = () => { st.current.lastInput = performance.now() }
    const over = (e: MouseEvent) => {
      const s = st.current
      const t = e.target as Element
      // big page buttons only: the nav / rail / proof bar stay calm
      if (!t.closest?.('a, button') || t.closest('.deal-topbar, .chapter-rail, .proof-bar')) return
      const now = performance.now()
      if (s.mode !== 'idle' || now < s.cooldown.hover) return
      s.cooldown.hover = now + 2500
      oneShot('Jump', next(QUIPS.hover))
    }
    // click on him: backflip or spin (clicks still reach the page underneath)
    const down = (e: PointerEvent) => {
      const s = st.current
      const now = performance.now()
      if (Math.hypot(e.clientX - s.cx, e.clientY - s.cy) > s.r * 0.55) return
      if (s.mode === 'down' || now < s.cooldown.poke) return
      s.cooldown.poke = now + 900
      stunt(Math.random() < 0.65 ? 'flip' : 'spin', next(QUIPS.poke))
    }
    addEventListener('pointermove', input, { passive: true })
    addEventListener('scroll', input, { passive: true })
    addEventListener('mouseover', over, { passive: true })
    addEventListener('pointerdown', down, { passive: true })
    return () => {
      removeEventListener('pointermove', input)
      removeEventListener('scroll', input)
      removeEventListener('mouseover', over)
      removeEventListener('pointerdown', down)
    }
  })

  useEffect(() => {
    if (location.search.includes('debug')) Object.assign(window, { __robot: { st: st.current, head } })
  })

  const tmp = useMemo(() => new THREE.Vector3(), [])
  const offQ = useMemo(() => new THREE.Quaternion(), [])
  const offE = useMemo(() => new THREE.Euler(), [])

  useFrame((_, rawDt) => {
    const g = group.current
    const pv = pivot.current
    if (!g || !pv) return
    const dt = Math.min(rawDt, 0.1)
    const s = st.current
    const now = performance.now()

    // ---- scroll speed (px/s): rises quickly, drops fast once the page stops
    const dy = page.y - s.lastY
    s.lastY = page.y
    if (Math.abs(dy) > 0.5) s.dir = Math.sign(dy)
    const raw = Math.abs(dy) / Math.max(dt, 1 / 120)
    s.speed = THREE.MathUtils.lerp(s.speed, raw, raw > s.speed ? 0.3 : 0.45)
    if (raw > 20) s.stillSince = now
    if (page.section > 0) s.visited = true

    // ---- commentary follows the scroll: say the next queued item line (each stays >= 0.9s)
    const flying = s.speed > RUN_START
    if (flying && cue.queue.length > 1) cue.queue.splice(0, cue.queue.length - 1) // skip what flew by
    if (s.started && cue.queue.length && !flying && s.mode !== 'down' && now - s.lineShownAt > CUE_MIN_MS) {
      s.currentLine = cue.queue.shift()!
      s.lineShownAt = now
      s.lineUntil = s.currentLine === HIRE_LINE ? Infinity : now + LINE_MS
      s.quipUntil = 0 // scrolling beats an old quip
      show(s.currentLine)
    }

    // ---- state machine
    const locked = s.mode === 'stunt' || s.mode === 'down'
    if (s.mode === 'down') {
      if (!s.revived && now > s.until) {
        s.revived = true
        s.until = now + play('Standing', { once: true, fade: 0.2 }) * 1000 - 200
        quip(next(QUIPS.revive), 2400)
      } else if (s.revived && now > s.until) {
        // back on his feet: perform for whichever chapter the fling landed on
        s.mode = 'moving'
        s.actedSection = -2
        s.stillSince = 0
      }
    } else if (s.started && s.speed > DEATH && !locked && now - page.manualAt < 400) {
      s.mode = 'down'
      s.revived = false
      s.until = now + play('Death', { once: true, fade: 0.15 }) * 1000 + 500
      quip(next(QUIPS.death), 2800)
    } else if (s.speed > MOVE_START && !locked) {
      s.mode = 'moving'
      const running = s.speed > RUN_START
      play(running ? 'Running' : 'Walking', { fade: 0.2 })
      actions[s.clip]?.setEffectiveTimeScale(THREE.MathUtils.clamp(s.speed / (running ? 2600 : 700), 0.8, 1.7))
      // flying past everything: one 'slow down' quip, then the item line returns when he slows
      if (running && s.started && now > s.cooldown.run) {
        s.cooldown.run = now + RUN_QUIP_MS
        quip(next(QUIPS.run), 1500)
      }
    } else if (s.mode === 'moving' && now - s.stillSince > SETTLE_MS) {
      const sec = page.section
      const backToTop = sec === 0 && s.visited && s.actedSection !== 0
      if (s.started && (sec !== s.actedSection || backToTop)) emote(sec)
      else backToRest()
    } else if ((s.mode === 'emote' || s.mode === 'stunt') && now > s.until) {
      backToRest()
    } else if (s.mode === 'idle' && s.started) {
      // cursor on him: punch, again and again while it stays there
      const near = !mobile && Math.hypot((page.px * 0.5 + 0.5) * size.width - s.cx, (-page.py * 0.5 + 0.5) * size.height - s.cy) < s.r * 0.6
      if (near && now > s.cooldown.near) {
        s.cooldown.near = now + PUNCH_EVERY
        oneShot('Punch', next(QUIPS.near))
      } else if (now - s.lastInput > BORED_MS) {
        s.lastInput = now
        stunt(Math.random() < 0.5 ? 'flip' : 'spin', next(QUIPS.bored))
      }
    }

    // ---- layout: hero shot on desktop, corner sidekick otherwise; zoomies sprint across the screen
    const k = mobile ? 1 : THREE.MathUtils.smoothstep(page.hero, 0.15, 0.75)
    const vw = viewport.width
    const vh = viewport.height
    const h = THREE.MathUtils.lerp(vh * 0.56, vh * (mobile ? 0.2 : 0.25), k)
    s.zoom = THREE.MathUtils.lerp(s.zoom, s.mode === 'moving' && s.speed > ZOOMIES && k > 0.9 ? 1 : 0, 0.05)
    const heroX = vw * 0.31
    const buddyX = vw / 2 - h * 0.5 - vw * 0.025 - s.zoom * vw * 0.6
    const heroY = -vh / 2 + vh * 0.2
    const buddyY = mobile ? -vh / 2 - h * 0.38 : -vh / 2 + vh * 0.05 // phones: peek up from the corner
    g.position.x = THREE.MathUtils.lerp(g.position.x, THREE.MathUtils.lerp(heroX, buddyX, k), 0.12)
    g.position.y = THREE.MathUtils.lerp(g.position.y, THREE.MathUtils.lerp(heroY, buddyY, k), 0.12)
    g.scale.setScalar(h / height)
    pv.position.y = height / 2

    // ---- stunts: procedural flips/spins on the pivot, with a jump arc
    if (s.mode === 'stunt') {
      const t = THREE.MathUtils.clamp((now - s.stuntT0) / s.stuntDur, 0, 1)
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
      pv.position.y += Math.sin(Math.PI * t) * height * 0.55
      if (s.stunt === 'flip') pv.rotation.set(-Math.PI * 2 * e, 0, 0)
      else pv.rotation.set(0, Math.PI * 4 * e, 0)
    } else {
      pv.rotation.set(0, 0, 0)
    }

    const sprintLeft = s.zoom > 0.3
    const faceYaw = s.mode === 'moving' ? (sprintLeft || s.dir > 0 ? -Math.PI / 2 : Math.PI / 2) : -0.35
    g.rotation.y = THREE.MathUtils.lerp(g.rotation.y, faceYaw, 0.12)

    // ---- animate: restore the head's un-offset pose first so cursor turns never accumulate
    if (head && s.hasBase) head.quaternion.copy(s.baseQ)
    mixer.update(dt)
    if (head) {
      s.baseQ.copy(head.quaternion)
      s.hasBase = true
      head.getWorldPosition(tmp)
      tmp.project(camera)
      const track = s.mode === 'idle' ? 1 : 0
      const wantYaw = track * THREE.MathUtils.clamp((page.px - tmp.x) * 1.2 + 0.35, -0.8, 0.8)
      const wantPitch = track * THREE.MathUtils.clamp(-(page.py - tmp.y) * 0.8, -0.45, 0.4)
      s.yaw = THREE.MathUtils.lerp(s.yaw, wantYaw, 0.1)
      s.pitch = THREE.MathUtils.lerp(s.pitch, wantPitch, 0.1)
      offQ.setFromEuler(offE.set(s.pitch, s.yaw, 0))
      head.quaternion.multiply(offQ)
    }

    if (face?.morphTargetInfluences && face.morphTargetDictionary) {
      const shocked = s.speed > 3500 || s.mode === 'stunt' || s.mode === 'down'
      s.surprised = THREE.MathUtils.lerp(s.surprised, shocked ? 1 : 0, 0.15)
      face.morphTargetInfluences[face.morphTargetDictionary.Surprised] = s.surprised
    }

    // ---- screen position (for pokes, proximity and the bubble)
    tmp.set(g.position.x, g.position.y + h * 0.5, 0).project(camera)
    s.cx = (tmp.x * 0.5 + 0.5) * size.width
    s.cy = (-tmp.y * 0.5 + 0.5) * size.height
    s.r = (h / vh) * size.height

    const b = bubble.current
    if (b) {
      // the hire line belongs to the contact section only
      if (s.currentLine === HIRE_LINE && page.section < 5) s.lineUntil = 0
      const lineLive = s.currentLine && now < s.lineUntil
      if (s.quipUntil && now > s.quipUntil) {
        s.quipUntil = 0
        if (lineLive) show(s.currentLine)
        else hide()
      } else if (!s.quipUntil && !lineLive) {
        hide()
      }
      tmp.set(g.position.x, g.position.y + h * 1.02, 0).project(camera)
      const x = (tmp.x * 0.5 + 0.5) * size.width
      const y = (-tmp.y * 0.5 + 0.5) * size.height
      b.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
    }
  })

  return (
    <group ref={group}>
      <group ref={pivot}>
        <primitive object={scene} />
      </group>
    </group>
  )
}
useGLTF.preload(MODEL, false, false)

function FrameCap({ fps }: { fps: number }) {
  const invalidate = useThree((s) => s.invalidate)
  useEffect(() => {
    const id = window.setInterval(() => invalidate(), 1000 / fps)
    return () => window.clearInterval(id)
  }, [fps, invalidate])
  return null
}

export default function RobotScene({ reduced }: { reduced: boolean }) {
  const mobile = isMobile()
  const weak = useMemo(isWeakGpu, [])
  // fixed resolution: changing it at runtime rebuilds GPU buffers and stalls the page
  const dpr = weak ? 1 : 1.5
  const bubble = useRef<HTMLDivElement>(null)
  useEffect(() => { measure(); onScroll() }, [])

  return (
    <div className="robot-stage" aria-hidden="true">
      <Canvas
        dpr={dpr}
        camera={{ position: [0, 0, 10], fov: 35 }}
        gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
        frameloop={reduced || weak ? 'demand' : 'always'}
      >
        {weak && !reduced && <FrameCap fps={45} />}
        <ambientLight intensity={0.6} />
        <directionalLight position={[3, 5, 6]} intensity={2.2} />
        <directionalLight position={[-5, 2, -3]} intensity={3} color="#c6ff00" />
        <Environment resolution={128} frames={1}>
          <Lightformer form="rect" intensity={2} color="#ffffff" position={[0, 5, -3]} scale={[12, 4, 1]} />
          <Lightformer form="rect" intensity={2.5} color="#c6ff00" position={[-6, 0, 0]} rotation-y={Math.PI / 2} scale={[12, 6, 1]} />
          <Lightformer form="rect" intensity={1.2} color="#ffffff" position={[6, 0, 2]} rotation-y={-Math.PI / 2} scale={[12, 6, 1]} />
        </Environment>
        <Robot mobile={mobile} bubble={bubble} />
      </Canvas>
      <div ref={bubble} className="robot-bubble">
        <span />
      </div>
    </div>
  )
}
