// 바탕화면 미니 게임 '폭탄 찾기': 9×9 판, 폭탄 10개. 첫 칸은 늘 안전하고, 빈칸은 주변을 연쇄로 연다.
// 왼쪽 클릭 열기, 오른쪽 클릭 깃발. 이 앱의 98 창 스타일로 직접 그린 단순한 판이다.
import { useEffect, useRef, useState } from 'react'

const SIZE = 9
const BOMBS = 10

interface Cell {
  bomb: boolean
  open: boolean
  flag: boolean
  near: number
}
type State = 'ready' | 'playing' | 'won' | 'lost'

const empty = (): Cell[] => Array.from({ length: SIZE * SIZE }, () => ({ bomb: false, open: false, flag: false, near: 0 }))
const around = (i: number) => {
  const r = Math.floor(i / SIZE)
  const c = i % SIZE
  const out: number[] = []
  for (let dr = -1; dr <= 1; dr++)
    for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr
      const cc = c + dc
      if ((dr || dc) && rr >= 0 && rr < SIZE && cc >= 0 && cc < SIZE) out.push(rr * SIZE + cc)
    }
  return out
}

/** 첫 칸(safe)과 그 주변에는 폭탄을 두지 않는다 */
function plant(safe: number): Cell[] {
  const cells = empty()
  const banned = new Set([safe, ...around(safe)])
  let placed = 0
  while (placed < BOMBS) {
    const i = Math.floor(Math.random() * cells.length)
    if (cells[i].bomb || banned.has(i)) continue
    cells[i].bomb = true
    placed++
  }
  cells.forEach((cell, i) => (cell.near = around(i).filter((j) => cells[j].bomb).length))
  return cells
}

/** i에서 시작해 숫자 없는 칸이면 주변까지 연다 */
function openFrom(cells: Cell[], i: number): Cell[] {
  const next = cells.map((c) => ({ ...c }))
  const stack = [i]
  while (stack.length) {
    const k = stack.pop()!
    const cell = next[k]
    if (cell.open || cell.flag) continue
    cell.open = true
    if (!cell.bomb && cell.near === 0) stack.push(...around(k))
  }
  return next
}

const NUM_COLORS = ['', '#0000c0', '#007000', '#c00000', '#000070', '#700000', '#007070', '#000', '#606060']

export default function BombFinder({ onClose }: { onClose: () => void }) {
  const [cells, setCells] = useState<Cell[]>(empty)
  const [state, setState] = useState<State>('ready')
  const [seconds, setSeconds] = useState(0)
  const [boom, setBoom] = useState<number | null>(null)
  const timer = useRef<number | null>(null)

  useEffect(() => {
    if (state !== 'playing') return
    timer.current = window.setInterval(() => setSeconds((s) => Math.min(999, s + 1)), 1000)
    return () => {
      if (timer.current) clearInterval(timer.current)
    }
  }, [state])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const reset = () => {
    setCells(empty())
    setState('ready')
    setSeconds(0)
    setBoom(null)
  }

  const over = state === 'won' || state === 'lost'

  /** 여러 칸을 한꺼번에 연다(한 칸 열기와 양쪽 클릭 공용). 폭탄이 있으면 진다 */
  const openMany = (idxs: number[]) => {
    let board = cells
    if (state === 'ready') {
      board = plant(idxs[0])
      setState('playing')
    }
    const targets = idxs.filter((i) => !board[i].open && !board[i].flag)
    if (!targets.length) return
    const hit = targets.find((i) => board[i].bomb)
    if (hit !== undefined) {
      setBoom(hit)
      setCells(board.map((c) => (c.bomb && !c.flag ? { ...c, open: true } : c)))
      setState('lost')
      return
    }
    let next = board
    for (const i of targets) next = openFrom(next, i)
    if (next.filter((c) => !c.open).length === BOMBS) {
      setCells(next.map((c) => (c.bomb ? { ...c, flag: true } : c)))
      setState('won')
    } else setCells(next)
  }

  const reveal = (i: number) => {
    if (over || cells[i].flag || cells[i].open) return
    openMany([i])
  }

  const toggleFlag = (i: number) => {
    if (over || cells[i].open || state === 'ready') return
    setCells(cells.map((c, k) => (k === i ? { ...c, flag: !c.flag } : c)))
  }

  /** 양쪽(또는 가운데) 클릭: 열린 숫자 칸 주변 깃발 수가 숫자와 같으면 나머지 주변을 연다 */
  const chord = (i: number) => {
    const c = cells[i]
    if (over || !c.open || !c.near) return
    const ns = around(i)
    if (ns.filter((j) => cells[j].flag).length !== c.near) return
    openMany(ns)
  }

  // 마우스 버튼 상태를 직접 추적한다(contextmenu는 브라우저·앱이 가로챌 수 있어 깃발이 안 꽂히는 경우가 있었다)
  const btn = useRef({ left: false, right: false, chord: false })
  const [press, setPress] = useState<number[]>([]) // 양쪽 클릭 중 눌려 보이는 칸
  const [flagMode, setFlagMode] = useState(false) // 오른쪽 클릭이 어려운 환경용

  useEffect(() => {
    const up = () => {
      btn.current = { left: false, right: false, chord: false }
      setPress([])
    }
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [])

  const onDown = (e: React.MouseEvent, i: number) => {
    e.preventDefault()
    const b = btn.current
    if (e.button === 0) b.left = true
    if (e.button === 2) b.right = true
    if (e.button === 1 || (b.left && b.right)) {
      b.chord = true
      setPress([i, ...around(i)].filter((j) => !cells[j].open && !cells[j].flag))
      return
    }
    if (e.button === 2) toggleFlag(i) // 98처럼 누르는 순간 깃발
  }

  const onUp = (e: React.MouseEvent, i: number) => {
    const b = btn.current
    if (b.chord) {
      chord(i)
      b.chord = false
      b.left = b.right = false
      setPress([])
      e.stopPropagation()
      return
    }
    if (e.button === 0 && b.left) {
      if (flagMode) toggleFlag(i)
      else reveal(i)
    }
  }

  const left = BOMBS - cells.filter((c) => c.flag).length
  const pad3 = (n: number) => String(Math.max(-99, n)).padStart(3, '0')

  return (
    <div className="game-back" onMouseDown={onClose}>
      <div className="window game" role="dialog" aria-label="폭탄 찾기" onMouseDown={(e) => e.stopPropagation()}>
        <div className="title-bar">
          <span className="title-text">💣 폭탄 찾기</span>
          <span className="title-buttons">
            <button onClick={onClose} aria-label="닫기">
              ×
            </button>
          </span>
        </div>
        <div className="game-body">
          <div className="game-head sunken">
            <span className="led" title="남은 폭탄">
              {pad3(left)}
            </span>
            <span className="game-btns">
              <button className="btn" onClick={reset}>
                새 게임
              </button>
              <button
                className={`btn${flagMode ? ' pressed' : ''}`}
                onClick={() => setFlagMode((v) => !v)}
                title="켜면 왼쪽 클릭으로 깃발을 꽂습니다"
                aria-pressed={flagMode}
              >
                🚩
              </button>
            </span>
            <span className="led" title="걸린 시간(초)">
              {pad3(seconds)}
            </span>
          </div>
          <div className="grid sunken" style={{ gridTemplateColumns: `repeat(${SIZE}, 22px)` }}>
            {cells.map((c, i) => (
              <button
                key={i}
                className={`cell${c.open ? ' open' : ''}${boom === i ? ' boom' : ''}${press.includes(i) ? ' pressing' : ''}`}
                onMouseDown={(e) => onDown(e, i)}
                onMouseUp={(e) => onUp(e, i)}
                onContextMenu={(e) => e.preventDefault()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    if (c.open) chord(i)
                    else reveal(i)
                  } else if (e.key === 'f' || e.key === 'F') toggleFlag(i)
                }}
                aria-label={c.open ? (c.bomb ? '폭탄' : c.near ? String(c.near) : '빈칸') : c.flag ? '깃발' : '닫힌 칸'}
                style={c.open && !c.bomb && c.near ? { color: NUM_COLORS[c.near] } : undefined}
              >
                {c.open
                  ? c.bomb
                    ? '💣'
                    : c.near || ''
                  : c.flag
                    ? state === 'lost' && !c.bomb
                      ? '❌' // 진 뒤에 잘못 꽂은 깃발 표시
                      : '🚩'
                    : ''}
              </button>
            ))}
          </div>
          <div className="game-foot">
            {state === 'won'
              ? '성공! 모든 폭탄을 찾았습니다.'
              : state === 'lost'
                ? '펑! [새 게임]을 누르세요.'
                : flagMode
                  ? '깃발 모드: 왼쪽 클릭으로 깃발 꽂기/빼기'
                  : '왼쪽: 열기 · 오른쪽: 깃발 · 숫자에 양쪽 같이: 주변 열기'}
          </div>
        </div>
      </div>
    </div>
  )
}
