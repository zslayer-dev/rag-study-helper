// 학습 화면의 커리큘럼: 자료(청크)를 단원으로 묶는다. 제목은 docs.json의 section을 쓴다.
export interface Unit {
  no: number
  title: string
  ids: string[]
}

export const UNITS: Unit[] = [
  { no: 1, title: 'RAG 기초', ids: ['SH-001', 'SH-016', 'SH-017'] },
  { no: 2, title: '임베딩과 검색', ids: ['SH-002', 'SH-003', 'SH-004', 'SH-005'] },
  { no: 3, title: '답변 스트리밍', ids: ['SH-006', 'SH-007', 'SH-008'] },
  { no: 4, title: '모델 서버 연결', ids: ['SH-009', 'SH-010', 'SH-011', 'SH-012'] },
  { no: 5, title: '평가와 보안', ids: ['SH-013', 'SH-014', 'SH-015'] },
]

export const unitOf = (id: string) => UNITS.find((u) => u.ids.includes(id))

/** 커리큘럼에서 개념을 눌렀을 때 보낼 질문 */
export const topicQuestion = (section: string) => `${section.replace(/\s*\(.*?\)\s*/g, ' ').trim()}에 대해 설명해 줘`
