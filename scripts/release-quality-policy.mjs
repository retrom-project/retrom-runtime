import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";

/** Trust only an already completed quality run for the exact repository and tagged source commit. */
export function assertReleaseQuality({response, expectedCommit, expectedRepository} = {}) {
  if (typeof expectedCommit !== "string" || !/^[a-f0-9]{40}$/u.test(expectedCommit) ||
    typeof expectedRepository !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(expectedRepository)) {
    throw new Error("RELEASE_QUALITY_IDENTITY_INVALID");
  }
  const successful = Array.isArray(response?.workflow_runs) && response.workflow_runs.find(run =>
    run?.name === "quality" && run.path === ".github/workflows/quality.yml" &&
    run.head_sha === expectedCommit && run.repository?.full_name === expectedRepository &&
    run.head_repository?.full_name === expectedRepository &&
    ["push", "pull_request"].includes(run.event) && run.status === "completed" && run.conclusion === "success");
  if (!successful) {throw new Error("RELEASE_QUALITY_REQUIRED");}
  return successful;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) {throw new Error("RELEASE_QUALITY_INPUT_REQUIRED");}
  const response = JSON.parse(await readFile(process.argv[2], "utf8"));
  assertReleaseQuality({response, expectedCommit: process.env.GITHUB_SHA, expectedRepository: process.env.GITHUB_REPOSITORY});
  console.log("release quality gate: PASS");
}
