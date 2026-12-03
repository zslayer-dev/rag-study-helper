import { useEffect, useMemo, useRef, useState } from 'react'
import BombFinder from './BombFinder'
import CardMatch from './CardMatch'
import Taskbar from './Taskbar'
import MediaPlayer from './MediaPlayer'
import { loadDocs } from './lib/chunks'
import { UNITS, topicQuestion, unitOf } from './lib/curriculum'
import { embed, loadEmbedder, queryPrefix } from './lib/embedding'
import { judge, type Verdict } from './lib/judge'
import { listModels, streamChat, LlmError, SERVER_PRESETS, type LlmSettings, type ServerKind } from './lib/llm'
import { buildMessages, citedIds, easterEgg, isRefusal, offTopicReply } from './lib/prompt'
import { BM25, hybridSearch, WEAK_COSINE, type Doc, type Hit } from './lib/search'

interface Turn {
  id: number
  question: string
  stage: string // 진행 상황 문구. 끝나면 ''
  progress: number | null // 모델 내려받기 진행률(0~100)
  hits: Hit[]
  topCosine: number
  offTopic: boolean // 자료 밖 질문 → 모델 없이 고정 안내
  weak: boolean
  answer: string
  error: string | null
  stopped: boolean
  verdict: Verdict | null
  judgeError: string | null
  models?: string[] // 404일 때 서버에서 찾은 모델 이름들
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
  del: (k: string) => {
    try {
      localStorage.removeItem(k)
    } catch {
      /* 저장 불가 환경 */
    }
  },
}

type GameKey = 'bomb' | 'cards' | 'media'
const GAMES: Record<GameKey, { icon: string; label: string }> = {
  bomb: { icon: '💣', label: '지뢰찾기' },
  cards: { icon: '🃏', label: '카드 짝 맞추기' },
  media: { icon: '🎬', label: '미디어 플레이어' }, // 바탕화면·시작 메뉴·이스터에그로 열림
}

export default function App() {
  const [docs, setDocs] = useState<Doc[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  // 서버 종류마다 주소·모델을 따로 기억한다. 키는 메모리에만 두고 저장하지 않는다
  const loadServer = (kind: ServerKind): LlmSettings => ({
    kind,
    baseUrl: store.get(`${kind}.baseUrl`, SERVER_PRESETS[kind].baseUrl),
    model: store.get(`${kind}.model`, SERVER_PRESETS[kind].model),
    apiKey: '',
  })
  const [settings, setSettings] = useState<LlmSettings>(() =>
    // 'server' 키는 사용자가 직접 고를 때만 저장한다(예전 'kind' 키는 페이지를 열기만 해도 저장돼 기본값 변경을 막았다)
    loadServer(store.get('server', 'vllm') === 'ollama' ? 'ollama' : 'vllm'),
  )
  // 답변 검사(판정) 서버: 'same'이면 답변 서버, 아니면 그 종류에 기억해 둔 주소·모델을 쓴다
  const [judgeKind, setJudgeKind] = useState<'same' | ServerKind>(() => {
    const v = store.get('judgeKind', 'same')
    return v === 'ollama' || v === 'vllm' ? v : 'same'
  })
  const effectiveJudge = judgeKind === settings.kind ? 'same' : judgeKind
  const judgeSettings: LlmSettings = effectiveJudge === 'same' ? settings : loadServer(effectiveJudge)
  useEffect(() => store.set('judgeKind', judgeKind), [judgeKind])
  const [showSettings, setShowSettings] = useState(false)
  const [showAbout, setShowAbout] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  // 바탕화면 미니 게임 창: 열려 있는 게임(opened)과 맨 앞 창(front, null이면 학습 도우미)을 따로 둔다.
  // 학습 도우미를 앞으로 가져와도 게임은 닫지 않고 숨기기만 해서 하던 판이 남는다
  const [opened, setOpened] = useState<GameKey[]>([])
  const [front, setFront] = useState<GameKey | null>(null)
  const game = front
  const setGame = (g: GameKey | null) => {
    if (g) setOpened((o) => (o.includes(g) ? o : [...o, g]))
    setFront(g)
  }
  const closeGame = (g: GameKey) => {
    setOpened((o) => o.filter((x) => x !== g))
    setFront((f) => (f === g ? null : f))
  }
  const [off, setOff] = useState(false) // × → '시스템 종료' 화면. 다시 시작하면 대화는 비우고 진도는 남긴다
  const [hoverRef, setHoverRef] = useState<string | null>(null) // 마우스를 올린 각주(턴id-번호)
  // 각주·참고 문서를 누르면 띄우는 근거 자료 창. 원문은 사이트마다 iframe을 막아(17개 중 9개) 자료 요약을 보여 주고 원문은 버튼으로 연다
  const [source, setSource] = useState<{ doc: Doc; n: number } | null>(null)
  // 설정 대화 상자가 열려 있으면 주소가 바뀔 때마다 서버의 모델 목록을 불러온다
  const [serverModels, setServerModels] = useState<string[] | null>(null)
  useEffect(() => {
    if (!showSettings) return
    setServerModels(null)
    const c = new AbortController()
    const timer = setTimeout(() => listModels(settings, c.signal).then((m) => !c.signal.aborted && setServerModels(m)), 400)
    return () => {
      clearTimeout(timer)
      c.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSettings, settings.kind, settings.baseUrl, settings.apiKey])
  const [question, setQuestion] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [learned, setLearned] = useState<string[]>(() => {
    try {
      return JSON.parse(store.get('learned', '[]'))
    } catch {
      return []
    }
  })
  const [openUnits, setOpenUnits] = useState<number[]>(UNITS.map((u) => u.no))
  const [treeStatus, setTreeStatus] = useState('') // 탐색기에서 고른 항목 설명(상태 표시줄)
  const abortRef = useRef<AbortController | null>(null)
  const paneRef = useRef<HTMLDivElement | null>(null)
  const busy = turns.some((t) => t.stage)
  const current = turns.find((t) => t.stage)

  useEffect(() => {
    loadDocs().then(setDocs).catch((e: Error) => setLoadError(e.message))
  }, [])
  useEffect(() => {
    // 기본값과 같으면 지워 둔다: 과정 서버 주소가 바뀌어 기본값을 고치면 모두에게 바로 반영되게
    const p = SERVER_PRESETS[settings.kind]
    if (settings.baseUrl === p.baseUrl) store.del(`${settings.kind}.baseUrl`)
    else store.set(`${settings.kind}.baseUrl`, settings.baseUrl)
    if (settings.model === p.model) store.del(`${settings.kind}.model`)
    else store.set(`${settings.kind}.model`, settings.model)
  }, [settings.kind, settings.baseUrl, settings.model])
  useEffect(() => store.set('learned', JSON.stringify(learned)), [learned])

  // 새 내용이 생기면 결과 창 아래로 따라간다. 위로 올려 읽는 중이면 건드리지 않는다
  const last = turns.at(-1)
  useEffect(() => {
    const el = paneRef.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight
  }, [turns.length, last?.answer, last?.stage, last?.verdict])

  const bm25 = useMemo(() => new BM25(docs.map((d) => `${d.section} ${d.text}`)), [docs])
  const byId = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs])

  const patch = (id: number, p: Partial<Turn>) =>
    setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)))

  // s: 이번 실행에 쓸 답변 서버 설정 (모델을 바꾸고 바로 다시 시도할 때 최신 값을 넘긴다)
  async function run(q: string, reuse?: Turn, s: LlmSettings = settings) {
    const js = effectiveJudge === 'same' ? s : judgeSettings
    const id = reuse?.id ?? Date.now()
    if (!reuse) {
      setTurns((ts) => [
        ...ts,
        { id, question: q, stage: '시작하는 중...', progress: null, hits: [], topCosine: 0, weak: false, offTopic: false, answer: '', error: null, stopped: false, verdict: null, judgeError: null },
      ])
    } else {
      patch(id, { stage: '다시 시도하는 중...', answer: '', error: null, stopped: false, verdict: null, judgeError: null })
    }
    const controller = new AbortController()
    abortRef.current = controller
    let answer = ''
    // 이스터에그: 검색·모델 없이 바로 답한다
    const egg = easterEgg(q)
    if (egg) {
      patch(id, { answer: egg, stage: '', progress: null })
      setGame('media') // 미디어 플레이어 창을 띄워 바로 재생
      abortRef.current = null
      return
    }
    try {
      let hits: Hit[] = reuse?.hits ?? []
      let weak = reuse?.weak ?? false
      let offTopic = reuse?.offTopic ?? false
      if (!reuse || !hits.length) {
        patch(id, { stage: '임베딩 모델을 준비하는 중... (처음 한 번 약 200MB)' })
        await loadEmbedder((p) => {
          const info = p as { status?: string; progress?: number; file?: string }
          if (info.status === 'progress' && info.file?.endsWith('.onnx_data')) {
            patch(id, { stage: '임베딩 모델을 내려받는 중...', progress: Math.round(info.progress ?? 0) })
          }
        })
        patch(id, { stage: '자료를 찾는 중... (벡터 + BM25 → RRF)', progress: null })
        const [qv] = await embed([queryPrefix(q)])
        const r = hybridSearch(docs, bm25, q, qv)
        hits = r.hits
        weak = r.weak
        offTopic = r.offTopic
        patch(id, { hits, weak, offTopic, topCosine: r.topCosine })
      }
      // 과정과 무관한 질문은 모델을 부르지 않고 고정 안내로 답한다(작은 모델이 엉뚱한 출처를 다는 것을 막고, 늘 같은 답)
      if (offTopic) {
        patch(id, { answer: offTopicReply(q), stage: '', progress: null })
        return
      }
      patch(id, { stage: `자료 ${hits.length}개로 답변을 쓰는 중...` })
      for await (const piece of streamChat(s, buildMessages(q, hits, weak), controller.signal)) {
        answer += piece
        patch(id, { answer })
      }
      // 판정. 실패해도 이미 받은 답변은 그대로 둔다
      patch(id, { stage: '답변을 검사하는 중...' })
      let verdict: Verdict | null = null
      try {
        verdict = await judge(js, q, hits, answer, controller.signal)
        patch(id, { verdict })
      } catch (je) {
        if ((je as Error).name === 'AbortError') throw je
        patch(id, { judgeError: (je as Error).message })
      }
      // 거절이 아닌 답에서 인용된 개념은 '학습함'으로 표시
      if (!isRefusal(answer) && !verdict?.refusal && !weak) {
        const ids = citedIds(answer, hits)
        if (ids.length) setLearned((ls) => [...new Set([...ls, ...ids])])
      }
      patch(id, { stage: '' })
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        patch(id, { stage: '', progress: null, stopped: true })
      } else {
        const msg = e instanceof LlmError ? e.message : `오류: ${(e as Error).message}`
        patch(id, { stage: '', progress: null, error: msg })
        // 모델 이름이 틀렸으면(404) 서버에 실제로 있는 모델을 찾아 바꿀 수 있게 한다
        if (e instanceof LlmError && e.status === 404) {
          const models = await listModels(s)
          patch(id, { models: models.filter((m) => m !== s.model) })
        }
      }
    } finally {
      abortRef.current = null
    }
  }

  /** 각주·참고 문서 클릭: 평소엔 근거 자료 창, Ctrl/Shift/가운데 클릭은 브라우저 기본(원문 새 창)대로 둔다 */
  function openSource(e: React.MouseEvent, doc: Doc, n: number) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return
    e.preventDefault()
    setSource({ doc, n })
  }

  function shutDown() {
    abortRef.current?.abort()
    setShowSettings(false)
    setShowAbout(false)
    setShowHelp(false)
    setConfirmReset(false)
    setSource(null)
    setOpened([])
    setFront(null)
    setOff(true)
  }
  function restart() {
    setTurns([])
    setQuestion('')
    setOff(false)
  }

  function ask(q: string) {
    const text = q.trim()
    if (!text || busy || !docs.length) return
    setQuestion('')
    run(text)
  }

  const toggleUnit = (no: number) =>
    setOpenUnits((os) => (os.includes(no) ? os.filter((x) => x !== no) : [...os, no]))

  if (off) return <ShutdownScreen onRestart={restart} />

  return (
    <div className="desktop">
      {/* 바탕화면 아이콘: 한 번 누르면 선택, 두 번 누르면(또는 Enter) 실행 */}
      <div className="desk-icons">
        {(
          [
            ['bomb', '💣', '지뢰찾기'],
            ['cards', '🃏', '카드 짝 맞추기'],
            ['media', '🎬', '미디어 플레이어'],
          ] as const
        ).map(([g, glyph, label]) => (
          <button
            key={g}
            className="desk-icon"
            onDoubleClick={() => setGame(g)}
            onKeyDown={(e) => e.key === 'Enter' && setGame(g)}
            title="두 번 누르면 실행"
          >
            <span className="desk-glyph" aria-hidden>
              {glyph}
            </span>
            <span className="desk-label">{label}</span>
          </button>
        ))}
      </div>
      {opened.includes('bomb') && <BombFinder hidden={front !== 'bomb'} onClose={() => closeGame('bomb')} />}
      {opened.includes('media') && <MediaPlayer hidden={front !== 'media'} onClose={() => closeGame('media')} />}
      {opened.includes('cards') && (
        <CardMatch
          hidden={front !== 'cards'}
          onClose={() => closeGame('cards')}
          onLearned={(id) => setLearned((ls) => (ls.includes(id) ? ls : [...ls, id]))}
        />
      )}
      <Taskbar
        tasks={[
          { key: 'app', icon: '❓', label: '과정 학습 도우미', active: !game, onClick: () => setGame(null) },
          // 게임 버튼: 뒤에 있으면 앞으로, 이미 앞이면 최소화(학습 도우미가 앞으로)
          ...opened.map((g) => ({
            key: g,
            icon: GAMES[g].icon,
            label: GAMES[g].label,
            active: front === g,
            onClick: () => setFront(front === g ? null : g),
          })),
        ]}
        programs={[
          { icon: '❓', label: '과정 학습 도우미', onClick: () => setGame(null) },
          { icon: '💣', label: '지뢰찾기', onClick: () => setGame('bomb') },
          { icon: '🃏', label: '카드 짝 맞추기', onClick: () => setGame('cards') },
          { icon: '🎬', label: '미디어 플레이어', onClick: () => setGame('media') },
        ]}
        extras={[
          { icon: '⚙️', label: '서버 설정', onClick: () => setShowSettings(true) },
          { icon: '📖', label: '사용 방법', onClick: () => setShowHelp(true) },
        ]}
        onShutdown={shutDown}
      />
      <div className="window main-window">
        <div className="title-bar">
          <span className="title-text">
            <span className="title-icon" aria-hidden>
              ?
            </span>
            과정 학습 도우미 - [{settings.kind === 'vllm' ? 'vLLM' : 'Ollama'}: {settings.model}]
          </span>
          <span className="title-buttons">
            <button onClick={shutDown} aria-label="종료" title="종료">
              ×
            </button>
          </span>
        </div>

        <MenuBar
          menus={[
            {
              title: '파일',
              key: 'F',
              items: [
                { label: '새 질문', key: 'N', disabled: busy || turns.length === 0, onClick: () => setTurns([]) },
                'sep',
                { label: '지뢰찾기', key: 'M', onClick: () => setGame('bomb') },
                { label: '카드 짝 맞추기', key: 'C', onClick: () => setGame('cards') },
                'sep',
                { label: '끝내기', key: 'X', onClick: shutDown },
              ],
            },
            {
              title: '도구',
              key: 'T',
              items: [
                { label: '서버 설정...', key: 'S', onClick: () => setShowSettings(true) },
                'sep',
                { label: '학습 진도 초기화...', key: 'R', disabled: learned.length === 0, onClick: () => setConfirmReset(true) },
              ],
            },
            {
              title: '도움말',
              key: 'H',
              items: [
                { label: '사용 방법', key: 'H', onClick: () => setShowHelp(true) },
                'sep',
                { label: '과정 학습 도우미 정보', key: 'A', onClick: () => setShowAbout(true) },
              ],
            },
          ]}
        />

        <div className="body">
          <aside className="tree sunken">
            <ExplorerTree
              byId={byId}
              total={docs.length}
              openUnits={openUnits}
              onToggle={toggleUnit}
              learned={learned}
              busy={busy}
              onAsk={(d) => ask(topicQuestion(d.section))}
              onShowSource={(d) => setSource({ doc: d, n: 0 })}
              onStatus={setTreeStatus}
            />
            <div className="progress-box">
              <div>학습 진도 {learned.length}/{docs.length || 17}</div>
              <Blocks value={docs.length ? (learned.length / docs.length) * 100 : 0} />
            </div>
          </aside>

          <section className="content">
            <div className="pane sunken" ref={paneRef}>
              {loadError && <Dialog icon="✖" text={loadError} />}

              {turns.length === 0 && (
                <div className="welcome">
                  <div className="welcome-head">
                    <span className="big-icon" aria-hidden>
                      💡
                    </span>
                    <div>
                      <b>과정 학습 도우미에 오신 것을 환영합니다!</b>
                      <p>
                        왼쪽 탐색기에서 개념을 두 번 누르거나 아래 입력란에 질문을 입력하십시오. 오른쪽 버튼을 누르면 자료를 먼저 볼 수 있습니다. 답변은 공식 문서 {docs.length}개만
                        근거로 하며, 답변마다 참고 문서가 표시됩니다.
                      </p>
                    </div>
                  </div>
                  <fieldset>
                    <legend>오늘의 팁</legend>
                    BM25와 임베딩 검색은 무엇이 다를까요? 왼쪽 <b>2단원</b>을 열어 보십시오.
                  </fieldset>
                </div>
              )}

              {turns.map((t, n) => {
                // 거절이거나 근거가 약하면(유사도 기준 미만) 인용을 근거로 보이지 않는다
                const refused = isRefusal(t.answer) || !!t.verdict?.refusal || t.weak
                const cited = refused ? [] : citedIds(t.answer, t.hits)
                return (
                  <article key={t.id} className="entry">
                    <div className="entry-q">
                      <span className="entry-no">질문 {n + 1}</span>
                      {t.question}
                    </div>

                    {t.weak && !t.offTopic && (
                      <Dialog
                        icon="⚠"
                        text={`관련 자료를 찾기 어렵습니다. (가장 가까운 자료 유사도 ${t.topCosine.toFixed(3)}, 기준 ${WEAK_COSINE})`}
                      />
                    )}

                    {t.answer && (
                      <div className="entry-a">
                        {renderAnswer(t.answer, cited, t.hits, (n) => setHoverRef(n ? `${t.id}-${n}` : null), openSource)}
                        {t.stage && <span className="caret">_</span>}
                      </div>
                    )}

                    {t.stage && (
                      <div className="working">
                        <span className="hourglass" aria-hidden>
                          ⌛
                        </span>
                        {t.stage}
                        {t.progress !== null && <Blocks value={t.progress} />}
                      </div>
                    )}
                    {t.stopped && <div className="note">사용자가 작업을 취소했습니다.</div>}
                    {t.error && (
                      <Dialog icon="✖" text={t.error}>
                        {t.models?.map((m) => (
                          <button
                            key={m}
                            className="btn"
                            disabled={busy}
                            title="모델 설정을 이 이름으로 바꾸고 다시 시도합니다"
                            onClick={() => {
                              const next = { ...settings, model: m }
                              setSettings(next)
                              run(t.question, t, next)
                            }}
                          >
                            {m}(으)로 바꿔 다시 시도
                          </button>
                        ))}
                        <button className="btn" onClick={() => run(t.question, t)} disabled={busy}>
                          다시 시도(R)
                        </button>
                      </Dialog>
                    )}

                    {cited.length > 0 && (
                      <fieldset className="refs">
                        <legend>참고 문서</legend>
                        <ol>
                          {cited.map((cid, n) => {
                            const h = t.hits.find((x) => x.doc.id === cid)!
                            return (
                              <li key={cid} className={hoverRef === `${t.id}-${n + 1}` ? 'hot' : undefined}>
                                <a
                                  href={h.doc.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  title="근거 자료 보기 (Ctrl+클릭: 원문을 새 창으로)"
                                  onClick={(e) => openSource(e, h.doc, n + 1)}
                                >
                                  {h.doc.section}
                                </a>{' '}
                                <span className="dim">({new URL(h.doc.url).hostname})</span>
                              </li>
                            )
                          })}
                        </ol>
                      </fieldset>
                    )}

                    {t.verdict && (
                      <fieldset className="check">
                        <legend>답변 검사 결과 (검사 모델: {t.verdict.judgeModel})</legend>
                        <div className="check-row">
                          <Box ok={t.verdict.grounded} label="자료에 근거함" />
                          <Box ok={t.verdict.noHalluc} label="지어낸 내용 없음" />
                          {t.verdict.refusal ? (
                            <Box ok label="자료 밖 질문으로 답변 거절" />
                          ) : (
                            <Box ok={t.verdict.cited} label="출처 표시함" />
                          )}
                          <span className="score">
                            점수 <b>{t.verdict.score}</b>
                          </span>
                        </div>
                        <Blocks value={t.verdict.score} />
                        {t.verdict.badIds.length > 0 && <div className="note">없는 자료 번호 인용: {t.verdict.badIds.join(', ')}</div>}
                        {t.verdict.comment && <div className="dim">{t.verdict.comment}</div>}
                      </fieldset>
                    )}
                    {t.judgeError && <div className="note">검사 실패: {t.judgeError}</div>}

                    {t.hits.length > 0 && (
                      <details className="hits">
                        <summary>검색 기록 보기 ({t.hits.length}건)</summary>
                        <table>
                          <thead>
                            <tr>
                              <th>번호</th>
                              <th>자료</th>
                              <th>RRF</th>
                              <th>벡터</th>
                              <th>BM25</th>
                            </tr>
                          </thead>
                          <tbody>
                            {t.hits.map((h) => (
                              <tr key={h.doc.id}>
                                <td>{h.doc.id}</td>
                                <td>{h.doc.section}</td>
                                <td>{h.rrf.toFixed(4)}</td>
                                <td>
                                  {h.vectorRank ?? '-'}위 ({h.cosine.toFixed(3)})
                                </td>
                                <td>{h.bm25Rank ?? '-'}위</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </details>
                    )}
                  </article>
                )
              })}
            </div>

            <form
              className="ask"
              onSubmit={(e) => {
                e.preventDefault()
                ask(question)
              }}
            >
              <label htmlFor="q">질문(Q):</label>
              <input id="q" className="field" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="예: RAG가 뭐야?" />
              {busy ? (
                <button type="button" className="btn" onClick={() => abortRef.current?.abort()}>
                  취소
                </button>
              ) : (
                <button className="btn default" disabled={!question.trim() || !docs.length}>
                  확인
                </button>
              )}
            </form>
          </section>
        </div>

        <div className="status-bar">
          <span className="status-cell grow">{current ? current.stage : treeStatus || '준비'}</span>
          <span className="status-cell">자료 {docs.length}개</span>
          <span className="status-cell">{settings.baseUrl.replace(/^https?:\/\//, '')}</span>
        </div>
      </div>

      {showSettings && (
        <Modal title="서버 설정" onClose={() => setShowSettings(false)}>
          <fieldset className="kinds">
            <legend>서버 종류</legend>
            {(Object.keys(SERVER_PRESETS) as ServerKind[]).map((k) => (
              <label key={k} className="radio">
                <input
                  type="radio"
                  name="kind"
                  checked={settings.kind === k}
                  onChange={() => {
                    store.set('server', k)
                    setSettings({ ...loadServer(k), apiKey: settings.apiKey })
                  }}
                />
                {SERVER_PRESETS[k].label}
              </label>
            ))}
          </fieldset>
          <div className="form-grid">
            <label htmlFor="s-url">API 주소(/v1까지):</label>
            <input id="s-url" className="field" value={settings.baseUrl} onChange={(e) => setSettings({ ...settings, baseUrl: e.target.value })} />
            <label htmlFor="s-model">모델:</label>
            {serverModels && serverModels.length > 0 ? (
              <select id="s-model" className="field" value={settings.model} onChange={(e) => setSettings({ ...settings, model: e.target.value })}>
                {!serverModels.includes(settings.model) && <option value={settings.model}>{settings.model} (서버에 없음)</option>}
                {serverModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            ) : (
              <input id="s-model" className="field" value={settings.model} onChange={(e) => setSettings({ ...settings, model: e.target.value })} />
            )}
            <span />
            <span className="dim">
              {serverModels === null
                ? '서버에서 모델 목록을 찾는 중...'
                : serverModels.length
                  ? `서버에 있는 모델 ${serverModels.length}개 중에서 고르십시오.`
                  : '서버에 연결하지 못해 모델 목록을 불러오지 못했습니다. 이름을 직접 입력하십시오.'}
            </span>
            <label htmlFor="s-key">API 키:</label>
            <input
              id="s-key"
              className="field"
              type="password"
              autoComplete="off"
              value={settings.apiKey}
              onChange={(e) => setSettings({ ...settings, apiKey: e.target.value })}
            />
          </div>
          {settings.kind === 'vllm' ? (
            <p className="dim">
              vLLM: 기본값은 과정 실습 서버입니다. 직접 띄운 서버라면 실행 시 --reasoning-parser qwen3, --allowed-origins에 이
              페이지 주소를 넣고, ngrok 주소는 https://xxxx.ngrok-free.app/v1 처럼 /v1까지 입력합니다.
            </p>
          ) : (
            <OllamaTip />
          )}
          <fieldset className="kinds">
            <legend>답변 검사 서버</legend>
            <label className="radio">
              <input type="radio" name="judge" checked={effectiveJudge === 'same'} onChange={() => setJudgeKind('same')} />
              답변 서버와 같음
            </label>
            {(Object.keys(SERVER_PRESETS) as ServerKind[])
              .filter((k) => k !== settings.kind)
              .map((k) => (
                <label key={k} className="radio">
                  <input type="radio" name="judge" checked={judgeKind === k} onChange={() => setJudgeKind(k)} />
                  {SERVER_PRESETS[k].label}: {loadServer(k).model}
                </label>
              ))}
          </fieldset>
          <p className="dim">
            작은 모델이 자기 답을 검사하면 점수가 흔들리거나 후해집니다. 다른 서버의 더 큰 모델로 검사하는 것을 권장합니다.
            서버마다 주소와 모델을 따로 기억합니다. API 키는 저장되지 않습니다.
          </p>
          <div className="dialog-buttons">
            <button
              className="btn"
              onClick={() => setSettings({ ...settings, baseUrl: SERVER_PRESETS[settings.kind].baseUrl, model: SERVER_PRESETS[settings.kind].model })}
            >
              기본값(D)
            </button>
            <button className="btn default" onClick={() => setShowSettings(false)}>
              확인
            </button>
          </div>
        </Modal>
      )}

      {source && (
        <Modal title={source.n ? `근거 자료 [${source.n}] - ${source.doc.id}` : `자료 - ${source.doc.id}`} onClose={() => setSource(null)}>
          <div className="source-head">
            <span className="big-icon" aria-hidden>
              📄
            </span>
            <div>
              <b>{source.doc.section}</b>
              <div className="dim">
                {unitOf(source.doc.id) ? `${unitOf(source.doc.id)!.no}단원 ${unitOf(source.doc.id)!.title} · ` : ''}
                {new URL(source.doc.url).hostname}
              </div>
            </div>
          </div>
          <fieldset>
            <legend>자료 내용 (원문을 확인해 요약한 것)</legend>
            <div className="source-text sunken">{source.doc.text}</div>
          </fieldset>
          <p className="dim source-url">원문: {source.doc.url}</p>
          <div className="dialog-buttons">
            <button className="btn" onClick={() => window.open(source.doc.url, '_blank', 'noopener')}>
              원문 열기(O)
            </button>
            <button className="btn default" onClick={() => setSource(null)} autoFocus>
              닫기
            </button>
          </div>
        </Modal>
      )}

      {confirmReset && (
        <Modal title="학습 진도 초기화" onClose={() => setConfirmReset(false)}>
          <div className="confirm-body">
            <span className="q-icon" aria-hidden>
              ?
            </span>
            <p>
              학습한 개념 {learned.length}개의 기록을 모두 지우시겠습니까?
              <br />
              <span className="dim">대화 내용과 서버 설정은 그대로 남습니다.</span>
            </p>
          </div>
          <div className="dialog-buttons center">
            <button
              className="btn default"
              autoFocus
              onClick={() => {
                setLearned([])
                setConfirmReset(false)
              }}
            >
              예(<u>Y</u>)
            </button>
            <button className="btn" onClick={() => setConfirmReset(false)}>
              아니요(<u>N</u>)
            </button>
          </div>
          <KeyShortcuts
            map={{
              y: () => {
                setLearned([])
                setConfirmReset(false)
              },
              n: () => setConfirmReset(false),
            }}
          />
        </Modal>
      )}

      {showHelp && (
        <Modal title="사용 방법" onClose={() => setShowHelp(false)}>
          <fieldset>
            <legend>질문하기</legend>
            왼쪽 탐색기에서 개념을 두 번 누르거나(또는 Enter), 아래 질문(Q) 입력란에 직접 입력하고 [확인]을 누릅니다. 답변 중에는 [취소]로 멈출 수
            있습니다.
          </fieldset>
          <fieldset>
            <legend>근거 확인하기</legend>
            답변의 각주 [1]이나 참고 문서를 누르면 근거 자료 창이 열립니다. Ctrl+클릭하면 원문이 새 창으로 열립니다. 답변 검사
            결과는 다른 모델이 답변을 검사한 점수입니다.
          </fieldset>
          <fieldset>
            <legend>학습 진도</legend>
            답변에 인용된 개념은 왼쪽 목록에 ✅로 표시되고 진도 막대가 찹니다. 도구 → 학습 진도 초기화로 지울 수 있습니다.
          </fieldset>
          <fieldset>
            <legend>단축키</legend>
            Alt+F 파일 · Alt+T 도구 · Alt+H 도움말 · 메뉴가 열린 상태에서 밑줄 글자 · Esc 닫기
          </fieldset>
          <div className="dialog-buttons">
            <button className="btn default" onClick={() => setShowHelp(false)} autoFocus>
              확인
            </button>
          </div>
        </Modal>
      )}

      {showAbout && (
        <Modal title="과정 학습 도우미 정보" onClose={() => setShowAbout(false)}>
          <p>
            <b>과정 학습 도우미</b> 버전 1.0
          </p>
          <p>
            프롬프트 엔지니어링 과정 개념을 공식 문서 근거로 답하는 RAG 챗봇입니다. 질문은 브라우저에서 임베딩해 자료를
            찾고(벡터 + BM25 → RRF), 지정한 서버의 모델이 답변과 검사를 합니다.
          </p>
          <p className="dim">답변 검사는 같은 모델이 하므로 점수가 후할 수 있습니다.</p>
          <div className="dialog-buttons">
            <button className="btn default" onClick={() => setShowAbout(false)}>
              확인
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

/** 서버 설정의 Ollama 팁: 이 페이지 출처를 허용하는 사용자 환경 변수 명령(복사 버튼 포함) */
function OllamaTip() {
  const origin = typeof location !== 'undefined' ? location.origin : 'https://zslayer-dev.github.io'
  const origins = origin.startsWith('http://localhost') ? origin : `${origin},http://localhost:5173`
  const cmd = `[Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', '${origins}', 'User')`
  const [copied, setCopied] = useState(false)
  return (
    <fieldset className="tip">
      <legend>팁: 이 페이지에서 로컬 Ollama 쓰기</legend>
      <p className="dim">
        Ollama는 기본적으로 다른 사이트의 요청을 막습니다(403). 이 페이지 주소를 허용 목록에 넣어야 합니다.
      </p>
      <ol>
        <li>
          Windows PowerShell에서 실행:
          <div className="cmd-row">
            <code className="cmd sunken">{cmd}</code>
            <button
              className="btn small"
              onClick={() => {
                navigator.clipboard?.writeText(cmd).then(
                  () => {
                    setCopied(true)
                    setTimeout(() => setCopied(false), 1500)
                  },
                  () => setCopied(false),
                )
              }}
            >
              {copied ? '복사됨' : '복사(C)'}
            </button>
          </div>
        </li>
        <li>작업 표시줄 트레이의 Ollama 아이콘 → Quit, 그리고 Ollama를 다시 실행 (새로 켠 프로그램에만 적용됨)</li>
        <li>브라우저가 '로컬 네트워크 접근' 권한을 물으면 허용</li>
      </ol>
      <p className="dim">macOS: launchctl setenv OLLAMA_ORIGINS "{origins}" 후 Ollama 재시작</p>
    </fieldset>
  )
}

/** 98 탐색기식 트리. 한 번 누르면 선택, 두 번(또는 Enter) 누르면 연다.
 *  폴더: 펼치기/접기 · 개념: 질문하기. 오른쪽 버튼 메뉴, 화살표 키, 상태 표시줄 설명을 지원한다 */
function ExplorerTree(props: {
  byId: Map<string, Doc>
  total: number
  openUnits: number[]
  onToggle: (no: number) => void
  learned: string[]
  busy: boolean
  onAsk: (d: Doc) => void
  onShowSource: (d: Doc) => void
  onStatus: (text: string) => void
}) {
  const { byId, total, openUnits, onToggle, learned, busy, onAsk, onShowSource, onStatus } = props
  const [sel, setSel] = useState<string>('root') // 'root' | 'u1' | 'SH-004'
  const [ctx, setCtx] = useState<{ x: number; y: number; id: string } | null>(null)
  const boxRef = useRef<HTMLDivElement | null>(null)

  // 화면에 보이는 순서대로 펼친 목록(키보드 이동용)
  const rows: { key: string; level: number; unit?: (typeof UNITS)[number]; doc?: Doc; last: boolean; parentLast?: boolean }[] = [
    { key: 'root', level: 0, last: true },
  ]
  UNITS.forEach((u, ui) => {
    rows.push({ key: `u${u.no}`, level: 1, unit: u, last: ui === UNITS.length - 1 })
    if (openUnits.includes(u.no)) {
      u.ids.forEach((id, ii) => {
        const d = byId.get(id)
        if (d) rows.push({ key: id, level: 2, doc: d, last: ii === u.ids.length - 1, parentLast: ui === UNITS.length - 1 })
      })
    }
  })

  const describe = (key: string) => {
    const r = rows.find((x) => x.key === key)
    if (!r) return ''
    if (r.doc) return `${r.doc.id} ${r.doc.section} · ${new URL(r.doc.url).hostname}${learned.includes(r.doc.id) ? ' · 학습함' : ''} — 두 번 누르거나 Enter로 질문`
    if (r.unit) return `${r.unit.no}단원 ${r.unit.title} · 개념 ${r.unit.ids.length}개`
    return `과정 자료 · 개념 ${total}개`
  }
  const select = (key: string) => {
    setSel(key)
    onStatus(describe(key))
  }
  const activate = (key: string) => {
    const r = rows.find((x) => x.key === key)
    if (r?.unit) onToggle(r.unit.no)
    else if (r?.doc && !busy) onAsk(r.doc)
  }

  useEffect(() => {
    if (!ctx) return
    const close = () => setCtx(null)
    const d = byId.get(ctx.id)
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      if (!d || !['q', 'v', 'o', 'escape'].includes(k)) return
      e.preventDefault()
      setCtx(null)
      if (k === 'q' && !busy) onAsk(d)
      if (k === 'v') onShowSource(d)
      if (k === 'o') window.open(d.url, '_blank', 'noopener')
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [ctx, byId, busy, onAsk, onShowSource])

  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = rows.findIndex((r) => r.key === sel)
    const r = rows[i]
    if (e.key === 'ArrowDown' && i < rows.length - 1) select(rows[i + 1].key)
    else if (e.key === 'ArrowUp' && i > 0) select(rows[i - 1].key)
    else if (e.key === 'ArrowRight' && r?.unit && !openUnits.includes(r.unit.no)) onToggle(r.unit.no)
    else if (e.key === 'ArrowLeft') {
      if (r?.unit && openUnits.includes(r.unit.no)) onToggle(r.unit.no)
      else if (r?.doc) select(`u${UNITS.find((u) => u.ids.includes(r.doc!.id))!.no}`)
      else if (r?.unit) select('root')
    } else if (e.key === 'Enter') activate(sel)
    else if (e.key === 'Escape') setCtx(null)
    else return
    e.preventDefault()
  }

  const ctxDoc = ctx ? byId.get(ctx.id) : undefined
  return (
    <div
      className="explorer"
      ref={boxRef}
      tabIndex={0}
      role="tree"
      aria-label="과정 자료"
      onKeyDown={onKeyDown}
      onFocus={() => onStatus(describe(sel))}
    >
      {rows.map((r) => {
        const label = r.doc ? r.doc.section : r.unit ? `${r.unit.no}단원 ${r.unit.title}` : `과정 자료 (${total})`
        const icon = r.doc ? (learned.includes(r.doc.id) ? '✅' : '📄') : r.unit ? (openUnits.includes(r.unit.no) ? '📂' : '📁') : '💾'
        return (
          <div
            key={r.key}
            className={`row lv${r.level}${r.last ? ' last' : ''}${r.parentLast ? ' plast' : ''}${r.doc && busy ? ' dimmed' : ''}`}
            role="treeitem"
            aria-selected={sel === r.key}
            aria-expanded={r.unit ? openUnits.includes(r.unit.no) : undefined}
          >
            {r.unit && (
              <span
                className="pm"
                onMouseDown={(e) => {
                  e.preventDefault()
                  onToggle(r.unit!.no)
                }}
              >
                {openUnits.includes(r.unit.no) ? '−' : '+'}
              </span>
            )}
            <span
              className={`label${sel === r.key ? ' sel' : ''}`}
              onMouseDown={() => select(r.key)}
              onDoubleClick={() => activate(r.key)}
              onContextMenu={(e) => {
                e.preventDefault()
                select(r.key)
                if (r.doc) setCtx({ x: e.clientX, y: e.clientY, id: r.doc.id })
              }}
            >
              <span aria-hidden>{icon}</span> {label}
            </span>
          </div>
        )
      })}

      {ctx && ctxDoc && (
        <div className="menu-list window ctx-menu" style={{ left: ctx.x, top: ctx.y }} role="menu" onMouseDown={(e) => e.stopPropagation()}>
          <button
            className="menu-item"
            disabled={busy}
            onClick={() => {
              setCtx(null)
              onAsk(ctxDoc)
            }}
          >
            <b>
              질문하기(<u>Q</u>)
            </b>
          </button>
          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={() => {
              setCtx(null)
              onShowSource(ctxDoc)
            }}
          >
            자료 보기(<u>V</u>)
          </button>
          <button
            className="menu-item"
            onClick={() => {
              setCtx(null)
              window.open(ctxDoc.url, '_blank', 'noopener')
            }}
          >
            원문 열기(<u>O</u>)
          </button>
        </div>
      )}
    </div>
  )
}

type MenuItem = { label: string; key: string; onClick: () => void; disabled?: boolean } | 'sep'
interface Menu {
  title: string
  key: string // Alt+key로 연다
  items: MenuItem[]
}

/** 밑줄 글자 표시: "새 질문" + N → 새 질문(N) */
const Accel = ({ label, k }: { label: string; k: string }) => (
  <>
    {label}(<u>{k}</u>)
  </>
)

/** 98식 메뉴 막대. 누르면 펼쳐지고, 열린 상태에선 다른 메뉴 위로 마우스만 옮겨도 바뀐다.
 *  Alt+글자로 열고, 열린 메뉴에선 밑줄 글자·위아래 화살표·Enter·Esc가 된다 */
function MenuBar({ menus }: { menus: Menu[] }) {
  const [open, setOpen] = useState<number | null>(null)
  const [cursor, setCursor] = useState(-1)
  const barRef = useRef<HTMLDivElement | null>(null)

  const openAt = (i: number | null) => {
    setOpen(i)
    setCursor(-1)
  }
  const run = (it: MenuItem) => {
    if (it === 'sep' || it.disabled) return
    openAt(null)
    it.onClick()
  }

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) openAt(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey) {
        const i = menus.findIndex((m) => m.key.toLowerCase() === e.key.toLowerCase())
        if (i >= 0) {
          e.preventDefault()
          openAt(i)
        }
        return
      }
      if (open === null) return
      const items = menus[open].items
      const usable = items.map((it, i) => (it !== 'sep' && !it.disabled ? i : -1)).filter((i) => i >= 0)
      if (e.key === 'Escape') openAt(null)
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        openAt((open + (e.key === 'ArrowRight' ? 1 : menus.length - 1)) % menus.length)
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const pos = usable.indexOf(cursor)
        const next = e.key === 'ArrowDown' ? usable[(pos + 1) % usable.length] : usable[(pos - 1 + usable.length) % usable.length]
        setCursor(next ?? -1)
      } else if (e.key === 'Enter' && cursor >= 0) {
        e.preventDefault()
        run(items[cursor])
      } else {
        const it = items.find((x) => x !== 'sep' && x.key.toLowerCase() === e.key.toLowerCase())
        if (it) {
          e.preventDefault()
          run(it)
        }
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  })

  return (
    <div className="menu-bar" ref={barRef} role="menubar">
      {menus.map((m, i) => (
        <div key={m.title} className="menu">
          <button
            className={`menu-title${open === i ? ' open' : ''}`}
            onMouseDown={(e) => {
              e.preventDefault()
              openAt(open === i ? null : i)
            }}
            onMouseEnter={() => open !== null && open !== i && openAt(i)}
            aria-haspopup="menu"
            aria-expanded={open === i}
          >
            <Accel label={m.title} k={m.key} />
          </button>
          {open === i && (
            <div className="menu-list window" role="menu">
              {m.items.map((it, j) =>
                it === 'sep' ? (
                  <div key={j} className="menu-sep" role="separator" />
                ) : (
                  <button
                    key={it.label}
                    role="menuitem"
                    className={`menu-item${cursor === j ? ' active' : ''}`}
                    disabled={it.disabled}
                    onMouseEnter={() => setCursor(j)}
                    onClick={() => run(it)}
                  >
                    <Accel label={it.label.replace(/\.\.\.$/, '')} k={it.key} />
                    {it.label.endsWith('...') ? '...' : ''}
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}

/** 확인 창 등에서 글자 키로 버튼을 누르게 한다(예: Y/N) */
function KeyShortcuts({ map }: { map: Record<string, () => void> }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const f = map[e.key.toLowerCase()]
      if (f && !e.altKey && !e.ctrlKey) f()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  return null
}

/** × 버튼을 누르면 나오는 '시스템 종료' 화면. R이나 Enter로 다시 시작 */
function ShutdownScreen({ onRestart }: { onRestart: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'r' || e.key === 'R' || e.key === 'Enter') onRestart()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onRestart])
  return (
    <div className="shutdown">
      <div className="window shutdown-box" role="alertdialog" aria-label="시스템 종료">
        <div className="title-bar">
          <span className="title-text">시스템 종료</span>
          <span className="title-buttons">
            <button onClick={onRestart} aria-label="다시 시작">
              ×
            </button>
          </span>
        </div>
        <div className="shutdown-body">
          <span className="night-window" aria-hidden>
            <span className="moon" />
          </span>
          <p>이제 학습 도우미를 닫아도 안전합니다.</p>
        </div>
        <div className="dialog-buttons center">
          <button className="btn default" onClick={onRestart} autoFocus>
            다시 시작(<u>R</u>)
          </button>
        </div>
      </div>
    </div>
  )
}

/** 윈도우 98식 블록 진행 막대 */
function Blocks({ value }: { value: number }) {
  const n = Math.round((Math.max(0, Math.min(100, value)) / 100) * 20)
  return (
    <div className="blocks sunken" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      {Array.from({ length: n }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  )
}

function Box({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className="box">
      <span className={`checkbox ${ok ? 'on' : 'off'}`}>{ok ? '✓' : '✗'}</span>
      {label}
    </span>
  )
}

function Dialog({ icon, text, children }: { icon: string; text: string; children?: React.ReactNode }) {
  return (
    <div className="msg">
      <span className={`msg-icon ${icon === '⚠' ? 'warn' : 'err'}`}>{icon === '⚠' ? '!' : '×'}</span>
      <span className="msg-text">{text}</span>
      {children}
    </div>
  )
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-back" onClick={onClose}>
      <div className="window modal" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="title-bar">
          <span className="title-text">{title}</span>
          <span className="title-buttons">
            <button onClick={onClose} aria-label="닫기">
              ×
            </button>
          </span>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  )
}

/** 답변 속 [SH-001] 표기를 각주 번호 ¹ 로 바꾼다. 참고 문서 목록 순서와 같다. 근거가 아닌 번호는 지운다. */
/** 답변 속 [SH-001] 표기를 각주 번호로 바꾼다. 번호는 참고 문서 목록 순서와 같다.
 *  각주에 마우스를 올리면 출처 이름이 뜨고 목록의 해당 줄이 강조되며, 누르면 원문을 새 탭으로 연다.
 *  참고 문서로 보이지 않는 번호(거절·근거 약함)는 지우면 문장이 끊기므로 흐린 글씨로 남긴다. */
function renderAnswer(
  answer: string,
  cited: string[],
  hits: Hit[],
  onHover: (n: number | null) => void,
  onOpen: (e: React.MouseEvent, doc: Doc, n: number) => void,
) {
  const parts = answer.split(/(\[[^\]\n]*SH-\d{3}[^\]\n]*\])/g)
  return parts.map((p, i) => {
    if (!/^\[.*SH-\d{3}.*\]$/.test(p)) return linkify(p, i)
    const ids = [...p.matchAll(/SH-\d{3}/g)].map((m) => m[0])
    const nums = [...new Set(ids.map((id) => cited.indexOf(id) + 1).filter((x) => x > 0))]
    if (!nums.length) return <span key={i} className="dim">({ids.join(', ')})</span>
    return (
      <sup key={i} className="fn">
        {nums.map((n) => {
          const h = hits.find((x) => x.doc.id === cited[n - 1])!
          return (
            <a
              key={n}
              href={h.doc.url}
              target="_blank"
              rel="noreferrer"
              title={`${n}. ${h.doc.section} — ${new URL(h.doc.url).hostname} (누르면 근거 자료, Ctrl+클릭은 원문 새 창)`}
              onMouseEnter={() => onHover(n)}
              onMouseLeave={() => onHover(null)}
              onFocus={() => onHover(n)}
              onBlur={() => onHover(null)}
              onClick={(e) => onOpen(e, h.doc, n)}
            >
              [{n}]
            </a>
          )
        })}
      </sup>
    )
  })
}

/** 답변 글 속 https 주소를 새 창 링크로 바꾼다(이스터에그 등). 모델이 지어낸 주소일 수도 있으니 https만 허용 */
function linkify(text: string, key: number) {
  const parts = text.split(/(https:\/\/[^\s)]+)/g)
  if (parts.length === 1) return text
  return (
    <span key={`l${key}`}>
      {parts.map((p, j) =>
        /^https:\/\//.test(p) ? (
          <a key={j} href={p} target="_blank" rel="noreferrer">
            {p}
          </a>
        ) : (
          p
        ),
      )}
    </span>
  )
}
