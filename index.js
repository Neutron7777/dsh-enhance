/**
 * Enhancer — the prompt rewriter, as its own plugin.
 *
 * It used to live inside the Evolution Engine. It does not belong there: EE is
 * about rules with evidence, this is a single filter in front of every message.
 * Keeping them together meant the public plugin shipped a personal rewriting
 * habit, and one broken render could take a whole turn down.
 */
import Schema from '@deepseek-ai/schemastery'
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

import { buildStrengthenRequest, cleanStrengthened, composeMessage, isCompleteTaskOrder, shouldStrengthen } from './src/strengthen.js'

const DEFAULT_CHAIN = [
  { provider: 'siliconflow', model: 'deepseek-ai/DeepSeek-V4.1-Flash', reasoningEffort: 'low' },
  { provider: 'deepseek-account', model: 'deepseek-flash' },
]

// Cordis will not hand out `ctx.llm` unless the plugin declares it.
export const inject = ['llm']

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).volatile(),
  /** `auto` rewrites task-like messages; `off` leaves every message untouched. */
  strengthen: Schema.string().default('auto'),
  /** `task` only rewrites messages that look like orders; `all` rewrites everything. */
  strengthenMode: Schema.string().default('task').volatile(),
  strengthenMinChars: Schema.number().default(2),
  strengthenMaxChars: Schema.number().default(700),
  strengthenTimeoutMs: Schema.number().default(12000),
  chain: Schema.array(Schema.object({
    provider: Schema.string(),
    model: Schema.string(),
    reasoningEffort: Schema.string(),
  })).default(DEFAULT_CHAIN),
})

function collectText(chunks) {
  let out = ''
  for (const chunk of chunks ?? []) {
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') out += chunk.text
  }
  return out
}

function messageText(message) {
  if (!message || typeof message !== 'object') return ''
  if (typeof message.text === 'string') return message.text
  const content = Array.isArray(message.content) ? message.content : []
  return content
    .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
}

function withMessageText(message, text) {
  if (typeof message.text === 'string') return { ...message, text }
  const content = Array.isArray(message.content) ? message.content : []
  const at = content.findIndex((part) => part && part.type === 'text')
  if (at === -1) return { ...message, content: [...content, { type: 'text', text }] }
  const next = content.slice()
  next[at] = { ...next[at], text }
  return { ...message, content: next }
}

const DEFAULTS = {
  enabled: true,
  strengthen: 'auto',
  strengthenMode: 'task',
  strengthenMinChars: 2,
  strengthenMaxChars: 700,
  strengthenTimeoutMs: 12000,
  chain: DEFAULT_CHAIN,
}

export function apply(ctx, config = {}) {
  // A volatile field arrives as `{ get }`; validating it with Config() would
  // throw, exactly as it did on the first install attempt.
  const cfg = { ...DEFAULTS, ...(config ?? {}) }
  const live = (value) => (value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value)
  const mode = () => String(live(cfg.strengthenMode) ?? 'task')
  // A silent pass-through is correct behaviour, but undiagnosable. Every pass
  // writes one line so the question "did it even run?" has an answer.
  const traceFile = process.env.DSH_HOME
    ? path.join(process.env.DSH_HOME, 'dsh-enhance', 'trace.log')
    : path.join(homedir(), '.dsh', 'dsh-enhance', 'trace.log')
  const trace = (entry) => {
    try {
      mkdirSync(path.dirname(traceFile), { recursive: true })
      appendFileSync(traceFile, `${new Date().toISOString()} ${JSON.stringify(entry)}\n`)
    } catch {
      // Diagnostics must never affect the turn.
    }
  }
  const settings = () => ({ ...cfg, strengthenMode: mode() })
  const on = () => {
    const value = cfg.enabled
    if (value !== null && typeof value === 'object' && typeof value.get === 'function') return value.get() !== false
    return value !== false
  }
  const chain = () => (Array.isArray(cfg.chain) && cfg.chain.length > 0 ? cfg.chain : DEFAULT_CHAIN)

  async function callModel(request, route, maxTokens, timeoutMs) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const chunks = []
      for await (const chunk of ctx.llm.stream({
        provider: route.provider,
        model: route.model,
        ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}),
        system: request.system,
        messages: [{ role: 'user', content: [{ type: 'text', text: request.user }] }],
        maxTokens,
        signal: controller.signal,
      })) {
        chunks.push(chunk)
      }
      const finish = chunks.find((chunk) => chunk?.type === 'finish')
      const failure = finish?.reason?.kind === 'error' ? finish.reason.failure : undefined
      return { text: collectText(chunks), failure }
    } catch (error) {
      return { text: '', failure: { message: error?.message ?? String(error) } }
    } finally {
      clearTimeout(timer)
    }
  }

  /** One pass. Any failure returns '' and the original message goes through. */
  async function strengthenText(text) {
    const request = buildStrengthenRequest(text, settings())
    for (const route of chain()) {
      for (const budget of [700, 1200]) {
        let attempt = await callModel(request, route, budget, cfg.strengthenTimeoutMs ?? 12000)
        if (attempt.failure && /reasoning effort/i.test(attempt.failure.message ?? '') && route.reasoningEffort) {
          attempt = await callModel(request, { ...route, reasoningEffort: undefined }, budget, cfg.strengthenTimeoutMs ?? 12000)
        }
        const cleaned = attempt.failure ? '' : cleanStrengthened(attempt.text, settings())
        const complete = cleaned !== '' && isCompleteTaskOrder(cleaned)
        trace({
          at: 'attempt',
          provider: route.provider,
          model: route.model,
          budget,
          failure: attempt.failure?.message ?? null,
          rawChars: String(attempt.text ?? '').length,
          cleanedChars: cleaned.length,
          complete,
        })
        if (attempt.failure) break
        if (complete) return cleaned
      }
    }
    return ''
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      if (!on() || cfg.strengthen === 'off') return decision
      if (decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
      const messages = decision.messages.slice()
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]
        if (message?.role !== 'user') continue
        const text = messageText(message)
        const gate = shouldStrengthen(text, settings())
        trace({ at: 'gate', on: on(), mode: mode(), gate, chars: text.length, head: text.slice(0, 40) })
        if (!gate) return decision
        const strengthened = await strengthenText(text)
        trace({ at: 'result', ok: strengthened !== '', chars: strengthened.length })
        if (strengthened === '') return decision
        messages[index] = withMessageText(message, composeMessage(text, strengthened))
        return { ...decision, messages }
      }
    } catch (error) {
      trace({ at: 'error', message: String(error?.message ?? error) })
      // The filter may never be the reason a message fails to send.
    }
    return decision
  })
}
