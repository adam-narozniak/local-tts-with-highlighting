// Use the static ONNX schema shipped with the inference runtime. Protobuf reads
// the weight tensors as byte views, so only the encoded result copies the weights.
import schema from "../node_modules/onnxruntime-web/lib/onnxjs/ort-schema/protobuf/onnx.js";

const { AttributeProto, ModelProto, TensorProto } = schema.onnx;
const { FLOAT, BOOL, INT64 } = TensorProto.DataType;
const generator = "/decoder/decoder/generator/";
export const DURATION_OUTPUT = "/encoder/Clip_output_0";
export const CONT_DUR_OUTPUT = "/encoder/Div_output_0";
export const F0_OUTPUT = "/encoder/Squeeze_output_0";
export const N_OUTPUT = "/encoder/Squeeze_1_output_0";

function restoreSourceNoise(graph) {
  const source = generator + "m_source/l_sin_gen/";
  const harmonics = source + "Mul_6_output_0";
  const voiced = source + "Greater_output_0";
  const index = graph.node.findIndex(n => n.name === generator + "m_source/l_linear/MatMul");
  const projection = graph.node[index];
  if (projection?.opType !== "MatMul" || projection.input[0] !== harmonics) {
    throw new Error("Unexpected Kokoro harmonic source.");
  }

  // Native SineGen excites each harmonic independently before the learned mix.
  graph.initializer.push(
    { name: "tts_voiced_std", dataType: FLOAT, floatData: [0.003] },
    { name: "tts_unvoiced_std", dataType: FLOAT, floatData: [0.1 / 3] }
  );
  graph.node.splice(index, 0,
    { opType: "Where", input: [voiced, "tts_voiced_std", "tts_unvoiced_std"], output: ["tts_noise_std"] },
    { opType: "RandomNormalLike", input: [harmonics], output: ["tts_gaussian"],
      attribute: [{ name: "seed", type: AttributeProto.AttributeType.FLOAT, f: 123 }] },
    { opType: "Mul", input: ["tts_gaussian", "tts_noise_std"], output: ["tts_source_noise"] },
    { opType: "Add", input: [harmonics, "tts_source_noise"], output: ["tts_excitation"] }
  );
  projection.input[0] = "tts_excitation";
}

function correctSourcePhase(graph) {
  const phase = generator + "Where_1_output_0";
  const real = generator + "Gather_4_output_0";
  const concatIndex = graph?.node.findIndex(node => node.name === generator + "Concat_3");
  const concat = graph?.node[concatIndex];
  if (concat?.opType !== "Concat" || concat.input[1] !== phase) {
    throw new Error("The Kokoro model has an unexpected vocoder graph.");
  }

  // In a 20-point real STFT the imaginary components of bins 0 and 10
  // are exactly zero. The exported atan2 branches on their rounding noise.
  // A raw phase feature feeds the vocoder, so -pi and +pi sound different.
  const endpointMask = Array(11).fill(0);
  endpointMask[0] = endpointMask[10] = 1;
  graph.initializer.push(
    { name: "tts_real_bins", dims: [1, endpointMask.length, 1], dataType: BOOL, int32Data: endpointMask },
    { name: "tts_zero", dataType: FLOAT, floatData: [0] },
    { name: "tts_pi", dataType: FLOAT, floatData: [Math.PI] }
  );
  graph.node.splice(concatIndex, 0,
    { opType: "Less", input: [real, "tts_zero"], output: ["tts_negative_real"] },
    { opType: "Where", input: ["tts_negative_real", "tts_pi", "tts_zero"], output: ["tts_real_phase"] },
    { opType: "Where", input: ["tts_real_bins", "tts_real_phase", phase], output: ["tts_phase"] }
  );
  concat.input[1] = "tts_phase";
}

// The export divides by a single squared Hann window. Native iSTFT sums one
// such window per frame: 1.5 in the interior, with smaller sums at the edges.
function normalizeInverseTransform(graph) {
  const prefix = generator + "istft/stft/";
  const inverseIndex = graph.node.findIndex(n => n.name === prefix + "ConvTranspose");
  const scaleIndex = graph.node.findIndex(n => n.name === prefix + "Mul_4");
  const inverse = graph.node[inverseIndex], scale = graph.node[scaleIndex];
  const window = "decoder.decoder.generator.stft.istft.stft.window_sum";
  if (inverse?.opType !== "ConvTranspose" || scale?.opType !== "Mul" || scaleIndex <= inverseIndex ||
      scale.input[0] !== prefix + "Unsqueeze_3_output_0" || !graph.initializer.some(t => t.name === window)) {
    throw new Error("Unexpected Kokoro inverse transform.");
  }

  graph.initializer.push(
    { name: "tts_batch_channel_axes", dims: [2], dataType: INT64, int64Data: [0, 1] },
    { name: "tts_window_floor", dataType: FLOAT, floatData: [1e-11] }
  );
  // Replace the pinned export's single-window normalization between the inverse
  // convolution and its output scale. The existing center crop follows the scale.
  graph.node.splice(inverseIndex + 1, scaleIndex - inverseIndex - 1,
    { opType: "Shape", input: [inverse.input[0]], output: ["tts_frame_count"],
      attribute: [{ name: "start", type: AttributeProto.AttributeType.INT, i: 2 }] },
    { opType: "ConstantOfShape", input: ["tts_frame_count"], output: ["tts_frame_ones"],
      attribute: [{ name: "value", type: AttributeProto.AttributeType.TENSOR,
        t: { dims: [1], dataType: FLOAT, floatData: [1] } }] },
    { opType: "Unsqueeze", input: ["tts_frame_ones", "tts_batch_channel_axes"], output: ["tts_window_frames"] },
    { opType: "Unsqueeze", input: [window, "tts_batch_channel_axes"], output: ["tts_window_kernel"] },
    { opType: "ConvTranspose", input: ["tts_window_frames", "tts_window_kernel"], output: ["tts_window_sum"],
      attribute: inverse.attribute },
    // The untrimmed Hann window starts at zero. Keep that discarded sample finite.
    { opType: "Max", input: ["tts_window_sum", "tts_window_floor"], output: ["tts_window_divisor"] },
    { opType: "Div", input: [inverse.output[0], "tts_window_divisor"], output: ["tts_normalized_waveform"] }
  );
  scale.input[0] = "tts_normalized_waveform";
}

// Both browser backends load this in-memory graph from the same verified FP32 download.
export function prepareKokoroModel(bytes) {
  const model = ModelProto.decode(bytes);
  const graph = model.graph;
  restoreSourceNoise(graph);
  correctSourcePhase(graph);
  normalizeInverseTransform(graph);

  // Expose the existing predictor's frame counts for word highlighting.
  graph.output.push({
    name: DURATION_OUTPUT,
    type: { tensorType: { elemType: FLOAT, shape: { dim: [{ dimValue: 1 }, { dimParam: "sequence" }] } } }
  });
  // Read the existing prosody tracks without changing the waveform path.
  const hasTensor = name => graph.node.some(n => n.output?.includes(name)) || graph.initializer.some(t => t.name === name);
  const optionalOutputs = [
    [CONT_DUR_OUTPUT, "sequence"],
    [F0_OUTPUT, "f0_len"],
    [N_OUTPUT, "n_len"]
  ];
  for (const [name, dimParam] of optionalOutputs) {
    if (hasTensor(name) && !graph.output.some(o => o.name === name)) {
      graph.output.push({
        name,
        type: { tensorType: { elemType: FLOAT, shape: { dim: [{ dimValue: 1 }, { dimParam }] } } }
      });
    }
  }
  return ModelProto.encode(model).finish();
}
