import ts from "typescript";
// @vitest-environment node

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { buildProviderClient } from "../scripts/provider-client-build.mjs";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, {force: true, recursive: true})));
});

describe("Provider client module build", () => {
  it("emits deterministic code-split self-contained ESM modules", async () => {
    const firstRoot = await temporaryRoot();
    const secondRoot = await temporaryRoot();
    const entryPoint = join(process.cwd(), "src/providers/retrom-runtime/module.ts");
    const first = await buildProviderClient({
      assetIndex: {},
      entryPoint,
      outfile: join(firstRoot, "client.mjs"),
    });
    const second = await buildProviderClient({
      assetIndex: {},
      entryPoint,
      outfile: join(secondRoot, "client.mjs"),
    });
    expect(first.outputFiles).toEqual(second.outputFiles);
    expect(first.outputCount).toBeGreaterThan(1);
    expect(first.chunkFiles.length).toBeGreaterThan(0);
    expect(first.externalImports).toEqual([]);
    for (const relPath of first.outputFiles) {
      const firstBytes = await readFile(join(firstRoot, relPath));
      const secondBytes = await readFile(join(secondRoot, relPath));
      expect(firstBytes).toEqual(secondBytes);
    }
    const entryText = await readFile(first.outfile, "utf8");
    expect(entryText).toContain("providerApiVersion");
    expect(entryText).not.toContain("nostalgist");
  });

  it.each([
    ["emulatorjs", "src/providers/emulatorjs/module.ts"],
    ["retrom-runtime", "src/providers/retrom-runtime/module.ts"],
  ] as const)("[PK-01] CONTRACT/client-%s imports the built client with the closed public exports", async (providerId, entry) => {
    const root = await temporaryRoot();
    const result = await buildProviderClient({
      providerVersion: "0.46.0",
      assetIndex: {},
      entryPoint: join(process.cwd(), entry),
      outfile: join(root, "client.mjs"),
    });
    // Hash implementations may have a process() method; reject Node globals, not method names.
    const identifiers: string[] = [];
    const scan = (node: ts.Node) => {
      if (
        ts.isIdentifier(node) &&
        ["Buffer", "require", "process"].includes(node.text) &&
        !((ts.isPropertyAccessExpression(node.parent) || ts.isMethodDeclaration(node.parent)) && node.parent.name === node)
      ) {
        identifiers.push(node.text);
      }
      ts.forEachChild(node, scan);
    };
    for (const relPath of result.outputFiles) {
      const source = await readFile(join(root, relPath), "utf8");
      scan(ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
    }
    expect(identifiers).toEqual([]);
    const module = await import(pathToFileURL(result.outfile).href) as Record<string, unknown>;
    expect(Object.keys(module).sort()).toEqual([
      "clearContentCache", "createRuntime", "inspectContentCache", "providerApiVersion", "providerId", "providerVersion", "reclaimContentCache",
    ]);
    expect(module.providerId).toBe(providerId);
    expect(module.providerVersion).toBe("0.46.0");
    expect(module.providerApiVersion).toBe(1);
    expect(module.createRuntime).toBeTypeOf("function");
    expect(module.reclaimContentCache).toBeTypeOf("function");
    expect(module.inspectContentCache).toBeTypeOf("function");
    expect(module.clearContentCache).toBeTypeOf("function");
  });
});

async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), "retrom-provider-client-"));
  temporaryRoots.push(root);
  return root;
}
