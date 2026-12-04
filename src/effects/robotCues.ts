/*
 * Robot commentary, triggered as items scroll past the middle of the screen.
 * Only the big moments get a line; everything else stays quiet. Facts come from dealRoomData.
 */

export const HIRE_LINE = 'Hire him before someone else does. 📩'

const BRANDS: Record<string, string> = {
  'Mercedes-Benz': 'Mercedes-Benz said yes to a STUDENT. Bro. 🤯',
  'Red Bull': 'Red Bull gave him wings. Literally. 🪽',
  Toyota: 'TOYOTA. A student. Cold email. 🚗',
}

const BUILDS: Record<string, string> = {
  'AI Insurance Claim Evaluator': 'Top 5 out of 60+ teams. ⚡',
  'Smart Waste Segregation Rover': 'He built a ROVER. 🤖🦾',
}

const text = (el: Element, sel: string) => el.querySelector(sel)?.textContent?.trim() ?? ''

/* [selector, line for the i-th match or null] */
const RULES: [string, (el: Element, i: number) => string | null][] = [
  ['.hero-subsentence', () => "Yo! I'm Ayush's bot 🤖"],
  ['.brand-row', (el) => BRANDS[text(el, '.brand-row__name')] ?? null],
  ['.vc-constellation-wrap h3', () => "15 VC funds. He's in the room 🏦"],
  ['.vc-card', (el) => (text(el, '.vc-card__name') === 'State Bank of India' ? 'State Bank of India. Yes, THAT SBI 🏦' : null)],
  ['.room-panel', (_, i) => (i === 1 ? 'ECell PRESIDENT. He runs the room. 👑' : null)],
  ['.build-row', (el) => BUILDS[text(el, '.build-row__title')] ?? null],
  ['.close-headline', () => HIRE_LINE],
]

/** lines waiting to be said, in page order */
export const cue = { queue: [] as string[], last: '' }
const MAX_QUEUE = 2 // on fast scrolls keep only the freshest lines

/**
 * Watches each cued element against a thin "reading line" at 55% of the viewport.
 * IntersectionObserver runs in the browser's own pipeline: no scroll handler, no layout reads.
 * Rebuilds when the page's DOM changes (e.g. the brand filter swaps rows).
 */
export function startCues() {
  const lines = new WeakMap<Element, string>()
  let io: IntersectionObserver | null = null

  const build = () => {
    io?.disconnect()
    io = new IntersectionObserver(
      (entries) => {
        const hits = entries
          .filter((e) => e.isIntersecting && lines.has(e.target))
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        for (const e of hits) {
          const t = lines.get(e.target)!
          if (t === cue.last) continue
          cue.last = t
          cue.queue.push(t)
        }
        if (cue.queue.length > MAX_QUEUE) cue.queue.splice(0, cue.queue.length - MAX_QUEUE)
      },
      { rootMargin: '-55% 0px -44% 0px' },
    )
    for (const [sel, fn] of RULES) {
      document.querySelectorAll(sel).forEach((el, i) => {
        const t = fn(el, i)
        if (!t) return
        lines.set(el, t)
        io!.observe(el)
      })
    }
  }

  build()
  let timer = 0
  const root = document.getElementById('main-content') ?? document.body
  const mo = new MutationObserver(() => {
    window.clearTimeout(timer)
    timer = window.setTimeout(build, 200)
  })
  mo.observe(root, { childList: true, subtree: true })
  return () => {
    io?.disconnect()
    mo.disconnect()
    window.clearTimeout(timer)
  }
}
