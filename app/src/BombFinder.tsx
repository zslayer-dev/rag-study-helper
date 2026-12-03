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

  const reveal = (i: number) => {
    if (state === 'won' || state === 'lost' || cells[i].flag || cells[i].open) return
    let board = cells
    if (state === 'ready') {
      board = plant(i)
      setState('playing')
    }
    if (board[i].bomb) {
      setBoom(i)
      setCells(board.map((c) => (c.bomb ? { ...c, open: true } : c)))
      setState('lost')
      return
    }
    const next = openFrom(board, i)
    setCells(next)
    if (next.filter((c) => !c.open).length === BOMBS) {
      setCells(next.map((c) => (c.bomb ? { ...c, flag: true } : c)))
      setState('won')
    }
  }

  const toggleFlag = (e: React.MouseEvent, i: number) => {
    e.preventDefault()
    if (state === 'won' || state === 'lost' || cells[i].open) return
    setCells(cells.map((c, k) => (k === i ? { ...c, flag: !c.flag } : c)))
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
            <button className="btn" onClick={reset}>
              새 게임
            </button>
            <span className="led" title="걸린 시간(초)">
              {pad3(seconds)}
            </span>
          </div>
          <div className="grid sunken" style={{ gridTemplateColumns: `repeat(${SIZE}, 22px)` }}>
            {cells.map((c, i) => (
              <button
                key={i}
                className={`cell${c.open ? ' open' : ''}${boom === i ? ' boom' : ''}`}
                onClick={() => reveal(i)}
                onContextMenu={(e) => toggleFlag(e, i)}
                aria-label={c.open ? (c.bomb ? '폭탄' : c.near ? String(c.near) : '빈칸') : c.flag ? '깃발' : '닫힌 칸'}
                style={c.open && !c.bomb && c.near ? { color: NUM_COLORS[c.near] } : undefined}
              >
                {c.open ? (c.bomb ? '💣' : c.near || '') : c.flag ? '🚩' : ''}
              </button>
            ))}
          </div>
          <div className="game-foot">
            {state === 'won'
              ? '성공! 모든 폭탄을 찾았습니다.'
              : state === 'lost'
                ? '펑! [새 게임]을 누르세요.'
                : '왼쪽 클릭: 열기 · 오른쪽 클릭: 깃발'}
          </div>
        </div>
      </div>
    </div>
  )
}
