// 이스터에그용 98식 '미디어 플레이어' 창: YouTube 영상을 창 안에 넣어 바로 재생한다.
// youtube-nocookie 임베드를 쓰고, 질문 버튼을 누른 직후 열리므로 브라우저가 소리 있는 자동 재생을 허용하는 경우가 많다.
import { useEffect } from 'react'

export const SKY_VIDEO_ID = 'cGu8Zzht1oY'
export const SKY_VIDEO_START = 150 // 2분 30초

export default function MediaPlayer({ onClose, hidden = false }: { onClose: () => void; hidden?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => !hidden && e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, hidden])

  const src = `https://www.youtube-nocookie.com/embed/${SKY_VIDEO_ID}?start=${SKY_VIDEO_START}&autoplay=1&rel=0`
  const watch = `https://www.youtube.com/watch?v=${SKY_VIDEO_ID}&t=${SKY_VIDEO_START}s`

  return (
    <div className="game-back" onMouseDown={onClose} style={hidden ? { display: 'none' } : undefined}>
      <div className="window game media" role="dialog" aria-label="미디어 플레이어" onMouseDown={(e) => e.stopPropagation()}>
        <div className="title-bar">
          <span className="title-text">🎬 미디어 플레이어 - 하늘은 왜 파란가.avi</span>
          <span className="title-buttons">
            <button onClick={onClose} aria-label="닫기">
              ×
            </button>
          </span>
        </div>
        <div className="media-menu">
          파일(<u>F</u>) 보기(<u>V</u>) 재생(<u>P</u>) 도움말(<u>H</u>)
        </div>
        <div className="media-screen sunken">
          <iframe
            src={src}
            title="하늘은 왜 파란가"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        </div>
        <div className="media-bar">
          <span className="media-status sunken">▶ 재생 중</span>
          <a className="btn" href={watch} target="_blank" rel="noreferrer">
            YouTube에서 열기
          </a>
          <button className="btn" onClick={onClose}>
            ■ 정지
          </button>
        </div>
      </div>
    </div>
  )
}
