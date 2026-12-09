// The adapter contract against a fake report. Fake data only.
import fs from "node:fs";
import path from "node:path";
import { runAdapterContract, type FixtureEnv } from "../../../tests/adapter-contract";
import type { UploadedFile } from "@/core/adapter";
import { amazonSellerAdapter } from "./index";

const REPORT: UploadedFile = { name: "settlement.txt", text: fs.readFileSync(path.join(__dirname, "fixtures", "settlement.txt"), "utf8") };

const report = async (env: FixtureEnv) => {
  const connection = await env.makeConnection("amazon-seller", {});
  return [{ connection, inputs: await amazonSellerAdapter.parseFiles!([REPORT], connection, env.biz) }];
};

runAdapterContract({ adapter: amazonSellerAdapter, businessType: "marketplace", fixture: report, snapshotFile: path.join(__dirname, "fixtures", "expected.json") });
