// Photo check with CLIP (a neural network that scores how well an image matches text).
// Runs fully locally through ONNX Runtime: no API key, no data leaves the machine.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { env, pipeline, RawImage } from "@huggingface/transformers";

export const MODEL = "Xenova/clip-vit-base-patch32";

env.cacheDir = path.join(path.dirname(fileURLToPath(import.meta.url)), ".models");

// Things a site photo might show instead of the requested stage. Keeps the model honest:
// a blurry selfie or a screenshot must not "best match" some stage by elimination.
export const DISTRACTORS = [
  "a photo of an empty building plot with grass",
  "a photo of a finished furnished living room",
  "a screenshot or a photo of a document",
  "a selfie of a person",
];

let classifierPromise;
function classifier() {
  classifierPromise ??= pipeline("zero-shot-image-classification", MODEL, { dtype: "q8" });
  return classifierPromise;
}

/**
 * Asks the model which description fits the photo best.
 * @param {Buffer|Uint8Array} bytes image bytes
 * @param {string[]} stageChecks one visual description per stage of the plan
 * @param {number} stage index of the stage the contractor claims is done
 * @returns {{approved:boolean, confidenceBps:number, best:string, scores:{label:string,score:number}[]}}
 */
export async function inspect(bytes, stageChecks, stage) {
  const clf = await classifier();
  const image = await RawImage.fromBlob(new Blob([bytes]));
  const labels = [...stageChecks, ...DISTRACTORS];
  const out = await clf(image, labels, { hypothesis_template: "{}" });
  const scores = out.map((o) => ({ label: o.label, score: Number(o.score.toFixed(4)) }));
  const target = stageChecks[stage];
  const targetScore = scores.find((s) => s.label === target)?.score ?? 0;
  const best = scores[0].label;
  return {
    approved: best === target,
    confidenceBps: Math.round(targetScore * 10000),
    best,
    scores,
  };
}
