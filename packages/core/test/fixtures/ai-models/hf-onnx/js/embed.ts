import * as ort from 'onnxruntime-node';

const session = await ort.InferenceSession.create('models/encoder.onnx');

export async function embed(ids: number[]) {
  const out = await session.run({ input_ids: new ort.Tensor('int64', ids, [1, ids.length]) });
  return out.embedding;
}
