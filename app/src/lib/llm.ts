// OpenAI 호환 /chat/completions 스트리밍 클라이언트 (vLLM, Ollama 등 공통).
import type { ChatMessage } from './prompt.ts'

export type ServerKind = 'ollama' | 'vllm'

export interface LlmSettings {
  kind: ServerKind
  baseUrl: string // '/v1'까지. 예: https://xxxx.ngrok-free.app/v1
  model: string
  apiKey: string // 메모리에만 둔다. 저장하지 않는다
}

/** 서버 종류별 기본값. 설정 화면에서 종류를 바꾸면 이 값으로 채운다 */
export const SERVER_PRESETS: Record<ServerKind, { label: string; baseUrl: string; model: string }> = {
  ollama: { label: 'Ollama (로컬)', baseUrl: 'http://localhost:11434/v1', model: 'qwen3.5:9b' },
  // 과정 실습용 vLLM 서버(Colab + ngrok). 세션이 끝나면 주소가 바뀌므로 그때는 설정에서 새 주소를 넣는다
  vllm: { label: 'vLLM (OpenAI 호환)', baseUrl: 'https://gaming-finlike-directive.ngrok-free.dev/v1', model: 'cyankiwi/Qwen3.5-4B-AWQ-4bit' },
}

/** 주소만 보고 종류를 짐작한다(실험 스크립트용). 11434 포트면 Ollama, 아니면 vLLM */
export const guessKind = (baseUrl: string): ServerKind => (/:11434\b/.test(baseUrl) ? 'ollama' : 'vllm')

/** Qwen3.5 생각 모드 끄기 (SH-011). 서버마다 받는 키가 다르다:
 *  - vLLM: chat_template_kwargs.enable_thinking=false (모델 카드). reasoning_effort는 low/medium/high만 받아 'none'은 거부될 수 있어 보내지 않는다
 *  - Ollama: chat_template_kwargs를 무시하므로 reasoning_effort:'none' (2026-12-03 Ollama 0.40.15에서 확인) */
export function thinkingOff(kind: ServerKind): Record<string, unknown> {
  return kind === 'ollama' ? { reasoning_effort: 'none' } : { chat_template_kwargs: { enable_thinking: false } }
}

/** 요청 헤더. ngrok 경고 우회 헤더는 ngrok 주소에만 붙인다:
 *  Ollama 등은 이 헤더를 CORS 허용 목록에 두지 않아 브라우저 사전 요청이 실패한다 (2026-12-03 확인) */
export function requestHeaders(s: LlmSettings): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(/ngrok/i.test(s.baseUrl) ? { 'ngrok-skip-browser-warning': '1' } : {}),
    ...(s.apiKey ? { Authorization: `Bearer ${s.apiKey}` } : {}),
  }
}

/** 서버에 올라간 모델 이름 목록 (/v1/models). 실패하면 빈 배열 */
export async function listModels(s: LlmSettings, signal?: AbortSignal): Promise<string[]> {
  try {
    const res = await fetch(`${s.baseUrl.replace(/\/+$/, '')}/models`, { headers: requestHeaders(s), signal })
    if (!res.ok) return []
    const j = (await res.json()) as { data?: { id?: string }[] }
    return (j.data ?? []).map((m) => m.id ?? '').filter(Boolean)
  } catch {
    return []
  }
}

export class LlmError extends Error {
  status: number | null
  constructor(status: number | null, message: string) {
    super(message)
    this.status = status
  }
}

function explain(status: number, body: string): string {
  let detail = body.slice(0, 300)
  try {
    const j = JSON.parse(body)
    detail = j?.error?.message ?? j?.message ?? j?.detail ?? detail
  } catch {
    /* 본문이 JSON이 아님 */
  }
  const hint =
    status === 401 ? 'API 키가 거부됐어요. 키를 확인해 주세요.'
    : status === 404 ? '주소(/v1까지) 또는 모델 이름을 확인해 주세요.'
    : status === 429 ? '요청 한도에 걸렸어요. 잠시 후 다시 시도해 주세요.'
    : status >= 500 ? '서버 오류예요. 잠시 후 다시 시도해 주세요.'
    : '요청이 거부됐어요.'
  return `HTTP ${status}: ${hint}${detail ? ` (서버 메시지: ${detail})` : ''}`
}

/** 답변 텍스트 조각을 차례로 돌려준다. 추론(reasoning) 조각은 화면에 내보내지 않는다. */
export async function* streamChat(
  s: LlmSettings,
  messages: ChatMessage[],
  signal: AbortSignal,
): AsyncGenerator<string> {
  let res: Response
  try {
    res = await fetch(`${s.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: requestHeaders(s),
      body: JSON.stringify({
        model: s.model,
        messages,
        stream: true,
        temperature: 0.7, // Qwen3.5 비생각 모드 권장값 (모델 카드)
        top_p: 0.8,
        ...thinkingOff(s.kind),
      }),
      signal,
    })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new LlmError(null, '서버에 연결하지 못했어요. 주소, 서버 실행 여부, CORS 허용 출처를 확인해 주세요.')
  }
  if (!res.ok) throw new LlmError(res.status, explain(res.status, await res.text()))
  if (!res.body) throw new LlmError(null, '응답 본문이 없어요.')

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buf += value
      const lines = buf.split('\n')
      buf = lines.pop()! // 마지막 줄은 아직 덜 왔을 수 있다
      for (const raw of lines) {
        const line = raw.trim()
        if (!line.startsWith('data:')) continue // 빈 줄, ':' 주석, event: 등
        const data = line.slice(5).trim()
        if (data === '[DONE]') return
        let json: { choices?: { delta?: { content?: string | null } }[] }
        try {
          json = JSON.parse(data)
        } catch {
          continue
        }
        // vLLM은 추론을 delta.reasoning에 따로 보낸다(SH-012). content만 쓴다.
        const piece = json.choices?.[0]?.delta?.content
        if (piece) yield piece
      }
    }
  } finally {
    reader.releaseLock()
  }
}
