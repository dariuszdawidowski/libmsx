import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
const server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
await server.listen()
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage()
  page.on('pageerror', console.error)
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text())
  })
  await page.goto(server.resolvedUrls.local[0] + 'playground/')
  const result = await page.evaluate(async () => {
    const { MidiFile, AudioSample, WavCodec, ProjectDocument, SfzDocument } = await import('/dist/index.js')
    const midi = new MidiFile({ ppq: 32640 })
    const sample = new AudioSample([new Float32Array([0, 0.5, -0.5])], 44100)
    return [
      MidiFile.parse(midi.encode()).ppq,
      WavCodec.decode(WavCodec.encode({ sample })).channels[0][1],
      ProjectDocument.parse({ text: 'version=1\n[project]\n[track]' }).data.version,
      SfzDocument.parse({
        text: '<region> key=C4 sample=a.wav',
      }).compile().regions[0].lokey,
    ]
  })
  assert.deepEqual(result, [32640, 0.5, 1, 60])
  // Inspect the actual worklet output, independently of position reports and local fixtures.
  await page.evaluate(async () => {
    const { MusicEngine, MemoryProvider, AudioSample } = await import('/dist/index.js')
    const provider = new MemoryProvider()
    const engine = new MusicEngine({ provider })
    const waveform = Float32Array.from({ length: 4410 }, (_, i) => 0.3 * Math.sin((i * Math.PI) / 50))
    await new AudioSample([waveform], 44100).save({ file: 'tone.wav', provider })
    const song = await engine.create({
      file: 'tone.msx',
      data: { version: 1, project: {}, track: { tone: { audio: 'tone.wav' } } },
    })
    song.loop()
    const original = AudioWorkletNode.prototype.connect
    AudioWorkletNode.prototype.connect = function (destination) {
      const analyser = this.context.createAnalyser()
      original.call(this, analyser)
      const pcm = new Float32Array(analyser.fftSize)
      window.signal = () => {
        analyser.getFloatTimeDomainData(pcm)
        return pcm.some((x) => Math.abs(x) > 0.05)
      }
      return original.call(this, destination)
    }
    try {
      await song.play()
    } finally {
      AudioWorkletNode.prototype.connect = original
    }
    window.tone = song
    window.closeTest = () => engine.dispose()
  })
  await page.waitForFunction(() => window.signal())
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => window.tone.pause())
    await page.waitForFunction(() => !window.signal())
    await page.evaluate(() => window.tone.resume())
    await page.waitForFunction(() => window.signal())
  }
  await page.evaluate(() => window.closeTest())
  console.log('Built package produces non-silent AudioWorklet output')
  if (existsSync('examples/Off-Center/off-center.msx')) {
    // Check the monitor's real output node, not only the transport clock or the isolated test tone.
    await page.evaluate(() => {
      const connect = AudioWorkletNode.prototype.connect
      AudioWorkletNode.prototype.connect = function (destination) {
        const analyser = this.context.createAnalyser()
        connect.call(this, analyser)
        const pcm = new Float32Array(analyser.fftSize)
        window.monitorContext = this.context
        window.monitorPeak = () => {
          analyser.getFloatTimeDomainData(pcm)
          return pcm.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0)
        }
        return connect.call(this, destination)
      }
    })
    async function checkSignal() {
      await page.waitForFunction(() => window.monitorPeak?.() > 0.01, null, { timeout: 5000 })
      console.log(await page.textContent('#title'), 'peak', await page.evaluate(() => window.monitorPeak()))
    }
    await page.click('form button')
    await page.waitForFunction(
      () =>
        document.querySelector('pre').textContent.includes('WAV files') ||
        document.querySelector('pre').textContent.includes('Error'),
    )
    const text = await page.textContent('pre')
    assert.match(text, /88 WAV files/)
    console.log(text)
    await page.click('#play')
    await page.waitForFunction(
      () =>
        document.querySelector('#state').textContent === 'playing' ||
        document.querySelector('#status').textContent.includes('Error'),
    )
    assert.equal(await page.textContent('#status'), '')
    await page.waitForFunction(() => document.querySelector('#clock').textContent !== '0:00.00')
    await checkSignal()
    await page.waitForFunction(() => document.querySelector('#signal').textContent.includes('dBFS'))
    await page.click('#route')
    await page.waitForFunction(() => document.querySelector('#signal').textContent.includes('Media · running'))
    await page.click('#play')
    await page.waitForFunction(() => document.querySelector('#signal').textContent.includes('silent'))
    await page.evaluate(() => window.monitorContext.suspend())
    await page.click('#play')
    await page.waitForFunction(
      () =>
        document.querySelector('#signal').textContent.includes('Media · running') &&
        document.querySelector('#signal').textContent.includes('dBFS'),
    )
    await page.click('#route')
    await page.waitForFunction(() => document.querySelector('#signal').textContent.includes('Direct · running'))
    await checkSignal()
    assert.equal(await page.inputValue('#grid'), '0')
    await page.selectOption('#grid', '4')
    await page.click('#pads button')
    await page.selectOption('#grid', '0')
    assert.match(await page.textContent('#hit'), /Kick/)
    await page.click('[aria-label="kick mute"]')
    await page.click('#play')
    await page.waitForFunction(() => document.querySelector('#state').textContent === 'paused')
    for (let i = 0; i < 5; i++) {
      await page.click('#play')
      assert.equal(await page.textContent('#state'), 'playing')
      await page.click('#play')
      assert.equal(await page.textContent('#state'), 'paused')
    }
    await page.fill('#in', '2')
    await page.fill('#out', '2.3')
    await page.check('#loop')
    await page.evaluate(() => {
      const seek = document.querySelector('#seek')
      seek.value = '2'
      seek.dispatchEvent(new Event('change'))
    })
    await page.click('#play')
    await page.waitForFunction(() => document.querySelector('#clock').textContent.startsWith('0:02.'))
    await page.waitForTimeout(700)
    assert.match(await page.textContent('#clock'), /^0:02\.[0-2]/)
    await page.click('#stop')
    await page.waitForFunction(() => document.querySelector('#state').textContent === 'stopped')
    console.log('AudioWorklet transport, mixer and live pad passed')
    await page.click('#render')
    await page.waitForFunction(
      () => document.querySelector('audio').duration > 0 || document.querySelector('p').textContent.includes('Error'),
      null,
      { timeout: 60000 },
    )
    const duration = await page.locator('audio').evaluate((audio) => audio.duration)
    assert.ok(Math.abs(duration - 4954406 / 44100) < 0.001)
    console.log('Rendered WAV duration', duration)
    const wet = await page.locator('audio').getAttribute('src')
    await page.click('#dry')
    await page.waitForFunction(() => document.querySelector('p').textContent.includes('Effects bypassed'), null, {
      timeout: 60000,
    })
    assert.notEqual(await page.locator('audio').getAttribute('src'), wet)
    await page.click('#render')
    assert.equal(await page.locator('audio').getAttribute('src'), wet)
    await page.selectOption('#example', '/examples/dub.msx')
    await page.click('form button')
    await page.waitForFunction(() => document.querySelector('#title').textContent.includes('Dub mix'))
    await page.click('#play')
    await page.waitForFunction(
      () =>
        document.querySelector('#state').textContent === 'playing' &&
        document.querySelector('#clock').textContent !== '0:00.00',
    )
    await checkSignal()
    assert.ok(await page.isDisabled('[aria-label="piano pan"]'))
    await page.waitForFunction(() => Number(document.querySelector('[aria-label="pad gain"]').value) < -3)
    await page.click('[aria-label="echo solo"]')
    await page.click('#stop')
    assert.equal(await page.textContent('#status'), '')
    console.log('Dub mix worklet and return solo passed')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.selectOption('#example', '/examples/radio.msx')
    await page.fill('#seed', '1994')
    await page.click('form button')
    await page.waitForFunction(() => document.querySelector('#title').textContent.includes('Endless radio'))
    await page.click('#play')
    await page.waitForFunction(() => document.querySelector('#phrases').textContent.includes('kick'))
    await checkSignal()
    assert.match(await page.textContent('#phrases'), /^Chord [A-G]/)
    await page.selectOption('#section', '4')
    await page.fill('#intensity', '30')
    await page.click('#apply')
    assert.match(await page.textContent('#queued'), /Bar 5 · Brass · 30%/)
    await page.evaluate(() => {
      const seek = document.querySelector('#seek')
      seek.value = seek.max
      seek.dispatchEvent(new Event('change'))
    })
    await page.waitForFunction(() => parseInt(document.querySelector('#beat').textContent) >= 17)
    assert.equal(await page.textContent('#state'), 'playing')
    await page.waitForFunction(() => document.querySelector('#phrases').textContent.includes('kickBrass'))
    assert.match(await page.textContent('#phrases'), /reed \(rest\)/)
    await page.click('#pads button')
    await page.click('#stop')
    await page.click('#benchmark')
    await page.waitForFunction(() => document.querySelector('#speed').textContent.includes('p95'))
    console.log(await page.textContent('#speed'))
    assert.match(await page.textContent('#title'), /1994/)
    assert.match(await page.textContent('#phrases'), /~/)
    await page.uncheck('#variations')
    await page.click('form button')
    await page.waitForFunction(() => !document.querySelector('#live').hidden)
    await page.click('#play')
    await page.waitForFunction(() => document.querySelector('#phrases').textContent.includes('kick'))
    assert.doesNotMatch(await page.textContent('#phrases'), /~/)
    assert.match(await page.textContent('#title'), /1994/)
    await page.click('#stop')
    console.log('Generated radio passed its 16-bar preview and A/B test')
  }
  console.log('Chrome smoke test passed')
} finally {
  await browser?.close()
  await server.close()
}
