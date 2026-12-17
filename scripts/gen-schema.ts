import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createGenerator } from "ts-json-schema-generator";

// Generates schemas/asset-report.v1.json from the AssetReport type, so the schema can't drift from the code.
// CI regenerates it and fails if the committed file differs.
const root = resolve(import.meta.dirname, "..");
const schema = createGenerator({
  path: resolve(root, "packages/core/src/report.ts"),
  tsconfig: resolve(root, "packages/core/tsconfig.json"),
  type: "AssetReport",
  expose: "export",
  topRef: true,
  additionalProperties: false,
  skipTypeCheck: true,
}).createSchema("AssetReport");
schema.$id = "https://github.com/cascope-labs/cascope-core/schemas/asset-report.v1.json";
schema.title = "CAScope AssetReport v1";
writeFileSync(
  resolve(root, "schemas/asset-report.v1.json"),
  `${JSON.stringify(schema, null, 2)}\n`,
);
console.log("wrote schemas/asset-report.v1.json");
