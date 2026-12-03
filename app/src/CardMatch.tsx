// 바탕화면 미니 게임 '카드 짝 맞추기': 개념 이름 카드와 짧은 설명 카드를 짝짓는다.
// 17개 개념 중 8개를 골라 4×4(16장). 설명은 public/chunks.json 요약을 바탕으로 짧게 다시 쓴 것이다.
import { useEffect, useRef, useState } from 'react'

/** 개념 ID → [카드에 쓸 짧은 이름, 짧은 설명] */
export const PAIRS: Record<string, [string, string]> = {
  'SH-001': ['RAG', '검색한 문서를 근거로 답을 생성'],
  'SH-002': ['EmbeddingGemma', '문장을 768차원 벡터로'],
  'SH-003': ['임베딩 접두어', "질문엔 'task: search result | query:'"],
  'SH-004': ['BM25', '단어 빈도·문서 길이로 매기는 키워드 점수'],
  'SH-005': ['RRF', '순위로만 합치는 1/(k+r)'],
  'SH-006': ['SSE', "'data:' 줄과 빈 줄로 나뉘는 이벤트 스트림"],
  'SH-007': ['ReadableStream', 'getReader()로 응답을 조각씩 읽기'],
  'SH-008': ['AbortController', 'abort()로 진행 중인 요청 중단'],
  'SH-009': ['CORS', '다른 출처 요청을 서버 헤더로 허용'],
  'SH-010': ['Ollama', '기본 포트 11434의 로컬 서버'],
  'SH-011': ['생각 모드', '답 앞에 추론 블록을 먼저 만드는 기능'],
  'SH-012': ['reasoning parser', '추론과 최종 답을 다른 필드로 분리'],
  'SH-013': ['LLM-as-a-Judge', '강한 LLM이 답변을 채점'],
  'SH-014': ['충실도', '근거 있는 주장 수 ÷ 전체 주장 수'],
  'SH-015': ['프롬프트 인젝션', '입력·외부 콘텐츠에 숨은 지시 공격'],
  'SH-016': ['청크', '색인하려고 잘라 낸 문서 조각'],
  'SH-017': ['청크 기본값(OpenAI)', '800토큰 조각, 400토큰 겹침'],
}

interface Card {
  uid: number
  id: string // 짝 판별용 개념 ID
  kind: 'name' | 'desc'
  text: string
}

/** 난이도: 짝 수, 시작 미리 보기(ms) */
const LEVELS = {
  easy: { label: '쉬움', pairs: 4, preview: 3000 },
  normal: { label: '보통', pairs: 6, preview: 3000 },
  hard: { label: '어려움', pairs: 8, preview: 0 },
} as const
type Level = keyof typeof LEVELS
const MISS_MS = 1300

function deal(pairs: number): Card[] {
  const ids = Object.keys(PAIRS)
    .sort(() => Math.random() - 0.5)
    .slice(0, pairs)
  const cards: Card[] = ids.flatMap((id, i) => [
    { uid: i * 2, id, kind: 'name' as const, text: PAIRS[id][0] },
    { uid: i * 2 + 1, id, kind: 'desc' as const, text: PAIRS[id][1] },
  ])
  // Fisher–Yates 섞기
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[cards[i], cards[j]] = [cards[j], cards[i]]
  }
  return cards
}

export default function CardMatch({
  onClose,
  onLearned,
  hidden = false,
}: {
  onClose: () => void
  onLearned?: (id: string) => void
  hidden?: boolean // 다른 창이 앞에 있을 때: 화면에서 숨기되 게임 상태는 유지
}) {
  const [level, setLevel] = useState<Level>('easy')
  const pairCount = LEVELS[level].pairs
  const [cards, setCards] = useState<Card[]>(() => deal(LEVELS.easy.pairs))
  const [up, setUp] = useState<number[]>([]) // 지금 뒤집힌(짝 확인 전) 카드 uid
  const [done, setDone] = useState<string[]>([]) // 맞힌 개념 ID
  const [moves, setMoves] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const [miss, setMiss] = useState(false)
  const [peek, setPeek] = useState(true) // 시작 미리 보기 중
  const started = moves > 0 || up.length > 0
  const won = done.length === pairCount
  const wait = useRef<number | null>(null)

  // 시작할 때 잠깐 모든 카드를 보여 준다(쉬움·보통)
  useEffect(() => {
    const ms = LEVELS[level].preview
    if (!ms) {
      setPeek(false)
      return
    }
    setPeek(true)
    const t = window.setTimeout(() => setPeek(false), ms)
    return () => clearTimeout(t)
  }, [cards, level])

  useEffect(() => {
    if (!started || won) return
    const t = window.setInterval(() => setSeconds((s) => Math.min(999, s + 1)), 1000)
    return () => clearInterval(t)
  }, [started, won])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => !hidden && e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, hidden])
  // 틀린 카드 덮기 타이머는 창이 닫힐 때만 정리한다(숨길 때 지우면 카드가 펼쳐진 채 멈춘다)
  useEffect(
    () => () => {
      if (wait.current) clearTimeout(wait.current)
    },
    [],
  )

  const reset = (lv: Level = level) => {
    if (wait.current) clearTimeout(wait.current)
    setLevel(lv)
    setCards(deal(LEVELS[lv].pairs))
    setUp([])
    setDone([])
    setMoves(0)
    setSeconds(0)
    setMiss(false)
  }

  const flip = (c: Card) => {
    if (won || peek || miss || up.includes(c.uid) || done.includes(c.id)) return
    // 같은 종류(개념끼리·설명끼리)를 또 누르면 틀린 것으로 치지 않고 선택만 바꾼다
    if (up.length === 1) {
      const first = cards.find((x) => x.uid === up[0])!
      if (first.kind === c.kind) {
        setUp([c.uid])
        return
      }
    }
    const next = [...up, c.uid]
    setUp(next)
    if (next.length < 2) return
    setMoves((m) => m + 1)
    const [a, b] = next.map((uid) => cards.find((x) => x.uid === uid)!)
    if (a.id === b.id) {
      setDone((d) => [...d, a.id])
      setUp([])
      onLearned?.(a.id)
    } else {
      setMiss(true)
      wait.current = window.setTimeout(() => {
        setUp([])
        setMiss(false)
      }, MISS_MS)
    }
  }

  const pad3 = (n: number) => String(n).padStart(3, '0')
  return (
    <div className="game-back" onMouseDown={onClose} style={hidden ? { display: 'none' } : undefined}>
      <div className="window game" role="dialog" aria-label="카드 짝 맞추기" onMouseDown={(e) => e.stopPropagation()}>
        <div className="title-bar">
          <span className="title-text">🃏 카드 짝 맞추기</span>
          <span className="title-buttons">
            <button onClick={onClose} aria-label="닫기">
              ×
            </button>
          </span>
        </div>
        <div className="game-body">
          <div className="game-head sunken">
            <span className="led" title="뒤집은 횟수">
              {pad3(moves)}
            </span>
            <span className="match-left">
              짝 {done.length}/{pairCount}
            </span>
            <select className="field level" value={level} onChange={(e) => reset(e.target.value as Level)} aria-label="난이도">
              {(Object.keys(LEVELS) as Level[]).map((k) => (
                <option key={k} value={k}>
                  {LEVELS[k].label} ({LEVELS[k].pairs}쌍)
                </option>
              ))}
            </select>
            <button className="btn" onClick={() => reset()}>
              새 게임
            </button>
            <span className="led" title="걸린 시간(초)">
              {pad3(seconds)}
            </span>
          </div>
          <div className="cards">
            {cards.map((c) => {
              const shown = peek || up.includes(c.uid) || done.includes(c.id)
              return (
                <button
                  key={c.uid}
                  className={`card${shown ? ' face' : ''}${done.includes(c.id) ? ' matched' : ''}${miss && up.includes(c.uid) ? ' miss' : ''}${up.includes(c.uid) && !miss ? ' picked' : ''} ${c.kind}`}
                  onClick={() => flip(c)}
                  aria-label={shown ? c.text : c.kind === 'name' ? '뒤집힌 개념 카드' : '뒤집힌 설명 카드'}
                >
                  {shown ? (
                    <>
                      <span className="card-kind">{c.kind === 'name' ? '개념' : '설명'}</span>
                      <span className="card-text">{c.text}</span>
                    </>
                  ) : (
                    <span className="card-back" aria-hidden>
                      {c.kind === 'name' ? '개념' : '설명'}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
          <div className="game-foot">
            {won
              ? `완성! ${moves}번 만에 ${seconds}초. 맞힌 개념은 학습 진도에 반영됐어요.`
              : peek
                ? '잘 봐 두세요! 곧 카드가 뒤집힙니다.'
                : '남색 개념 카드 하나와 청록 설명 카드 하나를 골라 짝지으세요.'}
          </div>
        </div>
      </div>
    </div>
  )
}
