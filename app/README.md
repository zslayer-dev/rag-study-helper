# 과정 학습 도우미 (study-helper)

프롬프트 엔지니어링 과정의 개념 질문에 **공식 문서 근거**로 답하는 RAG 챗봇입니다. 브라우저에서 질문을 임베딩해 자료를 찾고, 사용자가 지정한 OpenAI 호환 서버로 답변과 판정을 받습니다.

## 구성
- 자료: `public/chunks.json` 15개 청크(SH-001~SH-015). 모두 로그인 없이 열리는 1차 출처를 확인하고 직접 쓴 요약이며, 각 청크에 원문 URL이 있습니다.
- 임베딩: EmbeddingGemma 300m(ONNX, Transformers.js), 모델 카드의 질문·문서 접두어 사용
- 검색: 벡터 코사인 + BM25를 RRF(k=60)로 결합해 상위 5개. 1위 코사인 0.44 미만이면 "근거 약함" 경고
- 답변: `/chat/completions` 스트리밍, 인용 `[SH-xxx]`를 출처 칩으로 표시
- 판정: LLM은 참/거짓만 판정하고 점수는 코드로 계산

## 사용
1. 기본 서버는 과정 실습용 vLLM 서버입니다(Colab + ngrok이라 세션이 끝나면 주소가 바뀔 수 있음). 다른 서버는 **도구 → 서버 설정**에서 고릅니다. API 키는 저장하지 않습니다.
2. 로컬 Ollama를 쓰려면 이 페이지 출처를 허용해야 합니다. 서버 설정에서 Ollama를 고르면 `OLLAMA_ORIGINS` 설정 명령이 팁으로 나옵니다.
3. 처음 질문할 때 임베딩 모델(약 200MB)을 한 번 내려받습니다.

## 개발
```
npm ci
npm run dev          # 개발 서버
npm run embed        # chunks.json → docs.json 벡터 생성
npm run mock-llm     # 모의 LLM 서버 (localhost:8787/v1)
npm run experiment -- --base-url http://localhost:11434/v1 --model qwen3.5:9b --repeat 2
npm run experiment -- --kind vllm --base-url https://xxxx.ngrok-free.app/v1 --model Qwen/Qwen3.5-4B
```
실험 결과는 `experiments/`에 있습니다.
