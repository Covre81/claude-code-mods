import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Band, Suggestion } from '../types'

const band = atom({ plugin: 'next-prompts', key: 'band' } as const, { items: [], note: null } as Band)
const isEnabledRef = atom({ plugin: 'next-prompts', key: 'isEnabled' } as const, true)

/** Past this the context is where the money goes (jev-router telemetry, week to 2026-10-06). */
const CONTEXT_WARN_TOKENS = 200_000
const TRANSCRIPT_CHARS = 4_000
const MAX_COMMANDS = 120

/**
 * The model's answer is untrusted: cloud gemma wraps JSON in a markdown fence
 * and ignores `format`, and any model can invent a slash command. Anything
 * off-shape or naming a command this session doesn't have is dropped.
 */
export function parseSuggestions(raw: string, commands: ReadonlySet<string>): Suggestion[] {
  const json = raw.match(/\{[\s\S]*\}/)?.[0]
  if (!json) return []
  let list: unknown
  try {
    list = (JSON.parse(json) as { suggestions?: unknown }).suggestions
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  return list
    .filter((s): s is Suggestion => typeof s?.label === 'string' && typeof s?.text === 'string' && s.text.trim() !== '')
    // '!' runs a shell command and '#' saves memory in the prompt box: never draft those from a model.
    .filter(s => !/^[!#]/.test(s.text.trim()))
    .filter(s => {
      const cmd = s.text.trim().match(/^\/([\w:-]+)/)?.[1]
      return !cmd || commands.has(cmd)
    })
    .slice(0, 3)
    .map(s => ({ label: s.label.trim().slice(0, 40), text: s.text.trim() }))
}

function transcript(messages: { role: string; text: string }[]): string {
  let out = ''
  for (const m of [...messages].reverse()) {
    if (!m.text.trim()) continue
    const line = `${m.role.toUpperCase()}: ${m.text.trim()}\n`
    if (out.length + line.length > TRANSCRIPT_CHARS) break
    out = line + out
  }
  return out
}

// Credentials never leave the machine inside the transcript. Same patterns as universal-audit-log
// (mods load isolated, so they are copied, not imported).
const SECRETS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '•••'],
  [/(authorization\s*[:=]\s*)(bearer\s+|basic\s+)?\S+/gi, '$1$2•••'],
  [/\b(bearer)\s+[A-Za-z0-9._~+/-]{8,}=*/gi, '$1 •••'],
  [/\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abprs])[-_][A-Za-z0-9_-]{8,}/g, '•••'],
  [/AIza[\w-]{35}|AKIA[0-9A-Z]{16}|eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/g, '•••'],
  [/((?:api[_-]?key|access[_-]?token|token|secret|password|passwd|pwd)\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1•••'],
  [/(\b[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)=)\S+/g, '$1•••'],
  [/(--(?:token|password|api-key|secret)[= ])\S+/gi, '$1•••'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s@]+@/gi, '$1•••@'],
]
export const redact = (s: string) => SECRETS.reduce((t, [re, to]) => t.replace(re, to), s)

/** Defaults: the ZimaOS llama-server (P40, behind caddy's Bearer on :11434, OpenAI API) through the Vaio's loopback proxy
 *  127.0.0.1:11435 -> 100.70.211.18:11434 (ollama-proxy.socket, also forwarded into the ai-jail); the key lives in a 0600 file,
 *  never in config. The "ollama" names stay so existing userConfig keys keep working. */
const OLLAMA_URL = 'http://127.0.0.1:11435/inkling'
const OLLAMA_MODEL = 'inkling-2-mini'
const OLLAMA_KEY_FILE = '~/.config/next-prompts/ollama-key'
/** $.http.fetch cancels at 30s when timeoutMs is absent (two Inkling CPU runs died at 29.8s). Qwen4 on CPU with reasoning took 52-86s
 *  and max_tokens bounds it near 140s, so the ceiling is 150s; a second request queued behind it can still be cut. The engine refuses more than 10 min. */
const OLLAMA_MS = 150_000

export type Ollama = { url: string; model: string; keyFile: string }

async function expandHome($: EngineInterface, path: string): Promise<string> {
  if (!path.startsWith('~/')) return path
  const home = await $.env.get('HOME').catch(() => undefined)
  if (!home) throw new Error('HOME ausente para ' + path)
  return `${home.replace(/\/+$/, '')}/${path.slice(2)}`
}

/** Local model only: the transcript stays on our machines (Vaio -> Tailscale -> ZimaOS), never a third party. */
async function ollamaChat($: EngineInterface, o: Ollama, prompt: string): Promise<string> {
  const key = (await $.fs.read(await expandHome($, o.keyFile)).catch(() => {
    throw new Error(`sem chave em ${o.keyFile}`)
  })).trim()
  if (!key) throw new Error(`chave vazia em ${o.keyFile}`)
  const req = $.http.fetch(`${o.url.replace(/\/+$/, '')}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    // shortcut: max_tokens also pays for Inkling's reasoning; 1024 is unmeasured, tune it from the first real answers.
    body: JSON.stringify({
      model: o.model, messages: [{ role: 'user', content: prompt }], stream: false,
      response_format: { type: 'json_object' }, temperature: 0.4, max_tokens: 1024,
    }),
    timeoutMs: OLLAMA_MS,
  })
  const res = await Promise.race([req, $.clock.sleep(OLLAMA_MS).then(() => null)])
  if (!res) throw new Error(`sem resposta em ${OLLAMA_MS / 1000}s`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const answer = (JSON.parse(res.text) as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content
  if (typeof answer !== 'string' || !answer.trim()) throw new Error('resposta vazia')
  return answer
}

/** Rule-based items first, then the model's; `isCurrent` drops an answer a newer turn superseded. */
async function refresh($: EngineInterface, o: Ollama, isCurrent: () => boolean): Promise<void> {
  const rules: Suggestion[] = []
  const { context } = await $.session.usage()
  if ((context.tokens ?? 0) >= CONTEXT_WARN_TOKENS) {
    rules.push({ label: `/compact (ctx ${Math.round((context.tokens ?? 0) / 1000)}k)`, text: '/compact' })
  }

  const commands = (await $.command.list()).map(c => c.name)
  const known = new Set(commands)
  const prompt = `You suggest the user's NEXT prompt in a Claude Code session. Read the recent conversation and propose exactly 3 short next steps the user would plausibly want. Write every label and text in Brazilian Portuguese (pt-BR), never Spanish.
Each suggestion is either a natural-language prompt, or starts with one of these available commands: ${commands.slice(0, MAX_COMMANDS).map(c => `/${c}`).join(' ')}.
Never use a slash command that is not in that list. Be specific to this conversation, not generic.
Return ONLY JSON: {"suggestions":[{"label":"<=40 chars","text":"<full prompt to put in the input box>"}]} with EXACTLY 3 items.

Recent conversation:
${redact(transcript(await $.session.messages()))}`

  let items: Suggestion[] = []
  let note: string | null = null
  try {
    items = parseSuggestions(await ollamaChat($, o, prompt), known)
    if (items.length === 0) note = `ollama ${o.model}: sem sugestões válidas`
  } catch (err) {
    note = `ollama ${o.model}: ${(err as Error).message.slice(0, 120)}`
  }

  // A newer turn already started its own refresh: this answer is stale.
  if (!isCurrent()) return
  await update($, band, () => ({ items: [...rules, ...items].slice(0, 3), note, picked: [] }))
}

/** The first pick replaces the draft; later ones stack under it, one per line, never twice. */
async function pick($: EngineInterface, indexes: number[]): Promise<void> {
  const { items, picked = [] } = await read($, band)
  const fresh = indexes.filter(i => items[i] && !picked.includes(i))
  if (fresh.length === 0) return
  const text = fresh.map(i => items[i]!.text).join('\n')
  await $.prompt.fill(picked.length === 0 ? { text } : { text: `\n${text}`, mode: 'append' })
  await update($, band, b => ({ ...b, picked: [...picked, ...fresh] }))
}

export const register: Register = (on, options) => {
  const opt = (k: string, d: string) => String(options[k] ?? d).trim() || d
  const ollama: Ollama = { url: opt('ollamaUrl', OLLAMA_URL), model: opt('ollamaModel', OLLAMA_MODEL), keyFile: opt('ollamaKeyFile', OLLAMA_KEY_FILE) }
  let generation = 0

  on('session.start', async ($, e, next) => {
    const saved = await $.store.get('isEnabled').catch(() => undefined)
    await update($, isEnabledRef, () => (typeof saved === 'boolean' ? saved : isEnabledRef.initial))
    await $.command.register({
      name: 'next-prompts',
      description: 'Liga/desliga as sugestões de próximo passo acima do prompt.',
      argumentHint: 'on|off',
    })
    return next(e)
  })

  on('command.run', { command: 'next-prompts' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    if (arg !== 'on' && arg !== 'off') {
      const isEnabled = await read($, isEnabledRef)
      return { text: `next-prompts esta ${isEnabled ? 'ativado' : 'desativado'}. Uso: /next-prompts on · /next-prompts off` }
    }
    await update($, isEnabledRef, () => arg === 'on')
    await $.store.set('isEnabled', arg === 'on') // $.state is per session; the store survives a restart
    return { text: `next-prompts ${arg === 'on' ? 'ativado' : 'desativado'}.` }
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // Subagents end turns too; only the main conversation's next step matters.
    if (e.agentId || e.isAborted || !(await read($, isEnabledRef))) return result
    // Unawaited: the band fills in when the model answers, the turn never waits on it.
    const mine = ++generation
    void refresh($, ollama, () => mine === generation).catch(() => undefined)
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { items, note, picked = [] } = await read($, band)
    if (e.props.hasSurvey || e.props.isWorking || (items.length === 0 && !note) || !(await read($, isEnabledRef))) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    // Stack over whatever the plugins beneath draw (painel's weather), so load order never hides either.
    const below = await next(e)
    const mine = (
      <Box gap={1}>
        <Text dimColor>next:</Text>
        {items.map((s, i) => (
          <Button
            key={`s${i}`}
            label={`${i + 1} ${picked.includes(i) ? '✓ ' : ''}${s.label}`}
            hotkey={String(i + 1)}
            onPress={() => pick($, [i])}
          />
        ))}
        {items.length > 1 ? (
          <Button key="all" label="0 todas" hotkey="0" onPress={() => pick($, items.map((_, i) => i))} />
        ) : null}
        {note ? <Text dimColor>{note}</Text> : null}
      </Box>
    )
    return below.type === 'engine' ? mine : <Box flexDirection="column">{mine}{below}</Box>
  })
}
