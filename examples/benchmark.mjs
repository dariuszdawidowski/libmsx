import { MusicEngine } from 'libmsx'
import { performance } from 'node:perf_hooks'

const file = process.argv[2] ?? 'examples/Off-Center/off-center.toml'
const sampleRate = 48000,
    blockSize = 128
const budget = (1000 * blockSize) / sampleRate
const engine = new MusicEngine({ sampleRate, blockSize })
try {
    const song = await engine.load({ file })
    await song.preload()
    // Compare the same MIDI and audio with just the benchmark chain on master.
    for (const channel of [
        ...Object.values(song.document.data.track),
        ...Object.values(song.document.data.bus ?? {}),
    ])
        delete channel.effect
    song.master.effect = [
        { type: 'equalizer', frequency: 3500, gain: 0.8, q: 0.8 },
        {
            type: 'compressor',
            threshold: -18,
            ratio: 2.5,
            attack: 25,
            release: 150,
            makeup: 3,
        },
        { type: 'saturation', drive: 0.1 },
        { type: 'stereoWidth', width: 1.15 },
        { type: 'softClipper', gain: 3, ceiling: -1, knee: 3 },
    ]
    const l = new Float32Array(blockSize),
        r = new Float32Array(blockSize)
    const stats = [[], []]
    const cpu = [0, 0]
    for (const mode of [0, 1, 1, 0, 0, 1]) {
        const processor = await song.processor({ effects: !!mode })
        const total = Math.floor(processor.durationFrames / blockSize)
        const warm = Math.min(
            Math.floor(total / 3),
            Math.floor((20 * sampleRate) / blockSize),
        )
        const count = Math.min(
            total - warm,
            Math.floor((20 * sampleRate) / blockSize),
        )
        if (!count) throw Error('Project shorter than one block')
        const times = new Float64Array(count)
        for (let i = 0; i < warm; i++) processor.process(l, r, blockSize)
        const before = process.cpuUsage()
        for (let i = 0; i < count; i++) {
            const start = performance.now()
            processor.process(l, r, blockSize)
            times[i] = performance.now() - start
        }
        const used = process.cpuUsage(before)
        cpu[mode] += used.user + used.system
        for (const time of times) stats[mode].push(time)
    }
    console.log(
        process.version,
        process.platform,
        process.arch,
        file,
        sampleRate + ' Hz',
        blockSize + ' frames',
        budget.toFixed(3) + ' ms/block',
    )
    console.table(
        stats.map((times, i) => {
            times.sort((a, b) => a - b)
            const mean = times.reduce((a, b) => a + b) / times.length
            return {
                effects: i ? 'five' : 'off',
                blocks: times.length,
                meanMs: mean.toFixed(4),
                p99Ms: times[Math.floor(0.99 * times.length)].toFixed(4),
                maxMs: times.at(-1).toFixed(3),
                overBudget: times.filter((t) => t > budget).length,
                meanBudgetPct: ((100 * mean) / budget).toFixed(2),
                processCpuPct: (cpu[i] / (10 * times.length * budget)).toFixed(
                    2,
                ),
            }
        }),
    )
} finally {
    await engine.dispose()
}
