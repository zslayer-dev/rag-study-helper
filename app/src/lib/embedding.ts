// 브라우저와 Node 스크립트가 함께 쓰는 임베딩 코드.
// 문서 벡터와 질문 벡터는 반드시 같은 모델·같은 dtype·같은 접두어로 만들어야 비교할 수 있다.
import { AutoModel, AutoTokenizer } from '@huggingface/transformers'
import type { PreTrainedModel, PreTrainedTokenizer } from '@huggingface/transformers'

export const MODEL_ID = 'onnx-community/embeddinggemma-300m-ONNX'
export const DTYPE = 'q4' as const // 모델 카드가 허용하는 fp32 | q8 | q4 중 하나. fp16은 지원 안 함
// 'model' + q4 → onnx/model_q4.onnx는 GatherBlockQuantized 연산 때문에 브라우저 WASM에서 세션 생성이 실패한다.
// 같은 q4 가중치에서 그 연산을 뺀 onnx/model_no_gather_q4.onnx(약 195MB)를 Node·브라우저 모두에서 쓴다.
export const MODEL_FILE = 'model_no_gather'
export const DIM = 768

// 모델 카드 공식 접두어 (SH-003)
export const queryPrefix = (q: string) => `task: search result | query: ${q}`
export const docPrefix = (title: string, text: string) => `title: ${title || 'none'} | text: ${text}`

let loaded: Promise<{ tokenizer: PreTrainedTokenizer; model: PreTrainedModel }> | null = null

export function loadEmbedder(onProgress?: (info: unknown) => void) {
  loaded ??= (async () => {
    const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID)
    const model = await AutoModel.from_pretrained(MODEL_ID, {
      dtype: DTYPE,
      model_file_name: MODEL_FILE,
      progress_callback: onProgress,
    })
    return { tokenizer, model }
  })()
  return loaded
}

/** 접두어가 이미 붙은 문장들을 768차원 정규화 벡터로 바꾼다. */
export async function embed(texts: string[]): Promise<number[][]> {
  const { tokenizer, model } = await loadEmbedder()
  const inputs = await tokenizer(texts, { padding: true, truncation: true })
  const { sentence_embedding } = await model(inputs)
  return sentence_embedding.tolist() as number[][]
}
