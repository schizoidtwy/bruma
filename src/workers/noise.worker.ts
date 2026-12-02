import {
  generateCrossfadeBridgeWav,
  generateNoiseAsset,
  type CrossfadeBridgeOptions,
} from "../core/dsp/generateAsset.ts";
import type { GenerateAssetOptions, GeneratedNoiseAsset } from "../core/types.ts";

export type NoiseWorkerRequest =
  | { readonly type: "asset"; readonly requestId: number; readonly options: GenerateAssetOptions }
  | { readonly type: "crossfade"; readonly requestId: number; readonly options: CrossfadeBridgeOptions };

export type NoiseWorkerResponse =
  | { readonly type: "asset"; readonly requestId: number; readonly ok: true; readonly asset: GeneratedNoiseAsset }
  | { readonly type: "crossfade"; readonly requestId: number; readonly ok: true; readonly wav: ArrayBuffer }
  | { readonly type: "asset" | "crossfade"; readonly requestId: number; readonly ok: false; readonly error: string };

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

workerScope.onmessage = (event: MessageEvent<NoiseWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "crossfade") {
      const wav = generateCrossfadeBridgeWav(msg.options);
      const response: NoiseWorkerResponse = {
        type: "crossfade",
        requestId: msg.requestId,
        ok: true,
        wav,
      };
      workerScope.postMessage(response, [wav]);
      return;
    }

    const asset = generateNoiseAsset(msg.options);
    const response: NoiseWorkerResponse = {
      type: "asset",
      requestId: msg.requestId,
      ok: true,
      asset,
    };
    workerScope.postMessage(response, [asset.loopWav, asset.fadeWav, asset.loopPcm.buffer]);
  } catch (err) {
    const response: NoiseWorkerResponse = {
      type: msg.type,
      requestId: msg.requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    workerScope.postMessage(response);
  }
};
