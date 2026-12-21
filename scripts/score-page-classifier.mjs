import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { pageScore, shouldRead } from "../extension/page-classifier.mjs";

// Numeric feature snapshot only. No stored text, URL, page HTML or requests.
export function pageSamples() {
  const csv = readFileSync(new URL("../evals/fixtures/page-classification.csv", import.meta.url), "utf8");
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const names = header.split(",").slice(4);
  return lines.map(line => {
    const [group, split, kind, target, ...values] = line.split(",");
    const features = Object.fromEntries(names.map((name, i) => [name, Number(values[i])]));
    return { group, split, kind, read: target === "1", features };
  });
}

export function score(samples, predict) {
  const result = { pages: samples.length, domains: new Set(samples.map(row => row.group)).size,
    readable: 0, accepted: 0, ambiguous: 0, declined: 0 };
  for (const { read, features } of samples) {
    const prediction = predict(features);
    if (read) {
      result.readable++;
      if (prediction) result.accepted++;
    } else {
      result.ambiguous++;
      if (!prediction) result.declined++;
    }
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const samples = pageSamples();
  const results = [];
  for (const split of ["train", "validation", "test"]) {
    const rows = samples.filter(row => row.split === split);
    results.push({ split, decision: "trees at zero", ...score(rows, f => pageScore(f) >= 0) });
    results.push({ split, decision: "manual", ...score(rows, shouldRead) });
  }
  console.table(results);
}
