// The adapter contract against a fake report. Fake data only.
import fs from "node:fs";
import path from "node:path";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { UploadedFile } from "@/core/adapter";
import { ebayAdapter } from "./index";

const REPORT: UploadedFile = { name: "transactions.csv", text: fs.readFileSync(path.join(__dirname, "fixtures", "transactions.csv"), "utf8") };

const report = async (env: FixtureEnv) => {
  const connection = await env.makeConnection("ebay", {});
  return [{ connection, inputs: await ebayAdapter.parseFiles!([REPORT], connection, env.biz) }];
};

runAdapterContract({ adapter: ebayAdapter, businessType: "marketplace", fixture: report, snapshotFile: path.join(__dirname, "fixtures", "expected.json") });
