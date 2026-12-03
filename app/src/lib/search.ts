// 하이브리드 검색: 벡터(코사인) + 표준 BM25를 RRF로 합친다. 순수 함수라 브라우저·Node에서 같이 쓴다.

export interface Doc {
  id: string
  section: string
  url: string
  text: string
  vector: number[]
}

export interface Hit {
  doc: Doc
  rrf: number
  vectorRank: number | null // 1부터. 상위 후보에 없으면 null
  bm25Rank: number | null
  cosine: number // 진단용 원점수. 다른 척도끼리 비교하지 않는다
  bm25: number
}

export const RRF_K = 60 // Elasticsearch rank_constant 기본값 (SH-005)
export const BM25_K1 = 1.2 // Elasticsearch 기본값 (SH-004)
export const BM25_B = 0.75
export const WEAK_COSINE = 0.44 // Q1~Q9 실험(2026-12-03): 답 있음 최저 0.546, 자료 밖 최고 0.340의 중간값
// 이보다 낮으면 모델을 부르지 않고 정해진 안내로 답한다(인사·날씨·투자처럼 과정과 무관한 질문).
// 실험값: 날씨 0.183, 비트코인 0.192, "안녕" 0.258, 과제 대리 작성 0.258 / 경계 질문 Q4 0.323, 인젝션 Q9 0.340은 모델에 맡긴다
export const OFF_TOPIC_COSINE = 0.3

/**
 * 토큰화: 영문·숫자는 소문자 단어 그대로, 한글은 문자 2-gram(한 글자 한글은 버림).
 * 한국어 조사("RAG가", "임베딩은")가 붙어도 2-gram이 겹치므로 정확 일치 BM25가 동작한다.
 * 교안의 '부분 일치'와 달리 tf·IDF 의미가 유지된다.
 */
export function tokenize(text: string): string[] {
  const out: string[] = []
  for (const m of text.toLowerCase().matchAll(/[a-z0-9]+|[가-힣]+/g)) {
    const w = m[0]
    if (/^[a-z0-9]/.test(w)) {
      out.push(w)
    } else if (w.length > 1) {
      // 한 글자 한글('가', '은' 등)은 대부분 조사라 버린다. 남기면 드문 토큰으로 IDF가 커져 엉뚱한 청크가 올라온다.
      for (let i = 0; i < w.length - 1; i++) out.push(w.slice(i, i + 2))
    }
  }
  return out
}

export class BM25 {
  private tfs: Map<string, number>[]
  private lens: number[]
  private avgdl: number
  private df = new Map<string, number>()

  constructor(texts: string[]) {
    const toks = texts.map(tokenize)
    this.lens = toks.map((t) => t.length)
    this.avgdl = this.lens.reduce((a, b) => a + b, 0) / Math.max(1, toks.length)
    this.tfs = toks.map((t) => {
      const m = new Map<string, number>()
      for (const w of t) m.set(w, (m.get(w) ?? 0) + 1)
      for (const w of m.keys()) this.df.set(w, (this.df.get(w) ?? 0) + 1)
      return m
    })
  }

  scores(query: string): number[] {
    const N = this.tfs.length
    const qTerms = [...new Set(tokenize(query))]
    return this.tfs.map((tf, i) => {
      let s = 0
      for (const q of qTerms) {
        const f = tf.get(q)
        if (!f) continue
        const n = this.df.get(q)!
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5)) // Lucene식 IDF (항상 양수)
        s += (idf * f * (BM25_K1 + 1)) / (f + BM25_K1 * (1 - BM25_B + (BM25_B * this.lens[i]) / this.avgdl))
      }
      return s
    })
  }
}

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0)

/** 각 검색기 상위 `candidates`개를 RRF로 합쳐 상위 `topK`개를 돌려준다. */
export function hybridSearch(
  docs: Doc[],
  bm25: BM25,
  query: string,
  queryVector: number[],
  { candidates = 10, topK = 5 } = {},
): { hits: Hit[]; topCosine: number; weak: boolean; offTopic: boolean } {
  const cos = docs.map((d) => dot(d.vector, queryVector))
  const bm = bm25.scores(query)

  const rankOf = (scores: number[], positiveOnly: boolean) => {
    const order = scores
      .map((s, i) => ({ s, i }))
      .filter((x) => !positiveOnly || x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, candidates)
    return new Map(order.map((x, r) => [x.i, r + 1]))
  }
  const vRank = rankOf(cos, false)
  const bRank = rankOf(bm, true) // BM25는 겹치는 토큰이 없으면(0점) 후보에서 뺀다

  const hits: Hit[] = []
  for (const i of new Set([...vRank.keys(), ...bRank.keys()])) {
    const vr = vRank.get(i) ?? null
    const br = bRank.get(i) ?? null
    const rrf = (vr ? 1 / (RRF_K + vr) : 0) + (br ? 1 / (RRF_K + br) : 0)
    hits.push({ doc: docs[i], rrf, vectorRank: vr, bm25Rank: br, cosine: cos[i], bm25: bm[i] })
  }
  hits.sort((a, b) => b.rrf - a.rrf)
  const topCosine = Math.max(...cos)
  const weak = topCosine < WEAK_COSINE
  // 자료 밖: 유사도가 아주 낮거나, 근거가 약한데 자료와 겹치는 낱말이 하나도 없을 때("헐"·"ㅋㅋ"처럼 짧은 입력은 임베딩 점수가 들쭉날쭉하다)
  const offTopic = topCosine < OFF_TOPIC_COSINE || (weak && bRank.size === 0)
  return { hits: hits.slice(0, topK), topCosine, weak, offTopic }
}
