import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Ajv } from "ajv";
import { expect } from "vitest";
import type { AssetReport } from "../src/report.js";

const schema = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../schemas/asset-report.v1.json"), "utf8"),
);
const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);

/** Smoke E1: the report, as it goes over the wire (JSON), matches schemas/asset-report.v1.json. */
export function expectValidReport(r: AssetReport): AssetReport {
  const wire = JSON.parse(JSON.stringify(r));
  const ok = validate(wire);
  expect(ok ? [] : validate.errors).toEqual([]);
  return r;
}
