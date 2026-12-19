import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { compileScript, parse } from '@vue/compiler-sfc'
import * as vue from 'vue'
import ts from 'typescript'
import * as media from '../app/composables/useMedia'
import type { FinalPromptReference } from '../app/utils/scriptVideoClient'
import * as references from '../../backend/src/services/script-video-reference-videos'

const filename = 'ScriptVideoReferenceVideos.vue'
const source = readFileSync(new URL('../app/components/' + filename, import.meta.url), 'utf8')
const script = compileScript(parse(source, { filename }).descriptor, { id: 'reference-video', inlineTemplate: true })
const { outputText } = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})
const file = (name = '走位.mp4') => new File(['test'], name)
const upload = async (f: File) => ({ url: `/static/uploads/${randomUUID()}.${f.name.split('.').pop()}` })

function editor(send = upload) {
  const events: any[][] = [], warnings: string[] = [], errors: Error[] = [], calls: File[] = []
  const component: any = {}
  let unmount!: () => void
  const modules: Record<string, unknown> = {
    vue: { ...vue, onBeforeUnmount(fn: () => void) { unmount = fn } },
    'lucide-vue-next': { Film: 'Film', X: 'X' },
    'vue-sonner': { toast: { success() {}, warning(text: string) { warnings.push(text) } } },
    '~/composables/useApi': { uploadAPI: { video(f: File) { calls.push(f); return send(f) } } },
    '~/composables/useMedia': media,
    '~/composables/useToast': { toastError(error: Error) { errors.push(error) } },
    '../../../backend/src/services/script-video-reference-videos': references,
  }
  runInNewContext(outputText, { exports: component, require: (key: string) => modules[key] })
  const props = vue.reactive({
    provider: 'jimeng', model: 'jimeng-seedance-2.6', disabled: false,
    references: [] as references.ScriptVideoReferenceVideo[],
    delivery: [] as FinalPromptReference[],
  })
  const draw = component.default.setup(props, {
    emit(event: string, ...args: any[]) {
      events.push([event, ...args])
      if (event === 'update') props.references = args[0]
    },
  })
  function flatten(node: any): any[] {
    return [node, ...(Array.isArray(node?.children) ? node.children.flatMap(flatten) : [])]
  }
  const nodes = () => flatten(draw({}, []))
  const pick = (...files: File[]) => nodes().find(node => node.type === 'input').props.onChange({ target: { files } })
  return { pick, nodes, props, calls, warnings, errors, events, unmount }
}

test('按顺序多选 MP4、MOV，展示最终交付编号，换模型后保留预览和移除入口', async () => {
  const { pick, nodes, props, events } = editor()
  assert.equal(nodes().find(n => n.type === 'input').props.multiple, '')
  await pick(file('走\n位.mp4'), file('运镜.MOV'))
  assert.deepEqual(Array.from(props.references, video => video.name), ['走位.mp4', '运镜.MOV'])
  const [first, second] = props.references
  props.delivery = [second!, first!].map((video, i) => ({
    ...video, key: references.scriptVideoReferenceKey(video.url), index: 2 - i, tag: `@视频${2 - i}`,
  }))
  assert.deepEqual(nodes().filter(n => n.type === 'strong').map(n => n.children), ['@视频1', '@视频2'])
  props.provider = 'jimeng-agent'
  assert.ok(!nodes().some(n => n.type === 'input'))
  nodes().find(n => n.props?.['aria-label'] === '预览参考视频 运镜.MOV').props.onClick()
  assert.deepEqual(events.at(-1), ['preview', '运镜.MOV', second!.url])
  nodes().find(n => n.props?.['aria-label'] === '移除参考视频 走位.mp4').props.onClick()
  assert.equal(props.references.length, 1)
  assert.equal(props.references[0]!.url, second!.url)
})

test('上传前检查文件、可用数量和编辑权限，标准版可分批选满 10 个，Flash 上限 5 个', async () => {
  const { pick, nodes, props, calls, warnings } = editor()
  await pick(file('错误.webm'))
  await pick(new File([], '空.mp4'))
  await pick({ name: '过大.mov', size: 50 * 1024 * 1024 + 1, type: 'video/quicktime' } as File)
  assert.equal(warnings.length, 3)
  props.disabled = true
  await pick(file())
  assert.equal(calls.length, 0)
  props.disabled = false
  const batch = Array.from({ length: 5 }, (_, i) => file(`${i}.mp4`))
  await pick(...batch)
  props.model = 'jimeng-seedance-2.6-flash'
  assert.equal(nodes().find(n => n.type === 'button' && n.props.class.includes('sv-video-upload')).props.disabled, true)
  await pick(file())
  assert.equal(calls.length, 5)
  props.model = 'jimeng-seedance-2.6'
  await pick(...batch)
  assert.equal(props.references.length, 10)
  await pick(file())
  assert.equal(calls.length, 10)
})

test('LibTV 2.6 系列显示视频额度，只有标准版提示参考视频时长计费', async () => {
  const { pick, nodes, props, calls } = editor()
  props.provider = 'libtv'
  const text = () => nodes().map(n => typeof n.children === 'string' ? n.children : '').join('')
  for (const model of ['star-video2-mini', 'star-video2.5', 'star-video2.5-flash', 'star-video2.5-draft']) {
    props.model = model
    assert.ok(!nodes().some(n => n.type === 'input'))
  }
  props.model = 'star-video2.6'
  assert.match(text(), /0\/10.*合计最多 30 秒.*计费总时长/)
  await pick(...Array.from({ length: 5 }, () => file()))
  props.model = 'star-video2.6-flash'
  assert.match(text(), /5\/5.*合计最多 30 秒/)
  assert.doesNotMatch(text(), /计费/)
  await pick(file())
  assert.equal(calls.length, 5)
  props.model = 'star-video2.5'
  assert.ok(text().includes(references.UNSUPPORTED_REFERENCE_VIDEO))
  assert.equal(props.references.length, 5)
})

test('上传期间切走分段或切换模型不会将文件错写到其他分段或模型', async () => {
  for (const change of ['model', 'unmount']) {
    const pending = Promise.withResolvers<{ url: string }>()
    const app = editor(() => pending.promise)
    const task = app.pick(file(), file())
    if (change === 'model') app.props.model = 'jimeng-seedance-2.6-flash'
    else app.unmount()
    pending.resolve(await upload(file()))
    await task
    assert.equal(app.calls.length, 1)
    assert.equal(app.props.references.length, 0)
  }
})

test('拒绝错误的上传回执并恢复操作状态', async () => {
  const { pick, errors, events, props } = editor(async () => ({ url: '/static/other.mp4' }))
  await pick(file())
  assert.equal(errors.length, 1)
  assert.equal(props.references.length, 0)
  assert.deepEqual(events, [['uploading', true], ['uploading', false]])
})
