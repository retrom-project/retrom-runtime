import {mkdir} from "node:fs/promises";
import {dirname, isAbsolute, relative, resolve} from "node:path";
import {build} from "esbuild";

export async function buildProviderClient(input) {
  if (!isAbsolute(input.entryPoint) || !isAbsolute(input.outfile) ||
    !input.outfile.endsWith("/client.mjs") && !input.outfile.endsWith("\\client.mjs")) {
    throw new Error("PROVIDER_CLIENT_BUILD_INVALID");
  }
  const outdir = dirname(input.outfile);
  await mkdir(outdir, {recursive: true});
  const result = await build({
    absWorkingDir: process.cwd(),
    bundle: true,
    chunkNames: "chunks/[name]-[hash]",
    define: {
      __RETROM_PROVIDER_VERSION__: JSON.stringify(input.providerVersion ?? "0.0.0-dev"),
      __RETROM_PROVIDER_ASSET_INDEX__: JSON.stringify(input.assetIndex),
      __RETROM_PFB_CORE_INPUTS__: JSON.stringify(input.pfbCoreInputs ?? {}),
      process: "{}",
      "process.cwd": "String",
      "process.platform": '"browser"',
    },
    entryNames: "client",
    entryPoints: [input.entryPoint],
    format: "esm",
    legalComments: "none",
    logLevel: "silent",
    metafile: true,
    minify: true,
    outExtension: {".js": ".mjs"},
    outdir,
    platform: "browser",
    sourcemap: false,
    splitting: true,
    target: "es2022",
    treeShaking: true,
  });
  const entries = Object.entries(result.metafile.outputs);
  const externalImports = entries.flatMap(([, output]) => output.imports)
    .filter((entry) => entry.external)
    .map((entry) => entry.path)
    .sort();
  const outputFiles = entries.map(([filePath]) =>
    relative(outdir, resolve(process.cwd(), filePath)).replaceAll("\\", "/"),
  ).sort();
  const chunkFiles = outputFiles.filter((filePath) => filePath !== "client.mjs");
  const validOutputs = outputFiles.includes("client.mjs") &&
    chunkFiles.every((filePath) => /^chunks\/[A-Za-z0-9._-]+\.mjs$/u.test(filePath));
  if (!validOutputs || externalImports.length !== 0) {
    throw new Error("PROVIDER_CLIENT_BUILD_INVALID");
  }
  return {externalImports, outfile: input.outfile, outputFiles, chunkFiles, outputCount: outputFiles.length};
}
