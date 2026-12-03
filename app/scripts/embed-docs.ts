// 사용법: node scripts/embed-docs.ts
// public/chunks.json → public/docs.json (각 청크에 vector 768개를 붙인다)
import { readFile, writeFile } from 'node:fs/promises'
import { DIM, DTYPE, MODEL_FILE, MODEL_ID, docPrefix, embed } from '../src/lib/embedding.ts'

type Chunk = { id: string; section: string; url: string; text: string }

const chunks: Chunk[] = JSON.parse(await readFile('public/chunks.json', 'utf8'))
console.log(`청크 ${chunks.length}개 임베딩 시작 (${MODEL_ID}, ${MODEL_FILE}_${DTYPE})`)

const vectors = await embed(chunks.map((c) => docPrefix(c.section, c.text)))

const round = (x: number) => Math.round(x * 1e6) / 1e6
const docs = chunks.map((c, i) => {
  const v = vectors[i]
  const norm = Math.hypot(...v)
  if (v.length !== DIM || !v.every(Number.isFinite) || Math.abs(norm - 1) > 1e-3) {
    throw new Error(`${c.id}: 벡터 이상 (길이 ${v.length}, L2 ${norm})`)
  }
  return { ...c, vector: v.map(round) }
})

const meta = { model: MODEL_ID, dtype: DTYPE, file: `onnx/${MODEL_FILE}_${DTYPE}.onnx`, output: 'sentence_embedding', docPrefix: 'title: {section} | text: ', createdAt: new Date().toISOString() }
await writeFile('public/docs.json', JSON.stringify({ meta, docs }))
console.log(`완료: public/docs.json (${docs.length}개, ${DIM}차원, 모두 L2≈1)`)
