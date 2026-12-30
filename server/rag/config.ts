export const DEFAULT_CHAT_ENDPOINT = 'databricks-gpt-oss-120b';
export const DEFAULT_EMBEDDING_ENDPOINT = 'databricks-gte-large-en';
export const DEFAULT_EMBEDDING_DIMENSION = 1024;

export interface RagConfig {
  chatEndpoint: string;
  embeddingEndpoint: string;
  embeddingDimension: number;
  topK: number;
  chunkCharacters: number;
  chunkOverlapCharacters: number;
  contextCharacters: number;
  maxAnswerCharacters: number;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = value ? Number.parseInt(value, 10) : fallback;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadRagConfig(): RagConfig {
  return {
    chatEndpoint:
      process.env.DATABRICKS_ENDPOINT?.trim()
      || process.env.DATABRICKS_SERVING_ENDPOINT_NAME?.trim()
      || DEFAULT_CHAT_ENDPOINT,
    embeddingEndpoint:
      process.env.DATABRICKS_EMBEDDING_ENDPOINT?.trim()
      || DEFAULT_EMBEDDING_ENDPOINT,
    embeddingDimension: positiveInteger(
      process.env.DATABRICKS_EMBEDDING_DIMENSION,
      DEFAULT_EMBEDDING_DIMENSION
    ),
    topK: positiveInteger(process.env.RAG_TOP_K, 5),
    chunkCharacters: positiveInteger(process.env.RAG_CHUNK_CHARACTERS, 1500),
    chunkOverlapCharacters: positiveInteger(process.env.RAG_CHUNK_OVERLAP_CHARACTERS, 150),
    contextCharacters: positiveInteger(process.env.RAG_CONTEXT_CHARACTERS, 12000),
    maxAnswerCharacters: positiveInteger(process.env.RAG_MAX_ANSWER_CHARACTERS, 12000),
  };
}

