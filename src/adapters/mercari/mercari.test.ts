// The adapter contract against a fake report. Fake data only.
import fs from "node:fs";
import path from "node:path";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { UploadedFile } from "@/core/adapter";
import { mercariAdapter } from "./index";

const REPORT: UploadedFile = { name: "sales.csv", text: fs.readFileSync(path.join(__dirname, "fixtures", "sales.csv"), "utf8") };

const report = async (env: FixtureEnv) => {
  const connection = await env.makeConnection("mercari", {});
  return [{ connection, inputs: await mercariAdapter.parseFiles!([REPORT], connection, env.biz) }];
};

runAdapterContract({ adapter: mercariAdapter, businessType: "marketplace", fixture: report, snapshotFile: path.join(__dirname, "fixtures", "expected.json") });
