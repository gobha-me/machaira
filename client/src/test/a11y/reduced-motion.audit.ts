import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { auditMotion } from './manualChecks'
import { variantJourneys, variantThemes, visitVariant, zoomViewport } from './fixtures/variantScreens'

// The compact layout exposes the passage tools drawer and its open states.
test.use({ viewport: zoomViewport, reducedMotion: 'reduce', serviceWorkers: 'block' })

test('computed motion fixture rejects unsafe motion and accepts brief fades', async ({ page }, info) => {
  await page.setContent(readFileSync(new URL('./fixtures/motion-negative.html', import.meta.url), 'utf8'))
  const computed = await page.evaluate(() =>
    [['#ungenerated', '::after'], ['#hidden-shift', null], ['#hidden-fade', null],
      ['#ungenerated-fade', '::before']].map(([selector, pseudo]) => {
      const element = document.querySelector(selector!)!
      const css = getComputedStyle(element, pseudo)
      return {
        selector: selector! + (pseudo ?? ''), name: css.animationName, duration: css.animationDuration,
        delay: css.animationDelay, display: css.display, content: css.content,
        effects: element.getAnimations().length
      }
    }))
  const findings = await auditMotion(page)
  await info.attach('computed declarations and findings', {
    body: JSON.stringify({ computed, findings }), contentType: 'application/json'
  })
  expect(computed).toEqual([
    { selector: '#ungenerated::after', name: 'slide', duration: '0.1s', delay: '0s', display: 'inline', content: 'none', effects: 0 },
    { selector: '#hidden-shift', name: 'short-shift', duration: '0.1s', delay: '0s', display: 'none', content: 'normal', effects: 0 },
    { selector: '#hidden-fade', name: 'fade', duration: '0.2s', delay: '0s', display: 'none', content: 'normal', effects: 0 },
    { selector: '#ungenerated-fade::before', name: 'colour', duration: '0.15s', delay: '0.05s', display: 'inline', content: 'none', effects: 0 }
  ])
  expect.soft(findings.map(({ rule, node }) => [node, rule]).sort()).toEqual([
    ['#all', 'transition'],
    ['#delayed::after', 'transition'],
    ['#hidden-shift', 'animation'],
    ['#listed', 'transition'],
    ['#long-fade', 'animation'],
    ['#long-transition', 'transition'],
    ['#repeat', 'animation'],
    ['#slide', 'animation'],
    ['#smooth', 'scroll-behavior'],
    ['#spinner::before', 'animation'],
    ['#transform', 'transition'],
    ['#ungenerated::after', 'animation'],
    ['#ungenerated::before', 'animation']
  ])
  const values = new Map(findings.map(({ node, value }) => [node, value]))
  expect(values.get('#transform')).toMatch(/transform.*400ms/)
  expect(values.get('#slide')).toMatch(/slide.*transform/)
  expect.soft(values.get('#ungenerated::after')).toBe('slide [transform], duration 100ms, delay 0ms, iterations 1')
  expect.soft(values.get('#hidden-shift')).toBe('short-shift [translate], duration 100ms, delay 0ms, iterations 1')
  expect(values.get('#spinner::before')).toMatch(/spin.*infinite/)
  expect(values.get('#smooth')).toBe('smooth')
  expect(values.get('#listed')).toMatch(/translate.*100ms/)
  expect(values.get('#delayed::after')).toMatch(/opacity.*200ms.*1ms/)
  await expect(page.locator('#slide')).toHaveCSS('animation-fill-mode', 'none')
})

test('computed animation timing includes holds and distinguishes sibling selectors', async ({ page }) => {
  await page.setContent('<section id="group"><div></div><div></div><div></div></section>')
  await page.locator('#group > div').evaluateAll(elements => {
    const timings = [
      { duration: 150, endDelay: 51 },
      { duration: 201, endDelay: -200 },
      { duration: 150, delay: 25, endDelay: 25 }
    ]
    elements.forEach((element, index) => element.animate({ opacity: [0, 1] }, timings[index]).pause())
  })
  expect(await auditMotion(page)).toEqual([
    { rule: 'animation', node: '#group > div:nth-of-type(1)', value: 'Web animation [opacity], duration 150ms, delay 0ms, end delay 51ms, iterations 1' },
    { rule: 'animation', node: '#group > div:nth-of-type(2)', value: 'Web animation [opacity], duration 201ms, delay 0ms, end delay -200ms, iterations 1' }
  ])
})

test('escaped animation names expose the same movement when hidden and live', async ({ page }, info) => {
  await page.setContent(readFileSync(new URL('./fixtures/motion-negative.html', import.meta.url), 'utf8'))
  await page.locator('#named-motion').evaluate(template => {
    document.querySelector('main')!.replaceChildren((template as HTMLTemplateElement).content.cloneNode(true))
  })
  const hidden = await page.locator('#quoted-shift, #listed-shift').evaluateAll(elements => elements.map(el => ({
    name: getComputedStyle(el).animationName, effects: el.getAnimations().length
  })))
  const hiddenFindings = await auditMotion(page)
  await page.locator('#quoted-shift, #listed-shift').evaluateAll(elements => elements.forEach(el => {
    Object.assign((el as HTMLElement).style, { display: 'block', animationPlayState: 'paused' })
  }))
  const live = await page.locator('#quoted-shift, #listed-shift').evaluateAll(elements => elements.map(el =>
    el.getAnimations().filter(animation => animation instanceof CSSAnimation && animation.animationName === 'short, shift')
      .flatMap(animation => (animation.effect as KeyframeEffect).getKeyframes().map(frame => frame.translate))
  ))
  const liveFindings = await auditMotion(page)
  await info.attach('computed names, live translation and findings', {
    body: JSON.stringify({ hidden, hiddenFindings, live, liveFindings }), contentType: 'application/json'
  })
  const escaped = 'short\\,\\ shift'
  expect(hidden).toEqual([{ name: escaped, effects: 0 }, { name: 'fade, ' + escaped + ', colour', effects: 0 }])
  expect(live).toEqual([['20px', '0px'], ['20px', '0px']])
  const expected = ['#quoted-shift', '#listed-shift'].map(node => ({
    rule: 'animation', node, value: 'short, shift [translate], duration 100ms, delay 0ms, iterations 1'
  }))
  expect.soft(hiddenFindings).toEqual(expected)
  expect(liveFindings).toEqual(expected.map(finding => ({
    ...finding, value: finding.value.replace('iterations', 'end delay 0ms, iterations')
  })))
})

test('SVG paint swaps fail and interpolated colours pass the brief fade check', async ({ page }, info) => {
  await page.setContent(readFileSync(new URL('./fixtures/motion-negative.html', import.meta.url), 'utf8'))
  await page.locator('#svg-motion').evaluate(template => {
    document.querySelector('main')!.replaceChildren((template as HTMLTemplateElement).content.cloneNode(true))
  })
  const values = await page.locator('#fill-paint, #stroke-paint, #svg-colour').evaluateAll(elements =>
    elements.map((el, index) => {
      const [animation] = el.getAnimations()
      return [0, 50, 75].map(time => {
        animation!.currentTime = time
        const css = getComputedStyle(el)
        return index === 0 ? css.fill : index === 1 ? css.stroke : [css.fill, css.stroke]
      })
    })
  )
  const findings = await auditMotion(page)
  await info.attach('sampled SVG paint and findings', {
    body: JSON.stringify({ values, findings }), contentType: 'application/json'
  })
  expect(values).toEqual([
    ['url("#paint-a")', 'url("#paint-b")', 'url("#paint-b")'],
    ['url("#paint-a")', 'url("#paint-b")', 'url("#paint-b")'],
    [['rgb(255, 0, 0)', 'rgb(255, 0, 0)'], ['rgb(128, 128, 0)', 'rgb(128, 128, 0)'], ['rgb(64, 191, 0)', 'rgb(64, 191, 0)']]
  ])
  expect(findings).toEqual([
    { rule: 'animation', node: '#fill-paint', value: 'fill-paint [fill], duration 100ms, delay 0ms, end delay 0ms, iterations 1' },
    { rule: 'animation', node: '#stroke-paint', value: 'stroke-paint [stroke], duration 100ms, delay 0ms, end delay 0ms, iterations 1' }
  ])
})

for (const theme of variantThemes) for (const journey of variantJourneys) {
  test(`reduced motion / ${theme} / ${journey.name}`, async ({ page }, info) => {
    await visitVariant(page, theme, journey, async state => {
      const findings = await auditMotion(page)
      await info.attach(state, { body: JSON.stringify({ theme, state, findings }), contentType: 'application/json' })
      expect.soft(findings, state).toEqual([])
    })
  })
}
