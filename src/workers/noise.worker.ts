import { generateNoiseAsset } from "../core/dsp/generateAsset.ts";
import type { GenerateAssetOptions, GeneratedNoiseAsset } from "../core/types.ts";

export interface NoiseWorkerRequest {
  readonly requestId: number;
  readonly options: GenerateAssetOptions;
}

export type NoiseWorkerResponse =
  | { readonly requestId: number; readonly ok: true; readonly asset: GeneratedNoiseAsset }
  | { readonly requestId: number; readonly ok: false; readonly error: string };

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = (event: MessageEvent<NoiseWorkerRequest>) => {
  const { requestId, options } = event.data;
  try {
    const asset = generateNoiseAsset(options);
    const response: NoiseWorkerResponse = { requestId, ok: true, asset };
    // Zero-copy transfer of ArrayBuffers back to the main thread
    workerScope.postMessage(response, [asset.loopWav, asset.fadeWav, asset.loopPcm.buffer]);
  } catch (err) {
    const response: NoiseWorkerResponse = {
      requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    workerScope.postMessage(response);
  }
};
