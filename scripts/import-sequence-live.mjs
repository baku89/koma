#!/usr/bin/env node
/**
 * Put an image sequence (a Houdini flipbook, a render) on a layer of the
 * project that is open in koma, through koma's tools (scripts/lib/komaTools.mjs:
 * `yarn dev` / `yarn aux` / the desktop app running, koma open with the project).
 * Unlike import-sequence.mjs nothing writes project.json but koma itself.
 *
 *   node scripts/import-sequence-live.mjs <image-dir> <project-dir>
 *        (--layer <id> | --name "Previz") [--offset -1] [--exhibit]
 *        [--overwrite] [--write]
 *
 * The frame is the number in the file name (`…0012.jpg` → 12) plus `--offset`
 * (0 for a Houdini flipbook: the scene starts at frame 0 like koma since 2026-12-11).
 * `--name` makes a new layer (hidden in the "Exhibit" preset unless
 * `--exhibit`), `--layer` adds to an existing one. Without `--write` it only
 * prints what it would do. Images larger than the project get a downscaled
 * `.lv.jpg` (sips); otherwise the preview is a copy.
 */
import {execFile} from 'node:child_process'
import {copyFile, mkdir, readdir, readFile} from 'node:fs/promises'
import path from 'node:path'
import {promisify} from 'node:util'

import {callTool} from './lib/komaTools.mjs'
import {assetFileName} from './lib/layerDir.mjs'

const run = promisify(execFile)
const args = process.argv.slice(2)
const FLAGS = new Set(['exhibit', 'overwrite', 'write'])
const positional = []
const opts = {}
for (let i = 0; i < args.length; i++) {
	if (!args[i].startsWith('--')) positional.push(args[i])
	else if (FLAGS.has(args[i].slice(2))) opts[args[i].slice(2)] = true
	else opts[args[i].slice(2)] = args[++i]
}
const [srcDir, projectDir] = positional
if (!srcDir || !projectDir || (!opts.layer && !opts.name)) {
	console.error('usage: import-sequence-live.mjs <image-dir> <project-dir> (--layer <id> | --name N) [--offset -1] [--exhibit] [--overwrite] [--write]')
	process.exit(1)
}
const OFFSET = Number(opts.offset ?? 0)

const onDisk = JSON.parse(await readFile(path.join(projectDir, 'project.json'), 'utf8'))
const open = await callTool('get_project')
if (open.name !== onDisk.name) {
	throw new Error(`koma has "${open.name}" open, but ${projectDir} is "${onDisk.name}"`)
}
if (onDisk.assetLayout !== 3) throw new Error('only projects with layer folders and named files (assetLayout 3)')
const [resW, resH] = onDisk.resolution

const files = (await readdir(srcDir)).filter(f => /\.(jpe?g|png)$/i.test(f)).sort()
const items = files.map(file => {
	const m = /(\d+)\.[^.]+$/.exec(file)
	if (!m) throw new Error(`no frame number in "${file}"`)
	return {file, number: Number(m[1]), frame: Number(m[1]) + OFFSET}
})
if (items.length === 0) throw new Error('no images found')
if (items.some(i => i.frame < 0)) throw new Error('--offset puts a frame before 0')

let layer = opts.layer ? open.layers.find(l => l.id === opts.layer) : null
if (opts.layer && (!layer || layer.deleted)) throw new Error(`no live layer "${opts.layer}"`)
console.log(
	`${items.length} images → frames ${items[0].frame}–${items.at(-1).frame} of ${layer ? `"${layer.name}"` : `a new layer "${opts.name}"`}`
)
if (!opts.write) {
	console.log('dry run: pass --write')
	process.exit(0)
}
if (!layer) layer = await callTool('add_layer', {name: String(opts.name), exhibit: !!opts.exhibit})
if (!layer.dir) throw new Error('the layer has no folder')
await mkdir(path.join(projectDir, layer.dir), {recursive: true})

const {stdout} = await run('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', path.join(srcDir, items[0].file)])
const w = Number(/pixelWidth: (\d+)/.exec(stdout)[1])
const h = Number(/pixelHeight: (\d+)/.exec(stdout)[1])
const scale = Math.min(1, resW / w, resH / h)
const isJpeg = /\.jpe?g$/i.test(items[0].file)

const shots = []
for (const {file, number, frame} of items) {
	const src = path.join(srcDir, file)
	const jpg = `${layer.dir}/${assetFileName(onDisk.name, layer.dir, frame, 'jpg')}`
	const lv = `${layer.dir}/${assetFileName(onDisk.name, layer.dir, frame, 'lv')}`
	await copyFile(src, path.join(projectDir, jpg))
	if (scale === 1 && isJpeg) await copyFile(src, path.join(projectDir, lv))
	else {
		await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '85', '-z', String(Math.round(h * scale)), String(Math.round(w * scale)), src, '--out', path.join(projectDir, lv)])
	}
	shots.push({frame, jpg, lv, source: file, sourceFrame: number})
}
const result = await callTool('set_shots', {layer: layer.id, shots, overwrite: !!opts.overwrite})
console.log(`set ${result.set} shots on "${result.layer.name}" (${layer.id})${result.replaced.length ? `, replaced ${result.replaced.length}` : ''}`)
