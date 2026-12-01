/**
 * The filter's whole contract, end to end without a model: decide, rewrite,
 * compose. The one thing that must never break is the original text surviving
 * verbatim at the bottom.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { buildStrengthenRequest, cleanStrengthened, composeMessage, shouldStrengthen } from '../src/strengthen.js'

const original = '帮我把 dsh-enhance 的 README 改短一点，顺便跑一遍测试'

test('a task sentence is accepted and carried into the request', () => {
  assert.equal(shouldStrengthen(original, { strengthen: 'auto' }), true)
  const request = buildStrengthenRequest(original, {})
  assert.ok(JSON.stringify(request).includes(original.slice(0, 10)))
})

test('the composed message keeps the original verbatim at the end', () => {
  const rewritten = '目标：缩短 README。\n\n要做：\n- 改文件\n\n验收：字数减少。'
  const composed = composeMessage(original, rewritten)
  assert.ok(composed.startsWith('【强化后的指令】'))
  assert.ok(composed.includes(rewritten))
  assert.ok(composed.endsWith(original), 'original must be the last line, untouched')
})

test('a failed rewrite leaves nothing to compose, so the caller sends the original', () => {
  assert.equal(cleanStrengthened('', {}), '')
  assert.equal(cleanStrengthened('   ', {}), '')
})

test('all-mode rewrites even a short acknowledgement, task mode does not', () => {
  assert.equal(shouldStrengthen('好的', { strengthen: 'auto', strengthenMode: 'task' }), false)
  assert.equal(shouldStrengthen('好的', { strengthen: 'auto', strengthenMode: 'all' }), true)
})

test('empty and punctuation-only input is never rewritten', () => {
  for (const text of ['', '   ', '\n\n', '。', '！！！', '？？？', '...', '——']) {
    assert.equal(shouldStrengthen(text, { strengthen: 'auto' }), false, JSON.stringify(text))
  }
})

test('a very long task sentence is still accepted but bounded', () => {
  const long = `帮我重构 ${'这是一个很长的需求描述'.repeat(200)}`
  assert.ok(long.length > 2000)
  assert.equal(shouldStrengthen(long, { strengthen: 'auto' }), true)
  const request = JSON.stringify(buildStrengthenRequest(long, { strengthenMaxChars: 700 }))
  assert.ok(request.includes('700'), 'the length cap must reach the model request')
})
