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
    await page.goto(server.resolvedUrls.local[0] + 'playground/')
    const result = await page.evaluate(async () => {
        const {
            MidiFile,
            AudioSample,
            WavCodec,
            ProjectDocument,
            SfzDocument,
        } = await import('/dist/index.js')
        const midi = new MidiFile({ ppq: 32640 })
        const sample = new AudioSample(
            [new Float32Array([0, 0.5, -0.5])],
            44100,
        )
        return [
            MidiFile.parse(midi.encode()).ppq,
            WavCodec.decode(WavCodec.encode({ sample })).channels[0][1],
            ProjectDocument.parse({ text: 'version=1\n[project]\n[track]' })
                .data.version,
            SfzDocument.parse({
                text: '<region> key=C4 sample=a.wav',
            }).compile().regions[0].lokey,
        ]
    })
    assert.deepEqual(result, [32640, 0.5, 1, 60])
    if (existsSync('examples/Off-Center/off-center.toml')) {
        await page.click('form button')
        await page.waitForFunction(
            () =>
                document
                    .querySelector('pre')
                    .textContent.includes('WAV files') ||
                document.querySelector('pre').textContent.includes('Error'),
        )
        const text = await page.textContent('pre')
        assert.match(text, /88 WAV files/)
        console.log(text)
        await page.click('#render')
        await page.waitForFunction(
            () =>
                document.querySelector('audio').duration > 0 ||
                document.querySelector('p').textContent.includes('Error'),
            null,
            { timeout: 60000 },
        )
        const duration = await page
            .locator('audio')
            .evaluate((audio) => audio.duration)
        assert.ok(Math.abs(duration - 4954406 / 44100) < 0.001)
        console.log('Rendered WAV duration', duration)
        const wet = await page.locator('audio').getAttribute('src')
        await page.click('#dry')
        await page.waitForFunction(
            () =>
                document
                    .querySelector('p')
                    .textContent.includes('Effects bypassed'),
            null,
            { timeout: 60000 },
        )
        assert.notEqual(await page.locator('audio').getAttribute('src'), wet)
        await page.click('#render')
        assert.equal(await page.locator('audio').getAttribute('src'), wet)
    }
    console.log('Chrome smoke test passed')
} finally {
    await browser?.close()
    await server.close()
}
