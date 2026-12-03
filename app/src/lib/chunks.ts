import type { Doc } from './search.ts'

// public/docs.json(청크 + 768차원 벡터)을 앱의 base 경로 기준으로 불러온다.
export async function loadDocs(): Promise<Doc[]> {
  const res = await fetch(`${import.meta.env.BASE_URL}docs.json`)
  if (!res.ok) throw new Error(`docs.json 불러오기 실패: ${res.status}`)
  const { docs } = (await res.json()) as { docs: Doc[] }
  return docs
}
