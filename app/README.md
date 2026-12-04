# 과정 학습 도우미 (study-helper)

프롬프트 엔지니어링 과정의 개념 질문에 **공식 문서 근거**로 답하는 RAG 챗봇입니다. 브라우저에서 질문을 임베딩해 자료를 찾고, 사용자가 지정한 OpenAI 호환 서버로 답변과 판정을 받습니다. 화면은 윈도우 98 느낌으로 만들었습니다.

- 배포: https://zslayer-dev.github.io/rag-study-helper/
- 결정 기록: [`../PRD.md`](../PRD.md) · 회고: [`../RETROSPECTIVE.md`](../RETROSPECTIVE.md)

## 구성
- **자료**: `public/chunks.json` 17개 청크(SH-001~SH-017). 모두 로그인 없이 열리는 1차 출처를 확인하고 직접 쓴 요약이며, 각 청크에 원문 URL이 있습니다.
- **임베딩**: EmbeddingGemma 300m(ONNX q4, Transformers.js). 모델 카드의 질문·문서 접두어를 씁니다.
- **검색**: 벡터 코사인 + BM25를 RRF(k=60)로 합쳐 상위 5개를 고릅니다.
  - 1위 코사인 0.44 미만이면 "근거 약함" 경고를 띄우고, 인용을 출처로 세지 않습니다.
  - 코사인 0.30 미만이거나, 근거가 약한데 BM25에 겹치는 낱말도 없으면 "자료 밖"으로 봅니다. 이때는 모델을 부르지 않고 고정 안내(인사·감사 같은 잡담은 따로)로 답합니다.
- **답변**: `/chat/completions` SSE 스트리밍. 인용 `[SH-xxx]`는 각주로 바뀌고, 누르면 근거 자료 창(요약 + 원문 열기)이 뜹니다. 작은 모델이 인용을 빼먹지 않도록 질문 끝에 형식 안내를 다시 붙입니다.
- **판정**: LLM은 참/거짓만 판정하고, 점수는 코드로 계산합니다. 거절 문구는 코드로도 확인합니다. 판정 서버는 답변 서버와 따로 고를 수 있습니다.
- **서버**: Ollama / vLLM 선택. 생각 모드 끄는 방법이 달라서 종류별로 나눴습니다(Ollama `reasoning_effort:'none'`, vLLM `chat_template_kwargs.enable_thinking=false`).

## 화면 (윈도우 98)
- 탐색기식 커리큘럼 트리(키보드 이동, 오른쪽 버튼 메뉴)와 학습 진도
- 메뉴 막대(파일·도구·도움말, Alt 단축키), 서버 설정·사용 방법 대화 상자
- 작업 표시줄과 시작 메뉴, × 버튼의 '시스템 종료' 화면
- 바탕화면 미니 게임: **지뢰찾기**, **카드 짝 맞추기**(맞힌 개념은 학습 진도에 반영)
- 이스터에그: "하늘이 왜 파래?"라고 물어보세요.

## 사용
1. 기본 서버는 과정 실습용 vLLM 서버입니다. Colab + ngrok이라 세션이 끝나면 주소가 바뀔 수 있습니다. 다른 서버는 **도구 → 서버 설정**에서 고릅니다. API 키는 저장하지 않습니다.
2. 로컬 Ollama를 쓰려면 이 페이지 출처를 허용해야 합니다. 서버 설정에서 Ollama를 고르면 `OLLAMA_ORIGINS` 설정 명령이 팁으로 나옵니다.
3. 모델 이름이 틀리면(404) 서버에 있는 모델로 바꿔 다시 시도하는 버튼이 나옵니다.
4. 처음 질문할 때 임베딩 모델(약 200MB)을 한 번 내려받습니다.

## 개발
```
npm ci
npm run dev          # 개발 서버
npm run embed        # chunks.json → docs.json 벡터 생성
npm run mock-llm     # 모의 LLM 서버 (localhost:8787/v1)
npm run experiment -- --base-url http://localhost:11434/v1 --model qwen3.5:9b --repeat 2
npm run experiment -- --kind vllm --base-url https://xxxx.ngrok-free.app/v1 --model cyankiwi/Qwen3.5-4B-AWQ-4bit \
  --judge-kind ollama --judge-base-url http://localhost:11434/v1 --judge-model qwen3.5:9b --repeat 2
```
`main`에 푸시하면 GitHub Actions(`.github/workflows/deploy.yml`)가 빌드해 Pages에 배포합니다.

## 실험 결과 (`experiments/`)
| 실험 | 결과 |
|---|---|
| Ollama qwen3.5:9b 답변·판정, 2회 | 18/18 모두 100점 |
| vLLM 4B 답변·자기 판정 | 판정이 흔들림 → 판정 서버 분리 |
| vLLM 4B 답변 + 9b 판정 (v3) | LLM 판정 12/12 모두 100점, 자료 밖 질문은 고정 안내 |
| 인용 형식 안내 추가 전후 (4B) | 인용률 10/16 → 16/16 |
