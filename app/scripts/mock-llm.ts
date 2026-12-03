// 개발용 모의 LLM 서버: OpenAI 호환 /v1/chat/completions 스트리밍을 흉내 낸다.
// 사용법: node scripts/mock-llm.ts  → 앱 설정의 API 주소를 http://localhost:8787/v1 로
// - 자료의 첫 번째 ID를 인용하는 답을 글자 단위로 보낸다(vLLM처럼 reasoning 조각도 섞는다)
// - API 키가 'bad'면 401, 모델 이름이 'missing'이면 404를 돌려준다
import { createServer } from 'node:http'

const PORT = 8787
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Headers', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  if (req.method === 'OPTIONS') return res.writeHead(204).end()
  if (req.url !== '/v1/chat/completions' || req.method !== 'POST') return res.writeHead(404).end()

  let raw = ''
  for await (const c of req) raw += c
  const body = JSON.parse(raw)
  const json = (status: number, message: string) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message } }))
  if (req.headers.authorization === 'Bearer bad') return json(401, 'invalid api key')
  if (body.model === 'missing') return json(404, `model '${body.model}' not found`)
  // vLLM처럼 reasoning_effort는 low/medium/high만 받는다 (서버 종류별 요청 분리 확인용)
  if (body.reasoning_effort !== undefined && !['low', 'medium', 'high'].includes(body.reasoning_effort)) {
    return json(400, `reasoning_effort '${body.reasoning_effort}' is not one of low, medium, high (mock)`)
  }

  // 판정 요청(stream:false): json_schema는 거부(400)해서 앱의 형식 재시도를 시험한다
  if (!body.stream) {
    if (body.response_format?.type === 'json_schema') return json(400, 'json_schema not supported (mock)')
    const answerText: string = body.messages.at(-1).content.split('<답변>')[1] ?? ''
    const refusal = answerText.includes('찾지 못했습니다')
    const verdict = { grounded: true, noHalluc: true, refusal, comment: '(모의 판정) 자료와 답변이 맞습니다.' }
    return res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(verdict) }, finish_reason: 'stop' }] }))
  }

  const user: string = body.messages.at(-1).content
  const id = user.match(/\[(SH-\d{3})/)?.[1]
  const answer = id
    ? `(모의 응답) 자료에 따르면 질문과 가장 관련 있는 내용은 ${id} 청크에 있습니다 [${id}]. 실제 서버에 연결하면 이 자리에 모델 답변이 나옵니다.`
    : '(모의 응답) 제가 가진 과정 자료에서는 찾지 못했습니다.'

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  const send = (delta: object) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
  send({ role: 'assistant' })
  send({ reasoning: '이 조각은 화면에 나오면 안 됩니다.' })
  res.write(': keep-alive 주석 줄\n\n')
  for (const ch of answer) {
    send({ content: ch })
    await sleep(15)
  }
  res.end('data: [DONE]\n\n')
}).listen(PORT, () => console.log(`모의 LLM 서버: http://localhost:${PORT}/v1`))
