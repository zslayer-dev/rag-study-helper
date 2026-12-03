// 98식 작업 표시줄: [시작] 메뉴, 열린 창 버튼, 시계. 바탕화면 아이콘이 숨는 좁은 화면에서도 프로그램을 열 수 있다.
import { useEffect, useRef, useState } from 'react'

export interface Task {
  key: string
  icon: string
  label: string
  active: boolean
  onClick: () => void
}
export interface StartItem {
  icon: string
  label: string
  key?: string // 밑줄 글자
  onClick: () => void
}

const clock = () =>
  new Date().toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' }) // 예: 오후 3:45

export default function Taskbar({ tasks, programs, extras, onShutdown }: {
  tasks: Task[]
  programs: StartItem[]
  extras: StartItem[]
  onShutdown: () => void
}) {
  const [open, setOpen] = useState(false)
  const [time, setTime] = useState(clock)
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const t = window.setInterval(() => setTime(clock()), 10_000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const run = (f: () => void) => {
    setOpen(false)
    f()
  }
  const Item = ({ it }: { it: StartItem }) => (
    <button className="start-item" role="menuitem" onClick={() => run(it.onClick)}>
      <span className="start-icon" aria-hidden>
        {it.icon}
      </span>
      {it.label}
    </button>
  )

  return (
    <div className="taskbar window" ref={ref}>
      <button className={`btn start-btn${open ? ' down' : ''}`} onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}>
        <span aria-hidden>🪟</span> <b>시작</b>
      </button>
      <span className="tb-sep" aria-hidden />
      <div className="tasks">
        {tasks.map((t) => (
          <button key={t.key} className={`btn task${t.active ? ' down' : ''}`} onClick={t.onClick} title={t.label}>
            <span aria-hidden>{t.icon}</span> {t.label}
          </button>
        ))}
      </div>
      <span className="tray" title={new Date().toLocaleDateString('ko-KR', { dateStyle: 'full' })}>
        {time}
      </span>

      {open && (
        <div className="start-menu window" role="menu">
          <div className="start-band" aria-hidden>
            <span>
              <b>학습</b>도우미 98
            </span>
          </div>
          <div className="start-items">
            <div className="start-group">프로그램</div>
            {programs.map((it) => (
              <Item key={it.label} it={it} />
            ))}
            <div className="menu-sep" />
            {extras.map((it) => (
              <Item key={it.label} it={it} />
            ))}
            <div className="menu-sep" />
            <Item it={{ icon: '⏻', label: '시스템 종료...', onClick: onShutdown }} />
          </div>
        </div>
      )}
    </div>
  )
}
