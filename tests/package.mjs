import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import manifest from '../package.json' with { type: 'json' }

// Run from a fresh consumer directory so repository modules cannot hide missing dependencies.
const cwd = await mkdtemp(join(tmpdir(), 'libmsx-consumer-'))
const node = (args) =>
  execFileSync(process.execPath, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const npm = process.env.npm_execpath
const api = {
  '.': 'AudioProcessor AudioSample Generator Instrument LivePlayer MemoryProvider MidiFile MidiTrack MusicEngine ProjectDocument SampleManager SfzDocument Song TempoMap Transport WavCodec WebAudioBackend compileHarmony createEffect extractPattern mix pitches projectMimeType read resources write',
  './generator': 'Generator checkMeter compileHarmony extractPattern phrase pitches validateSequence',
  './midi': 'MidiFile MidiTrack TempoMap',
  './sfz': 'SfzDocument',
  './samples': 'AudioSample SampleManager',
  './wav': 'AudioSample WavCodec',
  './project': 'ProjectDocument mix projectMimeType',
  './resources': 'MemoryProvider read resources write',
  './node': 'NodeProvider',
  './web': 'WebProvider',
  './effects': 'createEffect validateEffect',
}
try {
  assert.deepEqual(Object.keys(manifest.exports).sort(), Object.keys(api).sort())
  const args = ['pack', '--json', '--ignore-scripts', '--pack-destination', cwd]
  const result = JSON.parse(
    execFileSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args, { encoding: 'utf8' }),
  )
  const pack = result[0] ?? result[manifest.name] ?? result
  const files = pack.files.map((f) => f.path)
  for (const name of [
    'LICENSE',
    'README.md',
    'docs/api.md',
    'docs/formats.md',
    'examples/first-beat.mjs',
    ...Object.values(manifest.exports).flatMap((entry) => [entry.import.slice(2), entry.types.slice(2)]),
  ])
    assert(files.includes(name), name)
  for (const name of files)
    assert(
      /^(dist\/.+\.(js|d\.ts)|docs\/.+\.md|examples\/first-beat\.mjs|package\.json|LICENSE|[A-Z]+\.md)$/.test(name),
      name,
    )
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  const install = [
    'install',
    '--prefer-offline',
    '--no-fund',
    '--no-audit',
    '--ignore-scripts',
    '--omit=peer',
    './' + pack.filename,
  ]
  if (npm) node([npm, ...install])
  else execFileSync('npm', install, { cwd })
  const directory = node(['node_modules/libmsx/examples/first-beat.mjs']).trim()
  assert.match(directory, /^first-beat-[a-zA-Z0-9]+$/)
  await writeFile(
    join(cwd, 'verify.mjs'),
    `
    import assert from 'node:assert/strict'
    import { AudioSample, MusicEngine } from 'libmsx'
    for(const [key,names] of Object.entries(${JSON.stringify(api)})){
      const imported=await import('libmsx'+key.slice(1))
      assert.deepEqual(Object.keys(imported).sort(),names.split(' ').sort())
    }
    await assert.rejects(import('libmsx/dist/engine.js'), {code:'ERR_PACKAGE_PATH_NOT_EXPORTED'})
    await assert.rejects(import('node-web-audio-api'),{code:'ERR_MODULE_NOT_FOUND'})
    const engine=new MusicEngine()
    try {
      const song=await engine.load({file:'${directory}/beat.msx'})
      assert.equal(song.midi.tracks[0].notes.length,56)
      const pcm=await AudioSample.load({file:'${directory}/beat.wav'})
      assert.equal(pcm.bitDepth,24)
      assert.equal(pcm.frameCount,song.midi.time({bar:5}).frames)
      assert(pcm.channels.every(c=>c.some(x=>Math.abs(x)>0.05)))
      const again=await song.renderToBuffer({end:{bar:5},blockSize:73})
      assert(pcm.channels.every((c,i)=>c.every((x,j)=>Math.abs(x-again.channels[i][j])<1e-6)))
    }finally{await engine.dispose()}
  `,
  )
  node(['verify.mjs'])
  // No ambient DOM or Node types in the core consumer and no skipLibCheck.
  const imports = Object.keys(api)
    .map((k) => "import 'libmsx" + k.slice(1) + "'")
    .join('\n')
  await writeFile(
    join(cwd, 'consumer.ts'),
    imports +
      `
    import { MusicEngine, type EngineOptions, type CreateOptions, type LoadOptions, type ValidationResult, type Phrase, type WavRenderOptions } from 'libmsx'
    import type { Phrase as GeneratorPhrase } from 'libmsx/generator'
    export async function use(options:EngineOptions,create:CreateOptions,load:LoadOptions,wav:WavRenderOptions){
      const engine=new MusicEngine(options)
      const validation:ValidationResult=await engine.validate(load)
      const song=validation.valid?await engine.load(load):await engine.create(create)
      const phrase:Phrase=song.phrase({track:'bass',bar:1})
      const part:GeneratorPhrase=phrase
      await song.render(wav)
      await engine.dispose()
      return part
    }
    // @ts-expect-error The package must reject invalid project versions.
    const invalid:CreateOptions={file:'test.msx',data:{version:2,project:{},track:{}}}
  `,
  )
  for (const [module, moduleResolution, lib] of [
    ['NodeNext', 'NodeNext', ['ES2022']],
    ['ESNext', 'Bundler', ['ES2022', 'DOM']],
  ]) {
    await writeFile(
      join(cwd, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module,
          moduleResolution,
          lib,
          strict: true,
          types: [],
          noEmit: true,
          skipLibCheck: false,
        },
        files: ['consumer.ts'],
      }),
    )
    execFileSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', '.'], { cwd, stdio: 'inherit' })
  }
  await writeFile(join(cwd, 'web.js'), "export {MusicEngine} from 'libmsx';export {WebProvider} from 'libmsx/web'")
  await build({
    root: cwd,
    configFile: false,
    logLevel: 'error',
    build: { write: false, target: 'es2022', lib: { entry: join(cwd, 'web.js'), formats: ['es'], fileName: 'web' } },
  })
  console.log(pack.filename, pack.size, 'bytes, all ESM entries, strict types, Vite and offline beat passed')
} finally {
  await rm(cwd, { recursive: true, force: true })
}
