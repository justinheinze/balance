// The adapter contract against a fake report. Fake data only.
import fs from "node:fs";
import path from "node:path";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { UploadedFile } from "@/core/adapter";
import { kdpAdapter } from "./index";

const REPORT: UploadedFile = { name: "payments.csv", text: fs.readFileSync(path.join(__dirname, "fixtures", "payments.csv"), "utf8") };

const report = async (env: FixtureEnv) => {
  const connection = await env.makeConnection("kdp", {});
  return [{ connection, inputs: await kdpAdapter.parseFiles!([REPORT], connection, env.biz) }];
};

runAdapterContract({ adapter: kdpAdapter, businessType: "marketplace", fixture: report, snapshotFile: path.join(__dirname, "fixtures", "expected.json") });
