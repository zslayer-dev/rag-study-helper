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
  const busy = turns.some((t) => t.stage)

  useEffect(() => {
    loadDocs().then(setDocs).catch((e: Error) => setLoadError(e.message))
  }, [])
  useEffect(() => {
    store.set('baseUrl', settings.baseUrl)
    store.set('model', settings.model)
  }, [settings.baseUrl, settings.model])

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
        patch(id, { stage: '① 임베딩 모델 준비 중… (처음 한 번 약 200MB 내려받기)' })
        await loadEmbedder((p) => {
          const info = p as { status?: string; progress?: number; file?: string }
          if (info.status === 'progress' && info.file?.endsWith('.onnx_data')) {
            patch(id, { stage: `① 임베딩 모델 내려받는 중… ${Math.round(info.progress ?? 0)}%` })
          }
        })
        patch(id, { stage: '② 질문 임베딩 → 벡터·BM25 검색 → RRF 결합 중…' })
        const [qv] = await embed([queryPrefix(q)])
        const r = hybridSearch(docs, bm25, q, qv)
        hits = r.hits
        weak = r.weak
        patch(id, { hits, weak, topCosine: r.topCosine })
      }
      patch(id, { stage: `③ 자료 ${hits.length}개로 답변 생성 중…` })
      for await (const piece of streamChat(settings, buildMessages(q, hits, weak), controller.signal)) {
        answer += piece
        patch(id, { answer })
      }
      // ④ 판정. 실패해도 이미 받은 답변은 그대로 둔다
      patch(id, { stage: '④ 답변 판정 중…' })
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

  function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    const q = question.trim()
    if (!q || busy || !docs.length) return
    setQuestion('')
    run(q)
  }

  return (
    <main className="container">
      <header className="top">
        <div>
          <h1>과정 학습 도우미</h1>
          <p className="muted">프롬프트 엔지니어링 과정 개념을 공식 문서 근거로 답해요 · 자료 {docs.length}개</p>
        </div>
        <button className="ghost" onClick={() => setShowSettings((v) => !v)}>
          서버 설정
        </button>
      </header>

      {showSettings && (
        <section className="settings">
          <label>
            API 주소 (/v1까지)
            <input value={settings.baseUrl} onChange={(e) => setSettings({ ...settings, baseUrl: e.target.value })} />
          </label>
          <label>
            모델
            <input value={settings.model} onChange={(e) => setSettings({ ...settings, model: e.target.value })} />
          </label>
          <label>
            API 키 (필요할 때만 · 저장하지 않음)
            <input
              type="password"
              autoComplete="off"
              value={settings.apiKey}
              onChange={(e) => setSettings({ ...settings, apiKey: e.target.value })}
            />
          </label>
        </section>
      )}

      {loadError && <div className="banner error">{loadError}</div>}

      <div className="turns">
        {turns.map((t) => {
          // 거절 답변의 인용은 근거가 아니므로 칩을 보이지 않는다(근거로 오해할 수 있음)
          // 정해진 거절 문구가 없어도 판정이 거절로 보면 숨긴다
          const cited = isRefusal(t.answer) || t.verdict?.refusal ? [] : citedIds(t.answer, t.hits)
          return (
            <article key={t.id} className="turn">
              <div className="q">{t.question}</div>
              {t.weak && (
                <div className="banner warn">
                  ⚠ 근거 약함: 가장 가까운 자료의 코사인 {t.topCosine.toFixed(3)} &lt; {WEAK_COSINE}
                </div>
              )}
              {t.answer && (
                <div className="a">
                  {t.answer}
                  {t.stage && <span className="cursor">▍</span>}
                </div>
              )}
              {t.stage && <div className="banner busy">{t.stage}</div>}
              {t.stopped && <div className="muted small">중지됨</div>}
              {t.error && (
                <div className="banner error">
                  {t.error}
                  <button className="retry" onClick={() => run(t.question, t)} disabled={busy}>
                    다시 시도
                  </button>
                </div>
              )}
              {cited.length > 0 && (
                <div className="chips">
                  {cited.map((cid) => {
                    const h = t.hits.find((x) => x.doc.id === cid)!
                    return (
                      <a key={cid} className="chip" href={h.doc.url} target="_blank" rel="noreferrer" title={h.doc.url}>
                        {cid} · {h.doc.section} ↗
                      </a>
                    )
                  })}
                </div>
              )}
              {t.verdict && (
                <div className={`badge ${t.verdict.score >= 80 ? 'good' : t.verdict.score >= 50 ? 'mid' : 'bad'}`}>
                  <strong>판정 {t.verdict.score}</strong>
                  <span>
                    근거 {t.verdict.grounded ? '✓' : '✗'} · 환각 없음 {t.verdict.noHalluc ? '✓' : '✗'} · 인용{' '}
                    {t.verdict.cited ? '✓' : '✗'}
                    {t.verdict.refusal && ' · 거절'}
                    {t.verdict.badIds.length > 0 && ` · 없는 ID ${t.verdict.badIds.join(', ')}`}
                  </span>
                  <span className="muted">{t.verdict.comment}</span>
                </div>
              )}
              {t.judgeError && <div className="muted small">판정 실패: {t.judgeError}</div>}
              {t.hits.length > 0 && (
                <details className="hits">
                  <summary>검색된 자료 {t.hits.length}개</summary>
                  <ol>
                    {t.hits.map((h) => (
                      <li key={h.doc.id}>
                        <code>{h.doc.id}</code> {h.doc.section} <span className="tag">RRF {h.rrf.toFixed(4)}</span>{' '}
                        <span className="tag">
                          벡터 {h.vectorRank ?? '–'}위 ({h.cosine.toFixed(3)})
                        </span>{' '}
                        <span className="tag">BM25 {h.bm25Rank ?? '–'}위</span>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
            </article>
          )
        })}
      </div>

      <form className="ask" onSubmit={onSubmit}>
        <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="예: BM25와 임베딩 검색은 뭐가 달라?" />
        {busy ? (
          <button type="button" onClick={() => abortRef.current?.abort()}>
            중지
          </button>
        ) : (
          <button disabled={!question.trim() || !docs.length}>질문</button>
        )}
      </form>
    </main>
  )
}
