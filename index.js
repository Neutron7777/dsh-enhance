/**
 * Enhancer — the prompt rewriter, as its own plugin.
 *
 * It used to live inside the Evolution Engine. It does not belong there: EE is
 * about rules with evidence, this is a single filter in front of every message.
 * Keeping them together meant the public plugin shipped a personal rewriting
 * habit, and one broken render could take a whole turn down.
 */
import Schema from '@deepseek-ai/schemastery'

import { buildStrengthenRequest, cleanStrengthened, composeMessage, isCompleteTaskOrder, shouldStrengthen } from './src/strengthen.js'

const DEFAULT_CHAIN = [
  { provider: 'siliconflow', model: 'deepseek-ai/DeepSeek-V4.1-Flash', reasoningEffort: 'low' },
  { provider: 'deepseek-account', model: 'deepseek-flash' },
]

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
        if (attempt.failure) break
        const cleaned = cleanStrengthened(attempt.text, settings())
        if (cleaned !== '' && isCompleteTaskOrder(cleaned)) return cleaned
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
        if (!shouldStrengthen(text, settings())) return decision
        const strengthened = await strengthenText(text)
        if (strengthened === '') return decision
        messages[index] = withMessageText(message, composeMessage(text, strengthened))
        return { ...decision, messages }
      }
    } catch {
      // The filter may never be the reason a message fails to send.
    }
    return decision
  })
}
