// The adapter contract against a fake report. Fake data only.
import fs from "node:fs";
import path from "node:path";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { UploadedFile } from "@/core/adapter";
import { etsyAdapter } from "./index";

const REPORT: UploadedFile = { name: "statement.csv", text: fs.readFileSync(path.join(__dirname, "fixtures", "statement.csv"), "utf8") };

const report = async (env: FixtureEnv) => {
  const connection = await env.makeConnection("etsy", {});
  return [{ connection, inputs: await etsyAdapter.parseFiles!([REPORT], connection, env.biz) }];
};

runAdapterContract({ adapter: etsyAdapter, businessType: "marketplace", fixture: report, snapshotFile: path.join(__dirname, "fixtures", "expected.json") });
