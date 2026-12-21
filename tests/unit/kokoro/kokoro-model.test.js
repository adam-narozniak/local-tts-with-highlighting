const assert = require("node:assert/strict");
const test = require("node:test");
const ort = require("onnxruntime-web/wasm");
const { onnx } = require("../../../node_modules/onnxruntime-web/lib/onnxjs/ort-schema/protobuf/onnx.js");
const { FLOAT, BOOL } = onnx.TensorProto.DataType;
const { INT, INTS } = onnx.AttributeProto.AttributeType;
const generator = "/decoder/decoder/generator/";
const source = generator + "m_source/l_sin_gen/";
const inverse = generator + "istft/stft/";
const harmonics = source + "Mul_6_output_0", voiced = source + "Greater_output_0";
const phase = generator + "Where_1_output_0", real = generator + "Gather_4_output_0";
const windowName = "decoder.decoder.generator.stft.istft.stft.window_sum";
const hannSquared = Array.from({ length: 20 }, (_, i) => (0.5 - 0.5 * Math.cos(2 * Math.PI * i / 20)) ** 2);

function tensor(name, elemType, shape) {
  const dim = shape.map(size => typeof size === "string" ? { dimParam: size } : { dimValue: size });
  return { name, type: { tensorType: { elemType, shape: { dim } } } };
}

async function prepareFixture() {
  const { prepareKokoroModel, DURATION_OUTPUT } = await import("../../../extension/kokoro-model.mjs");
  const graph = {
    name: "vocoder",
    input: [tensor(harmonics, FLOAT, [1, "samples", 1]), tensor(voiced, BOOL, [1, "samples", 1]),
      tensor("frames", FLOAT, [1, 1, "count"])],
    initializer: [
      { name: windowName, dataType: FLOAT, dims: [20], floatData: hannSquared },
      { name: "basis", dataType: FLOAT, dims: [1, 1, 20], floatData: hannSquared },
      { name: "projection", dataType: FLOAT, dims: [1, 1], rawData: Buffer.from([0, 0, 128, 63]) },
      { name: "scale", dataType: FLOAT, floatData: [1] },
      { name: DURATION_OUTPUT, dataType: FLOAT, dims: [1, 1], floatData: [7] },
      ...[phase, real].map(name => ({ name, dataType: FLOAT, dims: [1, 11, 1], floatData: Array(11).fill(0) }))
    ],
    node: [
      { name: generator + "m_source/l_linear/MatMul", opType: "MatMul", input: [harmonics, "projection"], output: ["source"] },
      { name: generator + "Concat_3", opType: "Concat", input: [real, phase], output: ["features"],
        attribute: [{ name: "axis", type: INT, i: 1 }] },
      { name: inverse + "ConvTranspose", opType: "ConvTranspose", input: ["frames", "basis"], output: ["sum"],
        attribute: [{ name: "strides", type: INTS, ints: [5] }] },
      { name: inverse + "Unsqueeze_3", opType: "Identity", input: ["sum"], output: [inverse + "Unsqueeze_3_output_0"] },
      { name: inverse + "Mul_4", opType: "Mul", input: [inverse + "Unsqueeze_3_output_0", "scale"], output: ["waveform"] }
    ],
    output: [tensor("waveform", FLOAT, [1, 1, "length"]), tensor("source", FLOAT, [1, "samples", 1])]
  };
  return prepareKokoroModel(onnx.ModelProto.encode({
    irVersion: 9, opsetImport: [{ version: 20 }], graph, producerName: "keep"
  }).finish());
}

test("Kokoro canonicalizes only real-valued phase bins and preserves the weights and duration output", async () => {
  const { DURATION_OUTPUT } = await import("../../../extension/kokoro-model.mjs");
  const model = onnx.ModelProto.decode(await prepareFixture());
  assert.equal(model.producerName, "keep");
  const i = model.graph.node.findIndex(n => n.name === generator + "Concat_3");
  const [negative, endpoint, select, concat] = model.graph.node.slice(i - 3, i + 1);
  const constants = new Map(model.graph.initializer.map(t => [t.name, t]));
  assert.equal(negative.opType, "Less");
  assert.equal(negative.input[0], real);
  assert.deepEqual(constants.get(negative.input[1]).floatData, [0]);
  assert.equal(endpoint.opType, "Where");
  assert.equal(endpoint.input[0], negative.output[0]);
  assert.deepEqual(constants.get(endpoint.input[1]).floatData, [Math.fround(Math.PI)]);
  assert.deepEqual(constants.get(endpoint.input[2]).floatData, [0]);
  const mask = constants.get(select.input[0]);
  assert.equal(select.opType, "Where");
  assert.equal(mask.dataType, BOOL);
  assert.deepEqual(mask.dims.map(Number), [1, 11, 1]);
  assert.deepEqual(mask.int32Data, [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(select.input.slice(1), [endpoint.output[0], phase]);
  assert.deepEqual(concat.input, [real, select.output[0]]);
  assert.deepEqual([...constants.get("projection").rawData], [0, 0, 128, 63]);
  assert.deepEqual(constants.get("basis").floatData, hannSquared.map(Math.fround));
  assert.deepEqual(model.graph.output.map(o => o.name), ["waveform", "source", DURATION_OUTPUT]);
});

test("WASM restores voiced and unvoiced excitation and normalizes overlapping synthesis windows at both edges", async () => {
  ort.env.wasm.numThreads = 1;
  const { DURATION_OUTPUT } = await import("../../../extension/kokoro-model.mjs");
  const session = await ort.InferenceSession.create(await prepareFixture(), { executionProviders: ["wasm"] });
  try {
    const samples = 8192, half = samples / 2;
    const mask = new Uint8Array(samples).fill(1, 0, half);
    const signal = new Float32Array(samples).fill(0.25, 0, half);
    for (const frames of [[0.8], [0.1, 0.2, 0.8, 0.3, 0.9, 0.4]]) {
      const result = await session.run({
        [harmonics]: new ort.Tensor("float32", signal, [1, samples, 1]),
        [voiced]: new ort.Tensor("bool", mask, [1, samples, 1]),
        frames: new ort.Tensor("float32", Float32Array.from(frames), [1, 1, frames.length])
      });
      const excitation = result.source.data;
      function noiseRms(start, end) {
        let power = 0;
        for (let i = start; i < end; i++) power += (excitation[i] - signal[i]) ** 2;
        return Math.sqrt(power / (end - start));
      }
      assert.ok(Math.abs(noiseRms(0, half) - 0.003) < 0.0002);
      assert.ok(Math.abs(noiseRms(half, samples) - 0.1 / 3) < 0.002);
      assert.deepEqual([...result[DURATION_OUTPUT].data], [7]);

      const output = result.waveform.data;
      assert.equal(output.length, (frames.length - 1) * 5 + hannSquared.length);
      for (let t = 0; t < output.length; t++) {
        let sum = 0, weight = 0;
        frames.forEach((value, frame) => {
          const w = hannSquared[t - 5 * frame] ?? 0;
          sum += value * w;
          weight += w;
        });
        assert.ok(Math.abs(output[t] - (weight ? sum / weight : 0)) < 1e-6, `waveform sample ${t}`);
      }
    }
  } finally {
    await session.release();
  }
});
