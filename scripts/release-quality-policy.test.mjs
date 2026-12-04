import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {test} from "node:test";
import {assertReleaseQuality} from "./release-quality-policy.mjs";

const repository = "retrom-project/retrom-runtime", commit = "a".repeat(40);
const execute = promisify(execFile);
function run(overrides = {}) {
  return {id: 123, name: "quality", path: ".github/workflows/quality.yml", head_sha: commit,
    event: "push", status: "completed", conclusion: "success", repository: {full_name: repository},
    head_repository: {full_name: repository}, ...overrides};
}
function check(workflow_runs) {
  return assertReleaseQuality({response: {total_count: workflow_runs.length, workflow_runs},
    expectedCommit: commit, expectedRepository: repository});
}

test("release requires a completed successful quality workflow for the same source commit and repository", () => {
  const push = run(), pr = run({event: "pull_request"});
  assert.equal(check([push]), push);
  assert.equal(check([pr]), pr);
  assert.equal(check([run({conclusion: "failure"}), pr]), pr);
});

test("old commits, other workflows, fork heads, different repositories and unsuccessful runs cannot authorize a tag", () => {
  for (const override of [
    {head_sha: "b".repeat(40)}, {path: ".github/workflows/unrelated.yml"}, {name: "other"},
    {status: "in_progress"}, {conclusion: "failure"}, {conclusion: "cancelled"}, {conclusion: "skipped"},
    {event: "workflow_dispatch"}, {event: "pull_request_target"},
    {repository: {full_name: "someone/retrom-runtime"}},
    {head_repository: {full_name: "someone/retrom-runtime"}},
    {repository: null}, {head_repository: null},
  ]) {
    assert.throws(() => check([run(override)]), /RELEASE_QUALITY_REQUIRED/u, JSON.stringify(override));
  }
  assert.throws(() => check([]), /RELEASE_QUALITY_REQUIRED/u);
  assert.throws(() => check([null, "invalid", {}]), /RELEASE_QUALITY_REQUIRED/u);
});

test("malformed API responses and missing or invalid expected identities fail closed", () => {
  for (const response of [null, {}, {workflow_runs: null}, {workflow_runs: {}}]) {
    assert.throws(() => assertReleaseQuality({response, expectedCommit: commit, expectedRepository: repository}), /RELEASE_QUALITY_REQUIRED/u);
  }
  for (const [expectedCommit, expectedRepository] of [[undefined, repository], ["main", repository], [commit, undefined],
    [commit, "https://github.com/retrom-project/retrom-runtime"], [commit, "retrom-project/retrom-runtime/extra"]]) {
    assert.throws(() => assertReleaseQuality({response: {workflow_runs: [run()]}, expectedCommit, expectedRepository}), /RELEASE_QUALITY_IDENTITY_INVALID/u);
  }
});

test("release quality CLI reads the supplied API JSON and the tag identity from environment", async () => {
  const root = await mkdtemp(join(tmpdir(), "release-quality-")), path = join(root, "runs.json");
  const script = fileURLToPath(new URL("release-quality-policy.mjs", import.meta.url));
  const env = {...process.env, GITHUB_SHA: commit, GITHUB_REPOSITORY: repository};
  try {
    await writeFile(path, JSON.stringify({workflow_runs: [run()]}));
    const result = await execute(process.execPath, [script, path], {env});
    assert.match(result.stdout, /release quality gate: PASS/u);
    await assert.rejects(execute(process.execPath, [script, path], {env: {...env, GITHUB_SHA: "b".repeat(40)}}), /RELEASE_QUALITY_REQUIRED/u);
    await assert.rejects(execute(process.execPath, [script], {env}), /RELEASE_QUALITY_INPUT_REQUIRED/u);
  } finally {await rm(root, {force: true, recursive: true});}
});
