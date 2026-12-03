import { useEffect, useMemo, useRef, useState } from 'react'
import { loadDocs } from './lib/chunks'
import { embed, loadEmbedder, queryPrefix } from './lib/embedding'
import { judge, type Verdict } from './lib/judge'
import { streamChat, LlmError, type LlmSettings } from './lib/llm'
import { buildMessages, citedIds, isRefusal } from './lib/prompt'
import { BM25, hybridSearch, WEAK_COSINE, type Doc, type Hit } from './lib/search'

interface Turn {
  id: number
  question: string
  stage: string // 진행 상황 문구. 끝나면 ''
  hits: Hit[]
  topCosine: number
  weak: boolean
  answer: string
  error: string | null
  stopped: boolean
  verdict: Verdict | null
  judgeError: string | null
}

const EXAMPLES = ['RAG가 뭐야?', 'BM25와 임베딩 검색은 뭐가 달라?', '청크란?', '프롬프트 인젝션을 어떻게 막아?']

const store = {
  get: (k: string, d: string) => {
    try {
      return localStorage.getItem(k) ?? d
    } catch {
      return d
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v)
    } catch {
      /* 저장 불가 환경 */
    }
  },
}

export default function App() {
  const [docs, setDocs] = useState<Doc[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [settings, setSettings] = useState<LlmSettings>({
    baseUrl: store.get('baseUrl', 'http://localhost:11434/v1'),
    model: store.get('model', 'qwen3.5:4b'),
    apiKey: '', // 키는 메모리에만 두고 저장하지 않는다
  })
  const [showSettings, setShowSettings] = useState(false)
  const [question, setQuestion] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const abortRef = useRef<AbortController | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const busy = turns.some((t) => t.stage)

  useEffect(() => {
    loadDocs().then(setDocs).catch((e: Error) => setLoadError(e.message))
  }, [])
  useEffect(() => {
    store.set('baseUrl', settings.baseUrl)
    store.set('model', settings.model)
  }, [settings.baseUrl, settings.model])

  // 새 질문·답변이 생기면 아래로 따라간다. 사용자가 위로 올려 읽는 중이면 건드리지 않는다
  const last = turns.at(-1)
  useEffect(() => {
    const nearBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 160
    if (nearBottom) endRef.current?.scrollIntoView({ block: 'end' })
  }, [turns.length, last?.answer, last?.stage, last?.verdict])

  const bm25 = useMemo(() => new BM25(docs.map((d) => `${d.section} ${d.text}`)), [docs])

  const patch = (id: number, p: Partial<Turn>) =>
    setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)))

  async function run(q: string, reuse?: Turn) {
    const id = reuse?.id ?? Date.now()
    if (!reuse) {
      setTurns((ts) => [
        ...ts,
        { id, question: q, stage: '시작', hits: [], topCosine: 0, weak: false, answer: '', error: null, stopped: false, verdict: null, judgeError: null },
      ])
    } else {
      patch(id, { stage: '다시 시도 중…', answer: '', error: null, stopped: false, verdict: null, judgeError: null })
    }
    const controller = new AbortController()
    abortRef.current = controller
    let answer = ''
    try {
      let hits: Hit[] = reuse?.hits ?? []
      let weak = reuse?.weak ?? false
      if (!reuse || !hits.length) {
        patch(id, { stage: '임베딩 모델 준비 중… (처음 한 번 약 200MB 내려받기)' })
        await loadEmbedder((p) => {
          const info = p as { status?: string; progress?: number; file?: string }
          if (info.status === 'progress' && info.file?.endsWith('.onnx_data')) {
            patch(id, { stage: `임베딩 모델 내려받는 중… ${Math.round(info.progress ?? 0)}%` })
          }
        })
        patch(id, { stage: '자료 검색 중… (벡터 + BM25 → RRF)' })
        const [qv] = await embed([queryPrefix(q)])
        const r = hybridSearch(docs, bm25, q, qv)
        hits = r.hits
        weak = r.weak
        patch(id, { hits, weak, topCosine: r.topCosine })
      }
      patch(id, { stage: `자료 ${hits.length}개로 답변 작성 중…` })
      for await (const piece of streamChat(settings, buildMessages(q, hits, weak), controller.signal)) {
        answer += piece
        patch(id, { answer })
      }
      // 판정. 실패해도 이미 받은 답변은 그대로 둔다
      patch(id, { stage: '답변 판정 중…' })
      try {
        patch(id, { verdict: await judge(settings, q, hits, answer, controller.signal) })
      } catch (je) {
        if ((je as Error).name === 'AbortError') throw je
        patch(id, { judgeError: (je as Error).message })
      }
      patch(id, { stage: '' })
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        patch(id, { stage: '', stopped: true })
      } else {
        const msg = e instanceof LlmError ? e.message : `오류: ${(e as Error).message}`
        patch(id, { stage: '', error: msg })
      }
    } finally {
      abortRef.current = null
    }
  }

  function ask(q: string) {
    const text = q.trim()
    if (!text || busy || !docs.length) return
    setQuestion('')
    run(text)
  }

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <h1>과정 학습 도우미</h1>
          <p className="status">
            <span className="dot" style={busy ? { background: 'var(--accent)' } : undefined} />
            {settings.model} · 자료 {docs.length}개
          </p>
        </div>
        <button className="ghost" onClick={() => setShowSettings((v) => !v)} aria-expanded={showSettings}>
          {showSettings ? '닫기' : '서버 설정'}
        </button>
      </header>

      {showSettings && (
        <section className="settings">
          <label className="wide">
            API 주소 (/v1까지)
            <input value={settings.baseUrl} onChange={(e) => setSettings({ ...settings, baseUrl: e.target.value })} />
          </label>
          <label>
            모델
            <input value={settings.model} onChange={(e) => setSettings({ ...settings, model: e.target.value })} />
          </label>
          <label>
            API 키 (필요할 때만)
            <input
              type="password"
              autoComplete="off"
              value={settings.apiKey}
              onChange={(e) => setSettings({ ...settings, apiKey: e.target.value })}
            />
          </label>
          <p className="hint">주소와 모델은 이 브라우저에 저장되고, API 키는 저장하지 않아요. 로컬 Ollama: http://localhost:11434/v1</p>
        </section>
      )}

      {loadError && (
        <div className="banner error" style={{ marginTop: 12 }}>
          {loadError}
        </div>
      )}

      <main className="turns">
        {turns.length === 0 && (
          <section className="empty">
            <h2>무엇이 궁금하세요?</h2>
            <p>
              RAG, 임베딩, 검색, 스트리밍, LLM 판정, 프롬프트 인젝션 같은 과정 개념을 공식 문서 {docs.length}개를 근거로
              답해요. 답에는 출처가 붙어요.
            </p>
            <div className="examples">
              {EXAMPLES.map((ex) => (
                <button key={ex} onClick={() => ask(ex)} disabled={!docs.length}>
                  {ex}
                </button>
              ))}
            </div>
          </section>
        )}

        {turns.map((t) => {
          // 거절 답변의 인용은 근거가 아니므로 출처를 보이지 않는다(정해진 문구가 없어도 판정이 거절이면 숨김)
          const refused = isRefusal(t.answer) || !!t.verdict?.refusal
          const cited = refused ? [] : citedIds(t.answer, t.hits)
          return (
            <article key={t.id} className="turn">
              <div className="q">{t.question}</div>
              {t.weak && (
                <div className="banner warn">
                  ⚠ 근거 약함 · 가장 가까운 자료와의 유사도 {t.topCosine.toFixed(3)} (기준 {WEAK_COSINE})
                </div>
              )}
              {t.answer && (
                <div className="a">
                  {renderAnswer(t.answer, t.hits, refused)}
                  {t.stage && <span className="cursor">▍</span>}
                </div>
              )}
              {t.stage && (
                <div className="progress">
                  <span className="spinner" />
                  {t.stage}
                </div>
              )}
              {t.stopped && <div className="small">중지됨</div>}
              {t.error && (
                <div className="banner error">
                  {t.error}
                  <button className="retry" onClick={() => run(t.question, t)} disabled={busy}>
                    다시 시도
                  </button>
                </div>
              )}
              {cited.length > 0 && (
                <div className="sources">
                  <span>출처</span>
                  {cited.map((cid) => {
                    const h = t.hits.find((x) => x.doc.id === cid)!
                    return (
                      <a key={cid} className="chip" href={h.doc.url} target="_blank" rel="noreferrer" title={h.doc.url}>
                        <b>{cid}</b>
                        {h.doc.section} ↗
                      </a>
                    )
                  })}
                </div>
              )}
              {t.verdict && (
                <div className={`badge ${t.verdict.score >= 80 ? 'good' : t.verdict.score >= 50 ? 'mid' : 'bad'}`}>
                  <div className="row">
                    <strong>판정 {t.verdict.score}</strong>
                    <Check ok={t.verdict.grounded} label="근거" />
                    <Check ok={t.verdict.noHalluc} label="환각 없음" />
                    {t.verdict.refusal ? <span>거절</span> : <Check ok={t.verdict.cited} label="인용" />}
                    {t.verdict.badIds.length > 0 && <span className="no">없는 ID {t.verdict.badIds.join(', ')}</span>}
                  </div>
                  {t.verdict.comment && <span className="comment">{t.verdict.comment}</span>}
                </div>
              )}
              {t.judgeError && <div className="small">판정 실패: {t.judgeError}</div>}
              {t.hits.length > 0 && (
                <details className="hits">
                  <summary>검색된 자료 {t.hits.length}개 보기</summary>
                  <ol>
                    {t.hits.map((h) => (
                      <li key={h.doc.id}>
                        <a href={h.doc.url} target="_blank" rel="noreferrer">
                          <code>{h.doc.id}</code> {h.doc.section}
                        </a>
                        <span className="tags">
                          <span className="tag">RRF {h.rrf.toFixed(4)}</span>
                          <span className="tag">
                            벡터 {h.vectorRank ?? '–'}위 · {h.cosine.toFixed(3)}
                          </span>
                          <span className="tag">BM25 {h.bm25Rank ?? '–'}위</span>
                        </span>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </article>
          )
        })}
        <div ref={endRef} />
      </main>

      <div className="ask">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            ask(question)
          }}
        >
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="과정 개념을 물어보세요"
            aria-label="질문"
          />
          {busy ? (
            <button type="button" className="stop" onClick={() => abortRef.current?.abort()}>
              중지
            </button>
          ) : (
            <button disabled={!question.trim() || !docs.length}>질문</button>
          )}
        </form>
        <p className="foot">검색된 자료만 근거로 답해요. 판정은 같은 모델이 매겨 후할 수 있어요.</p>
      </div>
    </div>
  )
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span>
      {label} <span className={ok ? 'ok' : 'no'}>{ok ? '✓' : '✗'}</span>
    </span>
  )
}

/** 답변 속 [SH-001] 표기를 출처 링크 배지로 바꾼다. 검색 결과에 없거나 거절 답변이면 링크 없이 흐리게 둔다. */
function renderAnswer(answer: string, hits: Hit[], plain: boolean) {
  // [SH-001], [SH-001, SH-002], [SH-001 | 섹션] 같은 괄호 묶음을 통째로 찾는다
  const parts = answer.split(/(\[[^\]\n]*SH-\d{3}[^\]\n]*\])/g)
  return parts.map((p, i) => {
    if (!/^\[.*SH-\d{3}.*\]$/.test(p)) return p
    const ids = [...p.matchAll(/SH-\d{3}/g)].map((m) => m[0])
    return ids.map((id, j) => {
      const h = hits.find((x) => x.doc.id === id)
      if (!h || plain) {
        return (
          <span key={`${i}-${j}`} className="cite plain">
            {id}
          </span>
        )
      }
      return (
        <a key={`${i}-${j}`} className="cite" href={h.doc.url} target="_blank" rel="noreferrer" title={`${h.doc.section} · ${h.doc.url}`}>
          {id}
        </a>
      )
    })
  })
}
