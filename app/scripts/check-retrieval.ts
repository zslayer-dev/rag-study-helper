// 사용법: node scripts/check-retrieval.ts [--hybrid] "질문1" "질문2" ...
// 기본: 코사인 상위 10개 + 11위. --hybrid: RRF 상위 5개와 각 검색기 순위.
import { readFile } from 'node:fs/promises'
import { embed, queryPrefix } from '../src/lib/embedding.ts'
import { BM25, hybridSearch, WEAK_COSINE, type Doc } from '../src/lib/search.ts'

const { docs } = JSON.parse(await readFile('public/docs.json', 'utf8')) as { docs: Doc[] }
const args = process.argv.slice(2)
const hybrid = args.includes('--hybrid')
const questions = args.filter((a) => !a.startsWith('--'))
if (!questions.length) throw new Error('질문을 인자로 넣어 주세요')

const qv = await embed(questions.map(queryPrefix))
const bm25 = new BM25(docs.map((d) => `${d.section} ${d.text}`))

questions.forEach((q, i) => {
  console.log(`\n■ ${q}`)
  if (hybrid) {
    const { hits, topCosine, weak } = hybridSearch(docs, bm25, q, qv[i])
    console.log(`  벡터 1위 코사인 ${topCosine.toFixed(3)}${weak ? `  ⚠ 근거 약함 (< ${WEAK_COSINE})` : ''}`)
    hits.forEach((h, r) =>
      console.log(
        `${r + 1}. RRF ${h.rrf.toFixed(4)}  ${h.doc.id} ${h.doc.section}  [벡터 ${h.vectorRank ?? '-'}위 / BM25 ${h.bm25Rank ?? '-'}위]`,
      ),
    )
    return
  }
  docs
    .map((d) => ({ d, s: d.vector.reduce((acc, x, k) => acc + x * qv[i][k], 0) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 11)
    .forEach(({ d, s }, r) =>
      console.log(`${r === 10 ? '(11위)' : String(r + 1).padStart(2) + '.'} ${s.toFixed(3)}  ${d.id} ${d.section}`),
    )
})
