import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

import { parseSuggestions } from './register'
declare const setTimeout: (fn: (v?: unknown) => void, ms: number) => unknown

const KNOWN = new Set(['compact', 'code-review'])

describe('parseSuggestions', () => {
  test('reads JSON inside a markdown fence, as cloud gemma sends it', () => {
    const raw = '```json\n{"suggestions":[{"label":"a","text":"faz x"},{"label":"b","text":"/compact"}]}\n```'
    expect(parseSuggestions(raw, KNOWN)).toEqual([
      { label: 'a', text: 'faz x' },
      { label: 'b', text: '/compact' },
    ])
  })

  test('drops invented commands, empty texts and off-shape items, keeps at most 3', () => {
    const raw = JSON.stringify({
      suggestions: [
        { label: 'fake', text: '/deploy-prod now' },
        { label: 'empty', text: '  ' },
        { label: 1, text: 'x' },
        { label: 'ok1', text: '/code-review desde main' },
        { label: 'ok2', text: 'roda os testes' },
        { label: 'ok3', text: 'commita' },
        { label: 'ok4', text: 'extra' },
      ],
    })
    expect(parseSuggestions(raw, KNOWN).map(s => s.label)).toEqual(['ok1', 'ok2', 'ok3'])
  })

  test('drops shell (!) and memory (#) prefixes: the box would run or save them', () => {
    const raw = '{"suggestions":[{"label":"x","text":"!rm -rf ~"},{"label":"y","text":"# regra nova"},{"label":"z","text":"segue"}]}'
    expect(parseSuggestions(raw, KNOWN)).toEqual([{ label: 'z', text: 'segue' }])
  })

  test('garbage gives nothing instead of throwing', () => {
    expect(parseSuggestions('not json', KNOWN)).toEqual([])
    expect(parseSuggestions('{"suggestions": 3}', KNOWN)).toEqual([])
  })
})

const ONE_SUGGESTION = '{"suggestions":[{"label":"segue","text":"continua"}]}'
const KEY = 'chave-local-123'
/** What llama-server answers on /v1/chat/completions: the model's text sits in `choices[0].message.content`. */
const OLLAMA = (content: string | null, status = 200, reasoning?: string) => ({
  status, ok: status < 400, headers: {},
  text: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content, reasoning_content: reasoning } }] }),
})

type Call = {
  url: string; method?: string; auth?: string
  body: { model?: string; stream?: boolean; response_format?: { type: string }; messages?: { role: string; content: string }[] }
}

/** A quiet session whose only model is the local Ollama; records each request. No process may run. */
function world(on: On, answer: () => unknown, messages = [{ role: 'user', text: 'oi', toolUses: [] }], key: string | null = KEY) {
  const calls: Call[] = []
  mock.clock(on) // the 150 s timeout sleeps on the mocked clock and never fires here
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1_000, window: 1_000_000, percent: 0 }, rateLimits: [], cost: null } }) as never)
  on('command.list', () => ({ value: [] }) as never)
  on('session.messages', () => ({ value: messages }) as never)
  on('process.run', () => {
    throw new Error('next-prompts must not run a process (agy is gone)')
  })
  on('fs.read', (_$, e) => {
    if (key === null) throw new Error('ENOENT')
    expect((e as { path: string }).path).toBe('/home/u/.config/next-prompts/ollama-key')
    return { value: `${key}\n` } as never
  })
  on('http.fetch', (_$, e) => {
    const { url, init } = e as { url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } }
    calls.push({ url, method: init?.method, auth: init?.headers?.authorization, body: JSON.parse(init?.body ?? '{}') })
    return { value: answer() } as never
  })
  on('turn.complete', () => ({ text: '' }))
  on('ui.render', ($, e) => {
    const { Box } = $.ui.resolve(e)
    return h(Box, {}) as never
  })
  return calls
}

async function band($: Parameters<Parameters<typeof test>[1]>[0], surface: 'terminal' | 'desktop' = 'terminal') {
  return $.ui.mount({ plugin: 'next-prompts', surface, component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false } as never })
}

const turn = async ($: Parameters<Parameters<typeof test>[1]>[0]) => {
  await $.turn.complete({ reason: 'answer', answer: 'feito', durationMs: 1, isAborted: false, turnId: 't1' })
  await new Promise(r => setTimeout(r, 50))
}

// Regressão (2026-11-26): o transcript ia para a Google pelo agy; agora só para o Ollama do ZimaOS, nunca agy.
test('asks the local Ollama (ZimaOS, via the loopback proxy) with the Bearer from the key file, never agy', async ($, on) => {
  mock.env(on, { HOME: '/home/u' })
  const calls = world(on, () => OLLAMA(ONE_SUGGESTION))
  await turn($)

  expect(calls.map(c => `${c.method} ${c.url}`)).toEqual(['POST http://127.0.0.1:11435/inkling/v1/chat/completions'])
  expect(calls[0]!.auth).toBe(`Bearer ${KEY}`)
  expect(calls[0]!.body).toMatchObject({ model: 'qwen4-35b-a3b-cpu', stream: false, response_format: { type: 'json_object' } })
  expect(calls[0]!.body.messages?.[0]?.content).toContain('USER: oi')
  // Regression: "the user's language" let the model answer in Spanish on the PC (2026-11-28).
  expect(calls[0]!.body.messages?.[0]?.content).toContain('Brazilian Portuguese (pt-BR)')
  expect((await (await band($)).findAll({ type: 'Button' })).length).toBe(1)
})

// Regressão (2026-12-13): duas sugestões do Inkling na CPU foram canceladas aos 29,8 s.
// $.http.fetch, sem timeoutMs, cancela aos 30 s. No Qwen4 na CPU, com raciocínio, o pedido levou 52–86 s;
// o max_tokens limita o pior caso a ~140 s, então o teto é 150 s.
test('asks the local model with a fetch timeout long enough for the measured CPU run', async ($, on) => {
  let timeoutMs: number | undefined
  mock.env(on, { HOME: '/home/u' })
  mock.clock(on)
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 1_000, window: 1_000_000, percent: 0 }, rateLimits: [], cost: null } }) as never)
  on('command.list', () => ({ value: [] }) as never)
  on('session.messages', () => ({ value: [{ role: 'user', text: 'oi', toolUses: [] }] }) as never)
  on('fs.read', () => ({ value: `${KEY}\n` }) as never)
  on('http.fetch', (_$, e) => {
    timeoutMs = (e as { init?: { timeoutMs?: number } }).init?.timeoutMs
    return { value: OLLAMA(ONE_SUGGESTION) } as never
  })
  on('turn.complete', () => ({ text: '' }))
  await turn($)

  expect(timeoutMs).toBe(150_000)
})

test('secrets in the transcript are redacted before the model sees them', async ($, on) => {
  mock.env(on, { HOME: '/home/u' })
  const calls = world(on, () => OLLAMA(ONE_SUGGESTION), [
    { role: 'user', text: 'usa OPENAI_API_KEY=•••• e Authorization: Bearer abc.def.ghi123', toolUses: [] },
  ])
  await turn($)

  expect(calls[0]!.body.messages?.[0]?.content).not.toContain('••••')
  expect(calls[0]!.body.messages?.[0]?.content).not.toContain('abc.def.ghi123')
  expect(calls[0]!.body.messages?.[0]?.content).toContain('OPENAI_API_KEY=')
})

// Regressão: a cópia da lista de segredos perdeu a regra de flags (--token x ia para o modelo).
test('secret flags in the transcript are redacted before the model sees them', async ($, on) => {
  mock.env(on, { HOME: '/home/u' })
  const calls = world(on, () => OLLAMA(ONE_SUGGESTION), [
    { role: 'user', text: 'roda gh auth login --token sekret123abc e cli --secret hunter2xyz', toolUses: [] },
  ])
  await turn($)

  expect(calls[0]!.body.messages?.[0]?.content).not.toContain('sekret123abc')
  expect(calls[0]!.body.messages?.[0]?.content).not.toContain('hunter2xyz')
})

test('an HTTP error or an empty answer leaves a note, not suggestions', async ($, on) => {
  mock.env(on, { HOME: '/home/u' })
  world(on, () => OLLAMA('', 401))
  await turn($)

  const ui = await band($)
  expect((await ui.findAll({ type: 'Button' })).length).toBe(0)
  expect((await ui.findAll({ type: 'Text', text: /ollama qwen4-35b-a3b-cpu: HTTP 401/ })).length).toBe(1)
})

// O modelo pensa antes de responder: se gastar max_tokens pensando, content vem null.
test('a reasoning-only answer (content null) leaves a note, not a crash', async ($, on) => {
  mock.env(on, { HOME: '/home/u' })
  world(on, () => OLLAMA(null, 200, 'pensando...'))
  await turn($)

  const ui = await band($)
  expect((await ui.findAll({ type: 'Button' })).length).toBe(0)
  expect((await ui.findAll({ type: 'Text', text: /ollama qwen4-35b-a3b-cpu: resposta vazia/ })).length).toBe(1)
})

test('without the key file it asks nothing and says why', async ($, on) => {
  mock.env(on, { HOME: '/home/u' })
  const calls = world(on, () => OLLAMA(ONE_SUGGESTION), undefined, null)
  await turn($)

  expect(calls).toEqual([])
  expect((await (await band($)).findAll({ type: 'Text', text: /sem chave em ~\/\.config\/next-prompts\/ollama-key/ })).length).toBe(1)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: after a turn the band offers the model's suggestions and a press drafts one`, async ($, on) => {
    const filled: string[] = []
    let asked = ''
    mock.env(on, { HOME: '/home/u' })
    on('fs.read', () => ({ value: KEY }) as never)
    mock.clock(on)
    on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 250_000, window: 1_000_000, percent: 25 }, rateLimits: [], cost: null } }) as never)
    on('command.list', () => ({ value: [{ name: 'compact', description: '', source: 'builtin' }] }) as never)
    on('session.messages', () => ({ value: [{ role: 'user', text: 'testa o router', toolUses: [] }] }) as never)
    on('http.fetch', (_$, e) => {
      asked = String(JSON.parse((e as { init?: { body?: string } }).init?.body ?? '{}').messages?.[0]?.content ?? '')
      return { value: OLLAMA('```json\n{"suggestions":[{"label":"testar","text":"roda o smoke test do router"},{"label":"fake","text":"/nope"}]}\n```') } as never
    })
    on('prompt.fill', (_$, e) => {
      const { text, mode } = e as { text: string; mode: string }
      filled.push(`${mode}:${text}`)
      return { isFilled: true } as never
    })
    on('turn.complete', () => ({ text: '' }))
    on('ui.render', ($, e) => {
      const { Box } = $.ui.resolve(e)
      return h(Box, {}) as never
    })

    // A subagent's turn must not spend a model call.
    await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: 't0', agentId: 'a1' })
    expect(asked).toBe('')
    await $.turn.complete({ reason: 'answer', answer: 'feito', durationMs: 1, isAborted: false, turnId: 't1' })
    await new Promise(r => setTimeout(r, 50))

    const ui = await band($, surface)
    // Context past 200k puts /compact first; the invented /nope was dropped; plus "todas".
    expect((await ui.findAll({ type: 'Button' })).length).toBe(3)
    expect(asked).toContain('testa o router')

    // First pick replaces the draft, the next stacks under it, "todas" adds nothing already there.
    await ui.press({ key: 's1' })
    await ui.press({ key: 's0' })
    await ui.press({ key: 'all' })
    expect(filled).toEqual(['replace:roda o smoke test do router', 'append:\n/compact'])
  })
}
