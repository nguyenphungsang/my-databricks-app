export interface EmbeddingInvoker {
  invoke(body: Record<string, unknown>): Promise<unknown>;
}

function vectorFromPayload(payload: unknown): { vectors: number[][]; returnedDataLength: number } {
  if (!payload || typeof payload !== 'object') return { vectors: [], returnedDataLength: 0 };
  const record = payload as Record<string, unknown>;
  if (record.ok === true && record.data && typeof record.data === 'object') {
    return vectorFromPayload(record.data);
  }
  if (Array.isArray(record.data)) {
    const vectors = record.data
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const embedding = (item as Record<string, unknown>).embedding;
        return Array.isArray(embedding) ? embedding : null;
      })
      .filter((embedding): embedding is unknown[] => Array.isArray(embedding))
      .map((embedding) => embedding.map(Number));
    return { vectors, returnedDataLength: record.data.length };
  }
  if (record.data && typeof record.data === 'object') {
    const nested = record.data as Record<string, unknown>;
    if (Array.isArray(nested.data)) return vectorFromPayload(nested);
  }
  if (Array.isArray(record.predictions)) {
    const vectors = record.predictions
      .map((item) => Array.isArray(item) ? item.map(Number) : null)
      .filter((embedding): embedding is number[] => Array.isArray(embedding));
    return { vectors, returnedDataLength: record.predictions.length };
  }
  if (Array.isArray(record.embedding)) {
    return { vectors: [record.embedding.map(Number)], returnedDataLength: 1 };
  }
  return { vectors: [], returnedDataLength: 0 };
}

export async function embedTexts(
  invoker: EmbeddingInvoker,
  texts: string[],
  dimension: number,
  endpointName = 'unknown',
  batchSize = 8
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const output: number[][] = new Array<number[]>(texts.length).fill([]);
  const safeBatchSize = Math.max(1, Math.min(batchSize, 16));

  async function invokeOne(input: string[], inputOffset: number): Promise<void> {
    try {
      const payload = await invoker.invoke({ input });
      const parsed = vectorFromPayload(payload);
      if (parsed.vectors.length !== input.length) {
        console.warn('[rag] Embedding response count mismatch; retrying per item.', {
          endpointName,
          inputCount: input.length,
          returnedDataLength: parsed.returnedDataLength,
          parsedVectorCount: parsed.vectors.length,
        });
        if (input.length === 1) return;
        await Promise.all(input.map((text, index) => invokeOne([text], inputOffset + index)));
        return;
      }
      for (let index = 0; index < parsed.vectors.length; index += 1) {
        const vector = parsed.vectors[index];
        if (vector.length === dimension && vector.every(Number.isFinite)) {
          output[inputOffset + index] = vector;
        } else {
          console.warn('[rag] Skipping embedding with invalid vector dimension.', {
            endpointName,
            inputIndex: inputOffset + index,
            vectorLength: vector.length,
            expectedDimension: dimension,
          });
        }
      }
    } catch (error) {
      console.warn('[rag] Embedding batch failed; retrying per item.', {
        endpointName,
        inputCount: input.length,
        inputOffset,
        error,
      });
      if (input.length === 1) return;
      await Promise.all(input.map((text, index) => invokeOne([text], inputOffset + index)));
    }
  }

  for (let offset = 0; offset < texts.length; offset += safeBatchSize) {
    const batch = texts.slice(offset, offset + safeBatchSize);
    await invokeOne(batch, offset);
  }

  for (let index = 0; index < output.length; index += 1) {
    if (output[index].length === 0) {
      console.warn('[rag] Embedding unavailable for input item; skipping item.', {
        endpointName,
        inputIndex: index,
        inputCount: texts.length,
      });
    }
  }
  return output;
}

